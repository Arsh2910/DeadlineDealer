import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db.js";
import { ProviderError } from "./provider-error.js";

export type Job = {
  id: string;
  account_id: string;
  kind: "INGEST" | "EXTRACT" | "CALENDAR";
  message_id: string | null;
  deadline_id: string | null;
  operation: "new" | "extension" | "cancellation" | null;
  target_version: number | null;
  lease_id: string;
  attempts: number;
};
export async function enqueue(
  client: PoolClient,
  input: {
    accountId: string;
    kind: Job["kind"];
    key: string;
    messageId?: string;
    deadlineId?: string;
    operation?: Job["operation"];
    targetVersion?: number;
  },
) {
  await client.query(
    `INSERT INTO jobs(id,account_id,kind,dedupe_key,message_id,deadline_id,operation,target_version)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(dedupe_key) DO UPDATE SET
    status='QUEUED',attempts=0,run_at=now(),lease_id=NULL,lease_until=NULL,error_code=NULL,
    deadline_id=excluded.deadline_id,operation=excluded.operation,target_version=excluded.target_version
    WHERE jobs.status='DEAD'`,
    [
      randomUUID(),
      input.accountId,
      input.kind,
      input.key,
      input.messageId ?? null,
      input.deadlineId ?? null,
      input.operation ?? null,
      input.targetVersion ?? null,
    ],
  );
}
export async function claim(pool: Pool): Promise<Job | null> {
  return transaction(pool, async (client) => {
    const result = await client.query<Job>(
      `WITH candidate AS (
      SELECT j.id FROM jobs j JOIN accounts a ON a.id=j.account_id
      WHERE a.connected AND j.attempts<5 AND ((j.status='QUEUED' AND j.run_at<=now()) OR (j.status='RUNNING' AND j.lease_until<now()))
      ORDER BY CASE j.kind WHEN 'CALENDAR' THEN 0 WHEN 'EXTRACT' THEN 1 ELSE 2 END,j.created_at
      FOR UPDATE OF j SKIP LOCKED LIMIT 1)
      UPDATE jobs SET status='RUNNING',lease_id=$1,lease_until=now()+interval '5 minutes',attempts=attempts+1
      FROM candidate WHERE jobs.id=candidate.id RETURNING jobs.*`,
      [randomUUID()],
    );
    // A crashed fifth attempt must become visible as dead instead of remaining stuck.
    await client.query(`WITH expired AS (UPDATE jobs SET status='DEAD',error_code='LEASE_EXPIRED'
      WHERE status='RUNNING' AND lease_until<now() AND attempts>=5 RETURNING message_id)
      UPDATE messages SET status='FAILED',error_code='LEASE_EXPIRED' WHERE id IN (SELECT message_id FROM expired)`);
    return result.rows[0] ?? null;
  });
}
export async function finish(
  pool: Pool,
  job: Job,
  action: (client: PoolClient) => Promise<void>,
) {
  return transaction(pool, async (client) => {
    const owned = await client.query(
      "SELECT id FROM jobs WHERE id=$1 AND lease_id=$2 AND status='RUNNING' AND lease_until>now() FOR UPDATE",
      [job.id, job.lease_id],
    );
    if (!owned.rowCount) throw new Error("LEASE_LOST");
    await action(client);
    await client.query(
      "UPDATE jobs SET status='DONE',lease_id=NULL,lease_until=NULL,error_code=NULL WHERE id=$1",
      [job.id],
    );
  });
}
export function errorCode(error: unknown): string {
  if (error instanceof ProviderError) return error.code;
  if (error instanceof Error && error.name === "GmailMessageNormalizationError")
    return "INVALID_EMAIL_FORMAT";
  if (
    error instanceof Error &&
    ["STALE_TARGET", "DEADLINE_PASSED"].includes(error.message)
  )
    return error.message;
  return "PROCESSING_ERROR";
}
export async function fail(pool: Pool, job: Job, error: unknown) {
  const code = errorCode(error);
  const dead =
    job.attempts >= 5 ||
    [
      "STALE_TARGET",
      "DEADLINE_PASSED",
      "GOOGLE_RECONNECT_REQUIRED",
      "GOOGLE_PERMISSION_DENIED",
      "MODEL_ACCESS_DENIED",
    ].includes(code);
  const backoff = Math.min(3600, 30 * 2 ** (job.attempts - 1)) +
    Math.floor(Math.random() * 10);
  const providerDelay = error instanceof ProviderError && error.retryAt !== undefined
    ? Math.min(86400, Math.ceil((error.retryAt - Date.now()) / 1000))
    : 0;
  await transaction(pool, async (client) => {
    const result = await client.query(
      `UPDATE jobs SET status=$3,error_code=$4,run_at=now()+($5*interval '1 second'),lease_id=NULL,lease_until=NULL
      WHERE id=$1 AND lease_id=$2 AND status='RUNNING' AND lease_until>now() RETURNING id`,
      [
        job.id,
        job.lease_id,
        dead ? "DEAD" : "QUEUED",
        code,
        Math.max(backoff, providerDelay),
      ],
    );
    if (result.rowCount && job.message_id)
      await client.query(
        "UPDATE messages SET error_code=$3,error_stage=$4,status=CASE WHEN $5 THEN 'FAILED' ELSE status END WHERE id=$1 AND account_id=$2",
        [job.message_id, job.account_id, code, job.kind, dead],
      );
    if (result.rowCount && code === "GOOGLE_RECONNECT_REQUIRED") {
      await client.query(
        "UPDATE accounts SET connected=false,credentials=NULL WHERE id=$1",
        [job.account_id],
      );
      await client.query(
        "UPDATE jobs SET status='DEAD',error_code='GOOGLE_RECONNECT_REQUIRED',lease_id=NULL,lease_until=NULL WHERE account_id=$1 AND status='QUEUED'",
        [job.account_id],
      );
      await client.query(
        "UPDATE messages SET status='FAILED',error_code='GOOGLE_RECONNECT_REQUIRED' WHERE account_id=$1 AND status IN ('PENDING','READY')",
        [job.account_id],
      );
    }
    if (result.rowCount)
      console.warn(
        JSON.stringify({
          event: "job_failed",
          jobId: job.id,
          kind: job.kind,
          code,
          attempt: job.attempts,
          dead,
        }),
      );
  });
}
