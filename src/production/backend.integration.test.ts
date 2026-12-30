import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  beforeAll,
  beforeEach,
  afterAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { gmail_v1, calendar_v3 } from "googleapis";
import { createPool, migrate, transaction } from "./db.js";
import { configuration } from "./config.js";
import { hash, encryptToken, decryptToken } from "./crypto.js";
import { enqueue, claim, finish, fail } from "./queue.js";
import { Pipeline, ReviewConflictError } from "./service.js";
import { runOne } from "./runner.js";
import { createApp } from "./app.js";
import { extractionFixtures } from "../extraction/fixtures.js";

const url =
  process.env.TEST_DATABASE_URL ??
  "postgresql://deadline_test:deadline_test@localhost:55433/deadline_dealer_test";
if (!new URL(url).pathname.endsWith("_test"))
  throw new Error(
    "Integration tests require a dedicated database ending in _test",
  );
const pool = createPool(url);
const config = configuration({
  ...process.env,
  DATABASE_URL: url,
  GOOGLE_CLIENT_ID: "synthetic",
  GOOGLE_CLIENT_SECRET: "synthetic",
  TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  APP_ORIGIN: "http://localhost:3001",
  GOOGLE_REDIRECT_URI: "http://localhost:3001/oauth2/callback",
  ENABLE_REAL_EMAIL_EXTRACTION: "true",
});
const extraction = {
  ...extractionFixtures[0]!.expected,
  due_datetime: new Date(Date.now() + 10 * 86400000).toISOString(),
};
let account: string;
beforeAll(async () => {
  await migrate(pool);
});
beforeEach(async () => {
  await pool.query("TRUNCATE accounts,oauth_attempts CASCADE");
  account = randomUUID();
  await pool.query(
    "INSERT INTO accounts(id,google_sub,credentials) VALUES($1,$2,$3)",
    [
      account,
      randomUUID(),
      encryptToken({ refresh_token: "synthetic-refresh" }, config.key),
    ],
  );
});
afterAll(async () => {
  await pool.end();
});
function setup() {
  const profile = vi.fn().mockResolvedValue({ data: { historyId: "100" } });
  const list = vi
    .fn()
    .mockResolvedValue({ data: { messages: [{ id: "gmail-1" }] } });
  const history = vi
    .fn()
    .mockResolvedValue({ data: { historyId: "101", history: [] } });
  const get = vi.fn().mockResolvedValue({
    data: {
      id: "gmail-1",
      threadId: "thread-1",
      labelIds: ["INBOX"],
      internalDate: String(Date.now()),
      payload: {
        mimeType: "text/plain",
        headers: [{ name: "Subject", value: "DBMS Assignment" }],
        body: {
          data: Buffer.from(extraction.source_quote!).toString("base64url"),
        },
      },
    },
  });
  const insert = vi.fn().mockResolvedValue({ data: { id: "event" } });
  const update = vi.fn().mockResolvedValue({ data: { id: "event" } });
  const remove = vi.fn().mockResolvedValue({});
  const createCalendar = vi
    .fn()
    .mockResolvedValue({ data: { id: "calendar" } });
  const extract = vi.fn().mockResolvedValue({ ...extraction });
  const gmail = {
    users: {
      getProfile: profile,
      messages: { list, get },
      history: { list: history },
    },
  } as unknown as gmail_v1.Gmail;
  const calendar = {
    events: { insert, update, delete: remove },
    calendars: { insert: createCalendar },
  } as unknown as calendar_v3.Calendar;
  const factory = vi
    .fn()
    .mockResolvedValue({ gmail, calendar, flush: async () => {} });
  const pipeline = new Pipeline(pool, config, factory, extract);
  return {
    pipeline,
    factory,
    profile,
    list,
    history,
    get,
    insert,
    update,
    remove,
    createCalendar,
    extract,
  };
}
async function ingest(pipeline: Pipeline) {
  await pipeline.schedule(account);
  expect(await runOne(pool, pipeline)).toBe(true);
}
async function message() {
  return (
    await pool.query("SELECT * FROM messages WHERE account_id=$1", [account])
  ).rows[0];
}

describe("PostgreSQL transaction and lease safety", () => {
  it("stops scheduled work and removes invalid refresh credentials on revoked access", async () => {
    await transaction(pool, async (tx) => {
      await enqueue(tx, { accountId: account, kind: "INGEST", key: "revoked" });
      await enqueue(tx, { accountId: account, kind: "INGEST", key: "waiting" });
    });
    const job = (await claim(pool))!;
    await fail(pool, job, {
      response: { status: 400, data: { error: "invalid_grant" } },
    });
    const record = (
      await pool.query(
        "SELECT connected,credentials FROM accounts WHERE id=$1",
        [account],
      )
    ).rows[0];
    expect(record.connected).toBe(false);
    expect(record.credentials).toBeNull();
    expect(await claim(pool)).toBeNull();
    expect(
      (await pool.query("SELECT * FROM jobs WHERE status='DEAD'")).rowCount,
    ).toBe(2);
  });
  it("applies migrations idempotently", async () => {
    const before = (await pool.query("SELECT name FROM schema_migrations ORDER BY name")).rows;
    await migrate(pool);
    expect((await pool.query("SELECT name FROM schema_migrations ORDER BY name")).rows).toEqual(before);
    expect(before.some(row => row.name === "003_review_observability.sql")).toBe(true);
  });
  it("rolls back cursor updates and enqueued work together", async () => {
    await expect(
      transaction(pool, async (tx) => {
        await tx.query(
          "UPDATE accounts SET history_id='new-cursor' WHERE id=$1",
          [account],
        );
        await enqueue(tx, {
          accountId: account,
          kind: "INGEST",
          key: "rollback-job",
        });
        throw new Error("crash before commit");
      }),
    ).rejects.toThrow();
    expect(
      (await pool.query("SELECT history_id FROM accounts")).rows[0].history_id,
    ).toBeNull();
    expect((await pool.query("SELECT * FROM jobs")).rowCount).toBe(0);
  });
  it("rolls back all writes on a failed transaction", async () => {
    await expect(
      transaction(pool, async (tx) => {
        await tx.query("UPDATE accounts SET timezone=$2 WHERE id=$1", [
          account,
          "UTC",
        ]);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(
      (await pool.query("SELECT timezone FROM accounts WHERE id=$1", [account]))
        .rows[0].timezone,
    ).toBe("Asia/Kolkata");
  });
  it("deduplicates jobs and concurrent claims receive different jobs", async () => {
    await transaction(pool, async (tx) => {
      await enqueue(tx, { accountId: account, kind: "INGEST", key: "one" });
      await enqueue(tx, { accountId: account, kind: "INGEST", key: "one" });
      await enqueue(tx, { accountId: account, kind: "INGEST", key: "two" });
    });
    const [a, b] = await Promise.all([claim(pool), claim(pool)]);
    expect(a?.id).not.toBe(b?.id);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(await claim(pool)).toBeNull();
  });
  it("skips a row locked by another worker", async () => {
    await transaction(pool, async (tx) => {
      await enqueue(tx, { accountId: account, kind: "INGEST", key: "locked" });
      await enqueue(tx, { accountId: account, kind: "INGEST", key: "free" });
    });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT id FROM jobs WHERE dedupe_key='locked' FOR UPDATE",
      );
      const job = await claim(pool);
      expect(
        (await pool.query("SELECT dedupe_key FROM jobs WHERE id=$1", [job?.id]))
          .rows[0].dedupe_key,
      ).toBe("free");
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  it("reclaims expired work and fences off the old owner", async () => {
    await transaction(pool, (tx) =>
      enqueue(tx, { accountId: account, kind: "INGEST", key: "expired" }),
    );
    const original = (await claim(pool))!;
    await pool.query(
      "UPDATE jobs SET lease_until=now()-interval '1 second' WHERE id=$1",
      [original.id],
    );
    const replacement = (await claim(pool))!;
    expect(replacement.id).toBe(original.id);
    expect(replacement.lease_id).not.toBe(original.lease_id);
    await expect(finish(pool, original, async () => {})).rejects.toThrow(
      "LEASE_LOST",
    );
    await finish(pool, replacement, async () => {});
  });
  it("ignores failure reports from an expired lease before another worker reclaims it", async () => {
    await transaction(pool, (tx) =>
      enqueue(tx, { accountId: account, kind: "INGEST", key: "expired-failure" }),
    );
    const original = (await claim(pool))!;
    await pool.query(
      "UPDATE jobs SET lease_until=now()-interval '1 second' WHERE id=$1",
      [original.id],
    );

    // The old worker still knows its lease_id, but no longer owns a valid lease.
    await fail(pool, original, new TypeError("late network failure"));

    const state = (
      await pool.query("SELECT status,lease_id,error_code FROM jobs WHERE id=$1", [
        original.id,
      ])
    ).rows[0];
    expect(state.status).toBe("RUNNING");
    expect(state.lease_id).toBe(original.lease_id);
    expect(state.error_code).toBeNull();

    // A new worker can now reclaim the expired job and complete it.
    const replacement = (await claim(pool))!;
    expect(replacement.id).toBe(original.id);
    expect(replacement.lease_id).not.toBe(original.lease_id);
    await finish(pool, replacement, async () => {});
  });
  it("reschedules transient failure with backoff and dead-letters the fifth attempt", async () => {
    await transaction(pool, (tx) =>
      enqueue(tx, { accountId: account, kind: "INGEST", key: "retry" }),
    );
    for (let i = 0; i < 5; i++) {
      const job = (await claim(pool))!;
      await fail(pool, job, new TypeError("fetch failed"));
      const state = (
        await pool.query("SELECT * FROM jobs WHERE id=$1", [job.id])
      ).rows[0];
      expect(state.status).toBe(i === 4 ? "DEAD" : "QUEUED");
      expect(state.error_code).toBe("NETWORK_ERROR");
      if (i < 4) expect(state.run_at.getTime()).toBeGreaterThan(Date.now());
      await pool.query("UPDATE jobs SET run_at=now() WHERE id=$1", [job.id]);
    }
    expect(await claim(pool)).toBeNull();
  });
  it("does not execute two jobs for the same account while its advisory lock is held", async () => {
    const { pipeline, factory } = setup();
    await pipeline.schedule(account);
    const client = await pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock(hashtextextended($1,0))", [
        account,
      ]);
      await runOne(pool, pipeline);
      expect(factory).not.toHaveBeenCalled();
      expect(
        (await pool.query("SELECT attempts FROM jobs")).rows[0].attempts,
      ).toBe(0);
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [
        account,
      ]);
      client.release();
    }
  });
});

describe("Gmail ingestion and extraction", () => {
  it("discovers minimal history entries without message label fields", async () => {
    const { pipeline, history } = setup();
    await pool.query("UPDATE accounts SET history_id='100' WHERE id=$1", [
      account,
    ]);
    history.mockResolvedValue({
      data: {
        historyId: "102",
        history: [{ messagesAdded: [{ message: { id: "minimal" } }] }],
      },
    });
    await ingest(pipeline);
    expect((await message()).gmail_id).toBe("minimal");
  });
  it("bootstraps, saves cursor with discovered jobs, and skips duplicate IDs", async () => {
    const { pipeline, list } = setup();
    list.mockResolvedValue({
      data: { messages: [{ id: "gmail-1" }, { id: "gmail-1" }] },
    });
    await ingest(pipeline);
    expect(
      (
        await pool.query("SELECT history_id FROM accounts WHERE id=$1", [
          account,
        ])
      ).rows[0].history_id,
    ).toBe("100");
    expect((await pool.query("SELECT * FROM messages")).rowCount).toBe(1);
    expect(
      (await pool.query("SELECT * FROM jobs WHERE kind='EXTRACT'")).rowCount,
    ).toBe(1);
  });
  it("paginates history and includes newly inbox-labelled mail", async () => {
    const { pipeline, history } = setup();
    await pool.query("UPDATE accounts SET history_id='100' WHERE id=$1", [
      account,
    ]);
    history
      .mockResolvedValueOnce({
        data: {
          historyId: "102",
          nextPageToken: "next",
          history: [
            {
              messagesAdded: [
                { message: { id: "gmail-1", labelIds: ["INBOX"] } },
              ],
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        data: {
          historyId: "103",
          history: [
            {
              labelsAdded: [
                { message: { id: "gmail-2", labelIds: ["INBOX"] } },
              ],
            },
          ],
        },
      });
    await ingest(pipeline);
    expect(history).toHaveBeenCalledTimes(2);
    expect((await pool.query("SELECT * FROM messages")).rowCount).toBe(2);
    expect(
      (await pool.query("SELECT history_id FROM accounts")).rows[0].history_id,
    ).toBe("103");
  });
  it("recovers an expired history cursor using a bounded inbox bootstrap", async () => {
    const { pipeline, history, profile } = setup();
    await pool.query("UPDATE accounts SET history_id='expired' WHERE id=$1", [
      account,
    ]);
    history.mockRejectedValueOnce({ response: { status: 404 } });
    await ingest(pipeline);
    expect(profile).toHaveBeenCalledOnce();
    expect(
      (await pool.query("SELECT history_id FROM accounts")).rows[0].history_id,
    ).toBe("100");
  });
  it("does not advance history if a later page fails", async () => {
    const { pipeline, history } = setup();
    await pool.query("UPDATE accounts SET history_id='100' WHERE id=$1", [
      account,
    ]);
    history
      .mockResolvedValueOnce({
        data: { historyId: "101", nextPageToken: "next", history: [] },
      })
      .mockRejectedValueOnce(new TypeError("offline"));
    await ingest(pipeline);
    expect(
      (await pool.query("SELECT history_id FROM accounts")).rows[0].history_id,
    ).toBe("100");
  });
  it("persists a useful subject and specific error when model validation fails", async () => {
    const { pipeline, extract } = setup();
    extract.mockRejectedValueOnce(
      Object.assign(new Error("schema invalid"), { name: "ZodError" }),
    );
    await ingest(pipeline);
    await runOne(pool, pipeline);
    const item = await message();
    expect(item.subject).toBe("DBMS Assignment");
    expect(item.error_code).toBe("INVALID_MODEL_OUTPUT");
    expect(item.extraction).toBeNull();
  });
  it("stores extraction before Calendar and never calls the model for delivery retries", async () => {
    const { pipeline, extract, insert } = setup();
    await ingest(pipeline);
    await runOne(pool, pipeline);
    expect((await message()).status).toBe("READY");
    insert.mockRejectedValueOnce(new TypeError("offline"));
    await runOne(pool, pipeline);
    expect((await message()).error_stage).toBe("CALENDAR");
    await pool.query("UPDATE jobs SET run_at=now() WHERE kind='CALENDAR'");
    await runOne(pool, pipeline);
    expect(extract).toHaveBeenCalledOnce();
    expect(insert).toHaveBeenCalledTimes(2);
    expect((await message()).status).toBe("SYNCED");
    expect(insert.mock.calls[0]![0].requestBody.id).toBe(
      insert.mock.calls[1]![0].requestBody.id,
    );
  });
  it("handles a duplicate Calendar insert using the same deterministic event ID", async () => {
    const { pipeline, insert, update } = setup();
    insert.mockRejectedValueOnce({ response: { status: 409 } });
    await ingest(pipeline);
    await runOne(pool, pipeline);
    await runOne(pool, pipeline);
    expect(update).toHaveBeenCalledOnce();
    expect((await message()).status).toBe("SYNCED");
  });
  it("routes ambiguous deadlines to review without Calendar writes", async () => {
    const { pipeline, extract, insert } = setup();
    extract.mockResolvedValueOnce({
      ...extraction,
      due_datetime: null,
      ambiguity_reason: "No time given",
    });
    await ingest(pipeline);
    await runOne(pool, pipeline);
    expect((await message()).status).toBe("REVIEW");
    expect(insert).not.toHaveBeenCalled();
  });
  it("skips messages removed before extraction", async () => {
    const { pipeline, get, extract } = setup();
    get.mockRejectedValueOnce({ response: { status: 404 } });
    await ingest(pipeline);
    await runOne(pool, pipeline);
    expect((await message()).status).toBe("SKIPPED");
    expect(extract).not.toHaveBeenCalled();
  });
});

describe("review and tenant boundaries", () => {
  it("enforces account ownership in composite foreign keys", async () => {
    const other = randomUUID(),
      id = randomUUID();
    await pool.query("INSERT INTO accounts(id,google_sub) VALUES($1,$2)", [
      other,
      "foreign",
    ]);
    await pool.query(
      "INSERT INTO messages(id,account_id,gmail_id) VALUES($1,$2,$3)",
      [id, account, "private"],
    );
    await expect(
      transaction(pool, (tx) =>
        enqueue(tx, {
          accountId: other,
          kind: "EXTRACT",
          key: "bad",
          messageId: id,
        }),
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });
  it("applies an explicitly approved cancellation to the selected event", async () => {
    const { pipeline, remove } = setup();
    await ingest(pipeline);
    await runOne(pool, pipeline);
    await runOne(pool, pipeline);
    const target = (await pool.query("SELECT * FROM deadlines")).rows[0];
    const id = randomUUID();
    const cancellation = {
      ...extraction,
      action: "cancellation",
      due_datetime: null,
      timezone: null,
    };
    await pool.query(
      "INSERT INTO messages(id,account_id,gmail_id,extraction,status) VALUES($1,$2,$3,$4,'REVIEW')",
      [id, account, "cancellation", cancellation],
    );
    expect(remove).not.toHaveBeenCalled();
    await pipeline.review(account, id, {
      choice: "approve",
      targetId: target.id,
      targetVersion: target.version,
    });
    await runOne(pool, pipeline);
    expect(remove).toHaveBeenCalledWith({
      calendarId: "calendar",
      eventId: target.event_id,
    });
    expect(
      (
        await pool.query("SELECT status FROM deadlines WHERE id=$1", [
          target.id,
        ])
      ).rows[0].status,
    ).toBe("CANCELLED");
  });
  it("serializes simultaneous approvals of the same item", async () => {
    const { pipeline } = setup();
    const id = randomUUID();
    await pool.query(
      "INSERT INTO messages(id,account_id,gmail_id,extraction,status) VALUES($1,$2,$3,$4,'REVIEW')",
      [id, account, "review", extraction],
    );
    const result = await Promise.allSettled([
      pipeline.review(account, id, { choice: "approve" }),
      pipeline.review(account, id, { choice: "approve" }),
    ]);
    expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      (await pool.query("SELECT * FROM jobs WHERE kind='CALENDAR'")).rowCount,
    ).toBe(1);
    expect((await pool.query("SELECT * FROM deadlines")).rowCount).toBe(1);
  });
  it("rolls back target selection for a different account", async () => {
    const { pipeline, extract } = setup();
    extract.mockResolvedValueOnce({ ...extraction, action: "extension" });
    await ingest(pipeline);
    await runOne(pool, pipeline);
    const item = await message();
    const other = randomUUID();
    await pool.query("INSERT INTO accounts(id,google_sub) VALUES($1,$2)", [
      other,
      "other",
    ]);
    await expect(
      pipeline.review(other, item.id, { choice: "approve" }),
    ).rejects.toThrow();
    expect((await message()).status).toBe("REVIEW");
  });
  it("approves an extension against the selected active event and records an audit trail", async () => {
    const { pipeline, extract, list, get, insert } = setup();
    await ingest(pipeline);
    await runOne(pool, pipeline);
    await runOne(pool, pipeline);
    const target = (await pool.query("SELECT * FROM deadlines")).rows[0];
    await pool.query("UPDATE accounts SET history_id=NULL WHERE id=$1", [
      account,
    ]);
    list.mockResolvedValue({ data: { messages: [{ id: "extension-mail" }] } });
    await pipeline.schedule(account);
    await runOne(pool, pipeline);
    get.mockResolvedValue({
      data: {
        id: "extension-mail",
        labelIds: ["INBOX"],
        payload: {
          mimeType: "text/plain",
          body: {
            data: Buffer.from(extraction.source_quote!).toString("base64url"),
          },
        },
      },
    });
    extract.mockResolvedValueOnce({
      ...extraction,
      action: "extension",
      due_datetime: new Date(Date.now() + 20 * 86400000).toISOString(),
    });
    await runOne(pool, pipeline);
    const updateMessage = (
      await pool.query("SELECT * FROM messages WHERE gmail_id='extension-mail'")
    ).rows[0];
    await pipeline.review(account, updateMessage.id, {
      choice: "approve",
      targetId: target.id,
      targetVersion: target.version,
    });
    await runOne(pool, pipeline);
    expect(insert.mock.calls[1]![0].requestBody.id).toBe(target.event_id);
    expect(
      (
        await pool.query("SELECT status FROM messages WHERE id=$1", [
          updateMessage.id,
        ])
      ).rows[0].status,
    ).toBe("APPLIED");
    expect(
      (await pool.query("SELECT * FROM audit_events")).rowCount,
    ).toBeGreaterThan(3);
  });
  it("refuses a stale target revision without changing Google Calendar", async () => {
    const { pipeline, insert } = setup();
    await ingest(pipeline);
    await runOne(pool, pipeline);
    await pool.query("UPDATE deadlines SET version=version+1");
    await runOne(pool, pipeline);
    expect(insert).not.toHaveBeenCalled();
    expect((await message()).error_code).toBe("STALE_TARGET");
  });
  it("encrypts token contents and rejects the wrong key", () => {
    const encrypted = encryptToken(
      { refresh_token: "secret-value" },
      config.key,
    );
    expect(encrypted).not.toContain("secret-value");
    expect(decryptToken(encrypted, config.key).refresh_token).toBe(
      "secret-value",
    );
    expect(() => decryptToken(encrypted, randomBytes(32))).toThrow();
  });
  it("authenticates sessions, requires CSRF, and never lists another accountâ€™s data", async () => {
    const { pipeline } = setup();
    const appConfig = { ...config };
    const app = createApp(pool, appConfig, pipeline);
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    appConfig.APP_ORIGIN = base;
    try {
      expect((await fetch(base + "/health/ready")).status).toBe(200);
      expect((await fetch(base + "/api/me")).status).toBe(401);
      const token = "session-secret";
      await pool.query(
        "INSERT INTO sessions VALUES($1,$2,$3,now()+interval '1 day')",
        [hash(token), account, "csrf-secret"],
      );
      const headers = { cookie: `dd_session=${token}` };
      const me = await (await fetch(base + "/api/me", { headers })).json();
      expect(me.csrf).toBe("csrf-secret");
      expect(me.account.credentials).toBeUndefined();
      expect(
        (await fetch(base + "/api/sync", { method: "POST", headers })).status,
      ).toBe(403);
      expect(
        (
          await fetch(base + "/api/sync", {
            method: "POST",
            headers: {
              ...headers,
              origin: base,
              "x-csrf-token": "csrf-secret",
            },
          })
        ).status,
      ).toBe(202);
      expect(
        (await (await fetch(base + "/api/messages", { headers })).json()).items,
      ).toEqual([]);
      const outsider = randomUUID();
      await pool.query("INSERT INTO accounts(id,google_sub) VALUES($1,$2)", [
        outsider,
        "outsider",
      ]);
      await pool.query(
        "INSERT INTO messages(id,account_id,gmail_id,subject) VALUES($1,$2,$3,$4)",
        [randomUUID(), outsider, "private-mail", "Not yours"],
      );
      expect(
        (await (await fetch(base + "/api/messages", { headers })).json()).items,
      ).toEqual([]);
      const page = await (await fetch(base, { headers })).text();
      expect(page).not.toContain("Not yours");
      expect(
        (await fetch(base + "/api/messages?limit=1000", { headers })).status,
      ).toBe(400);
      const mutationHeaders = {
        ...headers,
        origin: base,
        "x-csrf-token": "csrf-secret",
        "content-type": "application/json",
      };
      expect(
        (
          await fetch(base + "/api/preferences", {
            method: "PATCH",
            headers: mutationHeaders,
            body: "{invalid",
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(base + "/api/preferences", {
            method: "PATCH",
            headers: mutationHeaders,
            body: JSON.stringify({
              timezone: "invalid/zone",
              preferences: {
                relevantCategories: ["assignment"],
                blockedCategories: [],
              },
            }),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(base + "/api/preferences", {
            method: "PATCH",
            headers: mutationHeaders,
            body: JSON.stringify({
              timezone: "UTC",
              preferences: {
                relevantCategories: ["assignment"],
                blockedCategories: ["shopping"],
              },
            }),
          })
        ).status,
      ).toBe(200);
      expect(
        (await (await fetch(base + "/api/me", { headers })).json()).account
          .timezone,
      ).toBe("UTC");
      // No remote revocation in this synthetic test; local cascade behavior is real PostgreSQL.
      await pool.query("UPDATE accounts SET credentials=NULL WHERE id=$1", [
        account,
      ]);
      expect(
        (
          await fetch(base + "/api/delete-account", {
            method: "POST",
            headers: mutationHeaders,
            body: "{}",
          })
        ).status,
      ).toBe(202);
      expect(
        (await pool.query("SELECT * FROM accounts WHERE id=$1", [account]))
          .rowCount,
      ).toBe(0);
      expect(
        (await pool.query("SELECT * FROM accounts WHERE id=$1", [outsider]))
          .rowCount,
      ).toBe(1);
      expect((await fetch(base + "/api/me", { headers })).status).toBe(401);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("review assistance and operational status", () => {
  it("reports successful sync time and queue state from PostgreSQL", async () => {
    const { pipeline } = setup();
    await ingest(pipeline);
    const { loadHealth } = await import("./dashboard-data.js");
    const health = await loadHealth(pool, account);
    expect(health.lastSyncedAt).toBeInstanceOf(Date);
    expect(health.queued).toBe(1);
    expect(health.running).toBe(0);
  });
  it("requires an explicit current target revision and stores user edits before delivery", async () => {
    const { pipeline, insert } = setup();
    await ingest(pipeline);
    await runOne(pool, pipeline);
    await runOne(pool, pipeline);
    const target = (await pool.query("SELECT * FROM deadlines WHERE account_id=$1", [account])).rows[0];
    const id = randomUUID();
    const change = { ...extraction, action: "extension", due_datetime: new Date(Date.now() + 20 * 86400000).toISOString() };
    await pool.query("INSERT INTO messages(id,account_id,gmail_id,thread_id,status,extraction) VALUES($1,$2,'update','thread-1','REVIEW',$3)", [id, account, change]);
    await expect(pipeline.review(account, id, { choice: "approve", targetId: target.id })).rejects.toThrow("Target changed");
    await expect(pipeline.review(account, id, { choice: "approve", targetId: target.id, targetVersion: target.version - 1 })).rejects.toThrow("Target changed");
    expect(insert).toHaveBeenCalledTimes(1);
    await pipeline.review(account, id, { choice: "approve", targetId: target.id, targetVersion: target.version, title: "Confirmed assignment title", timezone: "Asia/Kolkata" });
    await runOne(pool, pipeline);
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert.mock.calls[1]![0].requestBody.id).toBe(target.event_id);
    expect((await pool.query("SELECT title FROM deadlines WHERE id=$1", [target.id])).rows[0].title).toBe("Confirmed assignment title");
    expect((await pool.query("SELECT count(*)::int AS n FROM deadlines WHERE account_id=$1", [account])).rows[0].n).toBe(1);
  });
  it("serves tenant-scoped suggestions and supports corrected review forms", async () => {
    const { pipeline } = setup();
    await ingest(pipeline); await runOne(pool, pipeline); await runOne(pool, pipeline);
    const target = (await pool.query("SELECT * FROM deadlines WHERE account_id=$1", [account])).rows[0];
    const id = randomUUID();
    await pool.query("INSERT INTO messages(id,account_id,gmail_id,thread_id,status,extraction) VALUES($1,$2,'review-form','thread-1','REVIEW',$3)", [id, account, { ...extraction, action: "extension" }]);
    const outsider = randomUUID();
    await pool.query("INSERT INTO accounts(id,google_sub) VALUES($1,$2)", [outsider, outsider]);
    const foreignMessage = randomUUID();
    await pool.query("INSERT INTO messages(id,account_id,gmail_id,status) VALUES($1,$2,'foreign','REVIEW')", [foreignMessage, outsider]);
    const token = "review-session";
    await pool.query("INSERT INTO sessions VALUES($1,$2,'review-csrf',now()+interval '1 day')", [hash(token), account]);
    const httpConfig = { ...config };
    const server = createApp(pool, httpConfig, pipeline).listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    httpConfig.APP_ORIGIN = base;
    const headers = { cookie: `dd_session=${token}` };
    try {
      const result = await (await fetch(`${base}/api/messages/${id}/suggestions`, { headers })).json();
      expect(result.items.map((x: {id: string}) => x.id)).toEqual([target.id]);
      expect((await fetch(`${base}/api/messages/${foreignMessage}/suggestions`, { headers })).status).toBe(404);
      const body = new URLSearchParams({ csrf: "review-csrf", choice: "approve", title: "Reviewed DBMS title", due: new Date(Date.now() + 21 * 86400000).toISOString(), timezone: "Asia/Kolkata", targetChoice: `${target.id}:${target.version}` });
      const response = await fetch(`${base}/api/messages/${id}/review`, { method: "POST", headers: { ...headers, origin: base }, body, redirect: "manual" });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toContain("notice=accepted");
      expect((await pool.query("SELECT extraction FROM messages WHERE id=$1", [id])).rows[0].extraction.title).toBe("Reviewed DBMS title");
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("returns 409 for review conflicts and 500 for unexpected review failures", async () => {
    const { pipeline } = setup();
    vi.spyOn(pipeline, "review")
      .mockRejectedValueOnce(new ReviewConflictError("Target changed"))
      .mockRejectedValueOnce(new Error("database connection lost"));

    const token = "review-error-session";
    await pool.query(
      "INSERT INTO sessions VALUES($1,$2,'review-error-csrf',now()+interval '1 day')",
      [hash(token), account],
    );
    const httpConfig = { ...config };
    const server = createApp(pool, httpConfig, pipeline).listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    httpConfig.APP_ORIGIN = base;
    const headers = {
      cookie: `dd_session=${token}`,
      origin: base,
      "x-csrf-token": "review-error-csrf",
      "content-type": "application/json",
    };
    try {
      const conflict = await fetch(`${base}/api/messages/${randomUUID()}/review`, {
        method: "POST",
        headers,
        body: JSON.stringify({ choice: "reject" }),
      });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({ error: "REVIEW_CONFLICT" });

      const failure = await fetch(`${base}/api/messages/${randomUUID()}/review`, {
        method: "POST",
        headers,
        body: JSON.stringify({ choice: "reject" }),
      });
      expect(failure.status).toBe(500);
      expect(await failure.json()).toMatchObject({ error: "INTERNAL_ERROR" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

});
