import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { gmail_v1 } from "googleapis";
import { z } from "zod";
import { transaction } from "./db.js";
import { enqueue, finish, type Job } from "./queue.js";
import { hash } from "./crypto.js";
import type { Config } from "./config.js";
import type { GoogleFactory } from "./google.js";
import { callProvider, ProviderError } from "./provider-error.js";
import { extractDeadline } from "../extraction/extraction-service.js";
import { normalizeGmailMessage } from "../gmail/normalize-message.js";
import {
  deadlineExtractionSchema,
  type DeadlineExtraction,
} from "../extraction/deadline-extraction.schema.js";
import { decisionExplanation } from "./review-model.js";
import { safeDecision, verifyExtractionEvidence } from "../extraction/policy.js";
import {
  buildDeadlineEvent,
  upsertDeadlineEvent,
} from "../calendar/calendar-service.js";

const preferencesSchema = z
  .object({
    relevantCategories: z.array(z.string().min(1).max(80)).min(1).max(30),
    blockedCategories: z.array(z.string().min(1).max(80)).max(30),
  })
  .strict();
export { preferencesSchema };
type Message = {
  id: string;
  account_id: string;
  gmail_id: string;
  subject: string;
  extraction: DeadlineExtraction | null;
  status: string;
};
async function audit(
  client: PoolClient,
  account: string,
  message: string,
  action: string,
) {
  await client.query(
    "INSERT INTO audit_events(account_id,message_id,action) VALUES($1,$2,$3)",
    [account, message, action],
  );
}
async function discover(client: PoolClient, account: string, gmailId: string) {
  const result = await client.query(
    `INSERT INTO messages(id,account_id,gmail_id) VALUES($1,$2,$3)
    ON CONFLICT(account_id,gmail_id) DO UPDATE SET status='PENDING',error_code=NULL
    WHERE messages.status='SKIPPED' AND messages.error_code='EMAIL_NOT_INBOX' RETURNING id`,
    [randomUUID(), account, gmailId],
  );
  if (result.rows[0]) {
    await enqueue(client, {
      accountId: account,
      kind: "EXTRACT",
      key: `extract:${result.rows[0].id}`,
      messageId: result.rows[0].id,
    });
    await client.query(
      "UPDATE jobs SET status='QUEUED',attempts=0,run_at=now() WHERE message_id=$1 AND kind='EXTRACT' AND status='DONE'",
      [result.rows[0].id],
    );
  }
}
async function prepareNew(
  client: PoolClient,
  message: Message,
  extraction: DeadlineExtraction,
) {
  const id = randomUUID();
  const result = await client.query(
    `INSERT INTO deadlines(id,account_id,source_message_id,title,due_at,timezone,quote,event_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(source_message_id) DO NOTHING RETURNING id`,
    [
      id,
      message.account_id,
      message.id,
      extraction.title,
      extraction.due_datetime,
      extraction.timezone,
      extraction.source_quote,
      `dd${hash(id)}`,
    ],
  );
  const deadlineId =
    result.rows[0]?.id ??
    (
      await client.query(
        "SELECT id FROM deadlines WHERE source_message_id=$1",
        [message.id],
      )
    ).rows[0].id;
  await enqueue(client, {
    accountId: message.account_id,
    kind: "CALENDAR",
    key: `calendar:${message.id}`,
    messageId: message.id,
    deadlineId,
    operation: "new",
    targetVersion: 1,
  });
  await client.query("UPDATE messages SET status='READY' WHERE id=$1", [
    message.id,
  ]);
}
export class Pipeline {
  constructor(
    readonly pool: Pool,
    private config: Config,
    private google: GoogleFactory,
    private extract: typeof extractDeadline = extractDeadline,
  ) {}
  async schedule(accountId?: string) {
    await transaction(this.pool, async (client) => {
      const result = await client.query(
        `SELECT id FROM accounts WHERE connected AND ($1::uuid IS NULL AND next_sync_at<=now() OR id=$1) FOR UPDATE SKIP LOCKED`,
        [accountId ?? null],
      );
      for (const account of result.rows) {
        const exists = await client.query(
          "SELECT 1 FROM jobs WHERE account_id=$1 AND kind='INGEST' AND status IN ('QUEUED','RUNNING')",
          [account.id],
        );
        if (!exists.rowCount)
          await enqueue(client, {
            accountId: account.id,
            kind: "INGEST",
            key: `ingest:${randomUUID()}`,
          });
        await client.query(
          "UPDATE accounts SET next_sync_at=now()+($2*interval '1 second') WHERE id=$1",
          [account.id, this.config.POLL_INTERVAL_SECONDS],
        );
      }
      await client.query("DELETE FROM sessions WHERE expires_at<now()");
      await client.query("DELETE FROM oauth_attempts WHERE expires_at<now()");
    });
  }
  async handle(job: Job) {
    const connection = await this.google(job.account_id);
    try {
      if (job.kind === "INGEST") await this.ingest(job, connection.gmail);
      else if (job.kind === "EXTRACT")
        await this.classify(job, connection.gmail);
      else await this.deliver(job, connection.calendar);
    } finally {
      try {
        await connection.flush();
      } catch {
        console.error(JSON.stringify({
          event: "google_token_persistence_failed",
          jobId: job.id,
          kind: job.kind,
        }));
      }
    }
  }
  private async ingest(job: Job, gmail: gmail_v1.Gmail) {
    const account = (
      await this.pool.query("SELECT history_id FROM accounts WHERE id=$1", [
        job.account_id,
      ])
    ).rows[0];
    const ids = new Set<string>();
    let cursor: string | undefined;
    let baseline: string;
    const bootstrap = async () => {
      // Capture before scanning so messages arriving mid-scan appear in the next history pass.
      const profile = await callProvider("google", () =>
        gmail.users.getProfile({ userId: "me" }),
      );
      baseline = profile.data.historyId!;
      if (!baseline) throw new Error("Missing Gmail history ID");
      do {
        const response = await callProvider("google", () =>
          gmail.users.messages.list({
            userId: "me",
            labelIds: ["INBOX"],
            q: `newer_than:${this.config.BOOTSTRAP_DAYS}d`,
            maxResults: 100,
            pageToken: cursor,
          }),
        );
        for (const message of response.data.messages ?? [])
          if (message.id) ids.add(message.id);
        cursor = response.data.nextPageToken ?? undefined;
      } while (cursor);
    };
    if (account.history_id) {
      baseline = account.history_id;
      try {
        do {
          const response = await callProvider("google", () =>
            gmail.users.history.list({
              userId: "me",
              startHistoryId: account.history_id,
              pageToken: cursor,
              maxResults: 100,
            }),
          );
          for (const history of response.data.history ?? []) {
            for (const change of history.messagesAdded ?? [])
              if (change.message?.id) ids.add(change.message.id);
            for (const change of history.labelsAdded ?? [])
              if (
                change.message?.id &&
                (change.labelIds?.includes("INBOX") ||
                  change.message.labelIds?.includes("INBOX"))
              )
                ids.add(change.message.id);
          }
          if (response.data.historyId) baseline = response.data.historyId;
          cursor = response.data.nextPageToken ?? undefined;
        } while (cursor);
      } catch (error) {
        if (!(error instanceof ProviderError) || error.status !== 404)
          throw error;
        ids.clear();
        cursor = undefined;
        await bootstrap();
      }
    } else await bootstrap();
    await finish(this.pool, job, async (client) => {
      for (const id of ids) await discover(client, job.account_id, id);
      await client.query("UPDATE accounts SET history_id=$2,last_synced_at=now() WHERE id=$1", [
        job.account_id,
        baseline,
      ]);
    });
  }
  private async classify(job: Job, gmail: gmail_v1.Gmail) {
    const message = (
      await this.pool.query<Message>(
        "SELECT * FROM messages WHERE id=$1 AND account_id=$2",
        [job.message_id, job.account_id],
      )
    ).rows[0];
    if (!message) throw new Error("Message missing");
    let raw;
    try {
      raw = (
        await callProvider("google", () =>
          gmail.users.messages.get({ userId: "me", id: message.gmail_id, format: "full" }),
        )
      ).data;
    } catch (error) {
      if (error instanceof ProviderError && error.status === 404) {
        await finish(this.pool, job, async (client) => {
          await client.query(
            "UPDATE messages SET status='SKIPPED',error_code='EMAIL_REMOVED' WHERE id=$1",
            [message.id],
          );
        });
        return;
      }
      throw error;
    }
    const email = normalizeGmailMessage(raw);
    // Persist only metadata before the model call so failures still have a useful title.
    await this.pool.query(
      `UPDATE messages SET subject=$3,thread_id=$4 WHERE id=$1 AND account_id=$2 AND EXISTS(SELECT 1 FROM jobs WHERE id=$5 AND lease_id=$6 AND status='RUNNING')`,
      [
        message.id,
        job.account_id,
        email.subject,
        email.threadId,
        job.id,
        job.lease_id,
      ],
    );
    if (!email.bodyText.trim() || !raw.labelIds?.includes("INBOX")) {
      await finish(this.pool, job, async (client) => {
        await client.query(
          "UPDATE messages SET status='SKIPPED',error_code=$2 WHERE id=$1",
          [
            message.id,
            raw.labelIds?.includes("INBOX") ? "EMPTY_BODY" : "EMAIL_NOT_INBOX",
          ],
        );
      });
      return;
    }
    const account = (
      await this.pool.query(
        "SELECT preferences,timezone FROM accounts WHERE id=$1",
        [job.account_id],
      )
    ).rows[0];
    const preferences = preferencesSchema.parse(account.preferences);
    const rawExtraction = await callProvider("model", () =>
      this.extract({
        preferences,
        email: {
          subject: email.subject,
          body: email.bodyText.slice(0, 12000),
          receivedAt: email.receivedAt,
          userTimezone: account.timezone,
        },
      }),
    );
    const extraction = verifyExtractionEvidence(rawExtraction, email.bodyText);
    let decision = safeDecision(extraction);
    if (decision === "AUTO_ADD") {
      const duplicate = await this.pool.query(
        "SELECT 1 FROM deadlines WHERE account_id=$1 AND lower(title)=lower($2) AND due_at=$3 AND status!='CANCELLED'",
        [job.account_id, extraction.title, extraction.due_datetime],
      );
      if (duplicate.rowCount) decision = "NEEDS_REVIEW";
    }
    await finish(this.pool, job, async (client) => {
      await client.query(
        "UPDATE messages SET extraction=$2,status=$3,decision_reason=$4,error_code=NULL,error_stage=NULL WHERE id=$1",
        [message.id, extraction, decision === "REJECT" ? "REJECTED" : "REVIEW",
          decision === "NEEDS_REVIEW" && safeDecision(extraction) === "AUTO_ADD"
            ? "A deadline with this title and due time already exists. Check for a repeated announcement."
            : decisionExplanation(extraction)],
      );
      if (decision === "AUTO_ADD")
        await prepareNew(client, message, extraction);
      await audit(client, job.account_id, message.id, `classified:${decision}`);
    });
  }
  private async deliver(
    job: Job,
    calendar: import("googleapis").calendar_v3.Calendar,
  ) {
    const message = (
      await this.pool.query<Message>(
        "SELECT * FROM messages WHERE id=$1 AND account_id=$2",
        [job.message_id, job.account_id],
      )
    ).rows[0];
    const deadline = (
      await this.pool.query(
        "SELECT * FROM deadlines WHERE id=$1 AND account_id=$2",
        [job.deadline_id, job.account_id],
      )
    ).rows[0];
    const extraction = deadlineExtractionSchema.parse(message?.extraction);
    if (!deadline || deadline.version !== job.target_version)
      throw new Error("STALE_TARGET");
    if (
      job.operation !== "cancellation" &&
      (!extraction.due_datetime ||
        Date.parse(extraction.due_datetime) <= Date.now())
    ) {
      throw new Error("DEADLINE_PASSED");
    }
    let calendarId = (
      await this.pool.query("SELECT calendar_id FROM accounts WHERE id=$1", [
        job.account_id,
      ])
    ).rows[0].calendar_id as string | null;
    if (!calendarId) {
      const response = await callProvider("google", () =>
        calendar.calendars.insert({
          requestBody: { summary: "DeadlineDealer", timeZone: deadline.timezone },
        }),
      );
      calendarId = response.data.id ?? null;
      if (!calendarId) throw new Error("Calendar ID missing");
      await this.pool.query("UPDATE accounts SET calendar_id=$2 WHERE id=$1", [
        job.account_id,
        calendarId,
      ]);
    }
    const targetCalendarId = calendarId;
    if (job.operation === "cancellation") {
      try {
        await callProvider("google", () =>
          calendar.events.delete({
            calendarId: targetCalendarId,
            eventId: deadline.event_id,
          }),
        );
      } catch (error) {
        if (!(error instanceof ProviderError) || (error.status !== 404 && error.status !== 410))
          throw error;
      }
    } else {
      const event = buildDeadlineEvent(message.gmail_id, {
        ...extraction,
        action: "new",
      });
      event.id = deadline.event_id;
      // Omit reminder offsets already in the past; adding a reminder cannot travel back in time.
      if (event.reminders?.overrides)
        event.reminders.overrides = event.reminders.overrides.filter(
          (r) =>
            Date.parse(extraction.due_datetime!) - Number(r.minutes) * 60000 >
            Date.now(),
        );
      await callProvider("google", () =>
        upsertDeadlineEvent(calendar, targetCalendarId, event),
      );
    }
    await finish(this.pool, job, async (client) => {
      if (job.operation === "cancellation")
        await client.query(
          "UPDATE deadlines SET status='CANCELLED',version=version+1 WHERE id=$1",
          [deadline.id],
        );
      else
        await client.query(
          "UPDATE deadlines SET title=$2,due_at=$3,timezone=$4,quote=$5,status='ACTIVE',version=version+1 WHERE id=$1",
          [
            deadline.id,
            extraction.title,
            extraction.due_datetime,
            extraction.timezone,
            extraction.source_quote,
          ],
        );
      await client.query(
        "UPDATE messages SET status=$2,error_code=NULL,error_stage=NULL WHERE id=$1",
        [message.id, job.operation === "new" ? "SYNCED" : "APPLIED"],
      );
      await audit(
        client,
        job.account_id,
        message.id,
        `calendar:${job.operation}`,
      );
    });
  }
  async review(
    accountId: string,
    messageId: string,
    input: {
      choice: "approve" | "reject" | "retry";
      due?: string;
      targetId?: string;
      title?: string;
      timezone?: string;
      targetVersion?: number;
    },
  ) {
    await transaction(this.pool, async (client) => {
      const message = (
        await client.query<Message>(
          "SELECT * FROM messages WHERE id=$1 AND account_id=$2 FOR UPDATE",
          [messageId, accountId],
        )
      ).rows[0];
      if (
        !message ||
        !["REVIEW", "REJECTED", "FAILED"].includes(message.status)
      )
        throw new Error("Item not reviewable");
      const active = await client.query(
        "SELECT 1 FROM jobs WHERE message_id=$1 AND status IN ('QUEUED','RUNNING')",
        [messageId],
      );
      if (active.rowCount) throw new Error("Wait for current job");
      if (input.choice === "reject")
        await client.query(
          "UPDATE messages SET status='REJECTED' WHERE id=$1",
          [messageId],
        );
      else if (input.choice === "retry") {
        if (message.extraction) {
          // Retry failed delivery rather than forgetting the approved target.
          const retry = await client.query(
            "UPDATE jobs SET status='QUEUED',attempts=0,run_at=now(),error_code=NULL WHERE message_id=$1 AND kind='CALENDAR' AND status='DEAD' RETURNING id",
            [messageId],
          );
          if (retry.rowCount)
            await client.query(
              "UPDATE messages SET status='READY',error_code=NULL WHERE id=$1",
              [messageId],
            );
          else {
            await client.query(
              "UPDATE jobs SET status='QUEUED',attempts=0,run_at=now(),error_code=NULL WHERE message_id=$1 AND kind='EXTRACT' AND status IN ('DONE','DEAD')",
              [messageId],
            );
            await client.query(
              "UPDATE messages SET status='PENDING',extraction=NULL,error_code=NULL WHERE id=$1",
              [messageId],
            );
          }
        } else {
          await client.query(
            "UPDATE jobs SET status='QUEUED',attempts=0,run_at=now(),error_code=NULL WHERE message_id=$1 AND kind='EXTRACT' AND status='DEAD'",
            [messageId],
          );
          await client.query(
            "UPDATE messages SET status='PENDING',error_code=NULL WHERE id=$1",
            [messageId],
          );
        }
      } else {
        const account = (
          await client.query("SELECT timezone FROM accounts WHERE id=$1", [
            accountId,
          ])
        ).rows[0];
        if (input.timezone) new Intl.DateTimeFormat("en", { timeZone: input.timezone });
        const cancellation = message.extraction?.action === "cancellation";
        const extraction = deadlineExtractionSchema.parse({
          ...message.extraction,
          title: input.title ?? message.extraction?.title,
          due_datetime: cancellation ? null : input.due || message.extraction?.due_datetime,
          timezone: cancellation ? null : input.timezone || message.extraction?.timezone || account.timezone,
        });
        if (!extraction.action) throw new Error("No actionable deadline");
        if (
          extraction.action !== "cancellation" &&
          (!extraction.due_datetime ||
            Date.parse(extraction.due_datetime) <= Date.now())
        )
          throw new Error("Future ISO date required");
        await client.query(
          "UPDATE messages SET extraction=$2,error_code=NULL WHERE id=$1",
          [messageId, extraction],
        );
        if (extraction.action === "new")
          await prepareNew(client, message, extraction);
        else {
          const target = (
            await client.query(
              "SELECT * FROM deadlines WHERE id=$1 AND account_id=$2 AND status='ACTIVE' FOR UPDATE",
              [input.targetId ?? null, accountId],
            )
          ).rows[0];
          if (!target) throw new Error("Choose an active deadline");
          if (input.targetVersion === undefined || input.targetVersion !== target.version)
            throw new Error("Target changed; refresh before confirming");
          const pending = await client.query(
            "SELECT 1 FROM jobs WHERE deadline_id=$1 AND status IN ('QUEUED','RUNNING')",
            [target.id],
          );
          if (pending.rowCount) throw new Error("Another change is pending");
          await enqueue(client, {
            accountId,
            kind: "CALENDAR",
            key: `calendar:${messageId}`,
            messageId,
            deadlineId: target.id,
            operation: extraction.action,
            targetVersion: target.version,
          });
          await client.query("UPDATE messages SET status='READY' WHERE id=$1", [
            messageId,
          ]);
        }
      }
      await audit(client, accountId, messageId, `review:${input.choice}${input.title || input.due || input.timezone ? ":edited" : ""}`);
    });
  }
}
