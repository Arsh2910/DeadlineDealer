import type { Pool } from "pg";
import type { ViewHealth, ViewMessage, ViewDeadline } from "./view.js";

export async function loadMessages(pool: Pool, account: string) {
  return (await pool.query<ViewMessage>(`SELECT m.*, j.status AS job_status,j.attempts,j.run_at
    FROM messages m LEFT JOIN LATERAL (
      SELECT status,attempts,run_at FROM jobs WHERE message_id=m.id AND account_id=m.account_id
      ORDER BY created_at DESC,id DESC LIMIT 1
    ) j ON true WHERE m.account_id=$1 ORDER BY m.created_at DESC,m.id LIMIT 100`, [account])).rows;
}
export async function loadDeadlines(pool: Pool, account: string) {
  return (await pool.query<ViewDeadline>(`SELECT d.*,m.thread_id FROM deadlines d
    JOIN messages m ON m.id=d.source_message_id AND m.account_id=d.account_id
    WHERE d.account_id=$1 ORDER BY d.due_at DESC,d.id LIMIT 1000`, [account])).rows;
}
export async function loadHealth(pool: Pool, account: string): Promise<ViewHealth> {
  const [jobs, workers, sync, ingest] = await Promise.all([
    pool.query("SELECT status,count(*)::int AS count FROM jobs WHERE account_id=$1 GROUP BY status", [account]),
    pool.query("SELECT count(*)::int AS count FROM worker_heartbeats WHERE seen_at>now()-interval '6 minutes'"),
    pool.query("SELECT last_synced_at,next_sync_at FROM accounts WHERE id=$1", [account]),
    pool.query("SELECT error_code FROM jobs WHERE account_id=$1 AND kind='INGEST' ORDER BY created_at DESC,id DESC LIMIT 1", [account]),
  ]);
  const count = (status: string) => jobs.rows.find(j => j.status === status)?.count ?? 0;
  return { recentWorkers: workers.rows[0].count, lastSyncedAt: sync.rows[0]?.last_synced_at ?? null, nextSyncAt: sync.rows[0]?.next_sync_at ?? null,
    ingestError: ingest.rows[0]?.error_code ?? null, queued: count("QUEUED"), running: count("RUNNING"), dead: count("DEAD") };
}
