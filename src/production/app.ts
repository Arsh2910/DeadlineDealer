import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { randomUUID } from "node:crypto";
import { google } from "googleapis";
import type { Pool } from "pg";
import { z } from "zod";
import type { Config } from "./config.js";
import { encryptToken, hash, secret } from "./crypto.js";
import { googleTokenSchema } from "../auth/google-token.schema.js";
import { transaction } from "./db.js";
import { preferencesSchema, ReviewConflictError, type Pipeline } from "./service.js";
import { view } from "./view.js";
import { loadMessages, loadDeadlines, loadHealth } from "./dashboard-data.js";
import { suggestTargets } from "./matching.js";
type Session = { account_id: string; csrf: string; token_hash: string };
export function createApp(pool: Pool, config: Config, pipeline: Pipeline) {
  const app = express();
  app.disable("x-powered-by");
  const secure = config.APP_ORIGIN.startsWith("https:");
  app.use(
    express.json({ limit: "16kb" }),
    express.urlencoded({ extended: false, limit: "16kb" }),
  );
  const rate = new Map<string, { count: number; reset: number }>();
  app.use((req, res, next) => {
    const requestId = randomUUID();
    const started = performance.now();
    res.once("finish", () => console.log(JSON.stringify({
      event: "request_completed", requestId, method: req.method,
      route: typeof req.route?.path === "string" ? req.route.path : "unmatched",
      status: res.statusCode, durationMs: Math.round(performance.now() - started),
    })));
    res.setHeader("X-Request-Id", requestId);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (req.get("host") !== new URL(config.APP_ORIGIN).host) {
      res.sendStatus(403);
      return;
    }
    const key = req.ip ?? "unknown";
    const now = Date.now();
    if (rate.size > 10000)
      for (const [ip, value] of rate) if (value.reset < now) rate.delete(ip);
    const entry = rate.get(key);
    const current =
      entry && entry.reset > now ? entry : { count: 0, reset: now + 60000 };
    current.count++;
    rate.set(key, current);
    if (current.count > 180) {
      res.setHeader("Retry-After", "60");
      res.status(429).json({ error: "RATE_LIMIT" });
      return;
    }
    res.locals.requestId = requestId;
    next();
  });
  const cookie = (req: Request, name: string) =>
    req
      .get("cookie")
      ?.split(";")
      .map((v) => v.trim())
      .find((v) => v.startsWith(name + "="))
      ?.slice(name.length + 1);
  const cookieOptions = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
  };
  const auth = async (req: Request, res: Response, next: NextFunction) => {
    const value = cookie(req, "dd_session");
    const session = value
      ? (
          await pool.query<Session>(
            "SELECT account_id,csrf,token_hash FROM sessions WHERE token_hash=$1 AND expires_at>now()",
            [hash(value)],
          )
        ).rows[0]
      : null;
    if (!session) {
      res.status(401).send("Sign in with Google at /auth/google");
      return;
    }
    res.locals.session = session;
    next();
  };
  app.get("/health/live", (_req, res) => res.json({ status: "ok" }));
  app.get("/health/ready", async (_req, res) => {
    try {
      await pool.query("SELECT 1 FROM schema_migrations LIMIT 1");
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "database_unavailable" });
    }
  });
  app.get("/auth/google", async (req, res) => {
    const state = secret(),
      binding = secret();
    await pool.query(
      "INSERT INTO oauth_attempts(state_hash,binding_hash,expires_at) VALUES($1,$2,now()+interval '10 minutes')",
      [hash(state), hash(binding)],
    );
    res.cookie("dd_oauth", binding, { ...cookieOptions, maxAge: 600000 });
    const client = new google.auth.OAuth2(
      config.GOOGLE_CLIENT_ID,
      config.GOOGLE_CLIENT_SECRET,
      config.GOOGLE_REDIRECT_URI,
    );
    res.redirect(
      client.generateAuthUrl({
        access_type: "offline",
        prompt: "consent",
        state,
        scope: [
          "openid",
          "email",
          "profile",
          "https://www.googleapis.com/auth/gmail.readonly",
          "https://www.googleapis.com/auth/calendar.app.created",
        ],
      }),
    );
  });
  app.get("/oauth2/callback", async (req, res) => {
    const input = z
      .object({ state: z.string().min(1), code: z.string().min(1) })
      .safeParse(req.query);
    const binding = cookie(req, "dd_oauth");
    if (!input.success || !binding) {
      res.status(400).send("Invalid OAuth callback");
      return;
    }
    const used = await pool.query(
      "DELETE FROM oauth_attempts WHERE state_hash=$1 AND binding_hash=$2 AND expires_at>now() RETURNING state_hash",
      [hash(input.data.state), hash(binding)],
    );
    res.clearCookie("dd_oauth", cookieOptions);
    if (!used.rowCount) {
      res.status(400).send("Expired or reused OAuth request");
      return;
    }
    const client = new google.auth.OAuth2(
      config.GOOGLE_CLIENT_ID,
      config.GOOGLE_CLIENT_SECRET,
      config.GOOGLE_REDIRECT_URI,
    );
    const { tokens } = await client.getToken(input.data.code);
    client.setCredentials(tokens);
    const profile = await google
      .oauth2({ version: "v2", auth: client })
      .userinfo.get();
    if (!profile.data.id || !profile.data.verified_email) {
      res.status(403).send("Verified Google identity required");
      return;
    }
    const credentials = googleTokenSchema.parse({
      refresh_token: tokens.refresh_token,
      access_token: tokens.access_token ?? undefined,
      expiry_date: tokens.expiry_date ?? undefined,
      scope: tokens.scope,
      token_type: tokens.token_type ?? undefined,
    });
    const sessionValue = secret();
    await transaction(pool, async (tx) => {
      const result = await tx.query(
        `INSERT INTO accounts(id,google_sub,credentials,timezone) VALUES($1,$2,$3,$4)
        ON CONFLICT(google_sub) DO UPDATE SET credentials=excluded.credentials,connected=true,next_sync_at=now() RETURNING id`,
        [
          randomUUID(),
          profile.data.id,
          encryptToken(credentials, config.key),
          config.USER_TIMEZONE,
        ],
      );
      await tx.query(
        "INSERT INTO sessions(token_hash,account_id,csrf,expires_at) VALUES($1,$2,$3,now()+interval '7 days')",
        [hash(sessionValue), result.rows[0].id, secret()],
      );
    });
    res.cookie("dd_session", sessionValue, {
      ...cookieOptions,
      maxAge: 7 * 86400000,
    });
    res.redirect("/");
  });
  app.get(
    "/",
    async (req, res, next) => {
      if (!cookie(req, "dd_session")) {
        res.send(
          '<!doctype html><html lang="en"><title>DeadlineDealer</title><h1>DeadlineDealer</h1><p>Gmail deadlines, reviewed by you.</p><a href="/auth/google">Sign in with Google</a></html>',
        );
        return;
      }
      next();
    },
    auth,
    async (_req, res) => {
      const s = res.locals.session as Session;
      const [messages, deadlines, health, account] = await Promise.all([
        loadMessages(pool, s.account_id),
        loadDeadlines(pool, s.account_id),
        loadHealth(pool, s.account_id),
        pool.query(
          "SELECT connected,timezone,preferences FROM accounts WHERE id=$1",
          [s.account_id],
        ),
      ]);
      res.send(
        view(
          messages,
          deadlines,
          s.csrf,
          account.rows[0].connected,
          config.ENABLE_REAL_EMAIL_EXTRACTION === "true",
          account.rows[0],
          { health, filter: z.enum(["review", "attention", "processing", "all"]).catch("review").parse(_req.query.filter),
            query: typeof _req.query.q === "string" ? _req.query.q.slice(0, 100) : "",
            notice: _req.query.notice === "accepted" ? "Saved. Queued changes will appear in Calendar after processing." : _req.query.notice === "conflict" ? "The item changed or could not be approved. Check its current state, due time and chosen deadline, then try again." : undefined },
        ),
      );
    },
  );
  app.use("/api", auth, (req, res, next) => {
    if (!["GET", "HEAD"].includes(req.method)) {
      const s = res.locals.session as Session;
      if (
        req.get("origin") !== config.APP_ORIGIN ||
        (req.get("x-csrf-token") ?? req.body?.csrf) !== s.csrf
      ) {
        res.sendStatus(403);
        return;
      }
    }
    next();
  });
  app.get("/api/me", async (_req, res) => {
    const s = res.locals.session as Session;
    const account = (
      await pool.query(
        "SELECT id,connected,timezone,preferences,created_at FROM accounts WHERE id=$1",
        [s.account_id],
      )
    ).rows[0];
    res.json({ account, csrf: s.csrf });
  });
  app.get("/api/status", async (_req, res) => {
    const account = (res.locals.session as Session).account_id;
    const [health, jobs, messages, workers] = await Promise.all([
      loadHealth(pool, account),
      pool.query(
        "SELECT status,count(*)::int AS count FROM jobs WHERE account_id=$1 GROUP BY status",
        [account],
      ),
      pool.query(
        "SELECT status,count(*)::int AS count FROM messages WHERE account_id=$1 GROUP BY status",
        [account],
      ),
      pool.query(
        "SELECT count(*)::int AS count FROM worker_heartbeats WHERE seen_at>now()-interval '6 minutes'",
      ),
    ]);
    res.json({
      health,
      processingEnabled: config.ENABLE_REAL_EMAIL_EXTRACTION === "true",
      recentWorkers: workers.rows[0].count,
      jobs: jobs.rows,
      messages: messages.rows,
    });
  });
  app.get("/api/messages/:id/suggestions", async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const account = (res.locals.session as Session).account_id;
    const message = (await pool.query("SELECT extraction,subject,thread_id FROM messages WHERE id=$1 AND account_id=$2", [id, account])).rows[0];
    if (!message) { res.status(404).json({ error: "NOT_FOUND" }); return; }
    if (!["extension", "cancellation"].includes(message.extraction?.action)) { res.json({ items: [] }); return; }
    const candidates = await loadDeadlines(pool, account);
    res.json({ items: suggestTargets(message.extraction.title || message.subject, message.thread_id,
      candidates.filter(d => d.status === "ACTIVE").map(d => ({ id: d.id, title: d.title, version: d.version ?? 1, thread_id: d.thread_id }))) });
  });
  const pagination = z.object({
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  });
  for (const resource of [
    "messages",
    "deadlines",
    "jobs",
    "audit_events",
  ] as const) {
    app.get(
      "/api/" + (resource === "audit_events" ? "audit" : resource),
      async (req, res) => {
        const { page, limit } = pagination.parse(req.query);
        const s = res.locals.session as Session;
        const columns =
          resource === "jobs"
            ? "id,kind,message_id,deadline_id,status,attempts,run_at,error_code,created_at"
            : "*";
        // Table/column strings are a fixed allowlist, never request input.
        const result = await pool.query(
          `SELECT ${columns} FROM ${resource} WHERE account_id=$1 ORDER BY ${resource === "deadlines" ? "due_at" : "created_at"} DESC,id LIMIT $2 OFFSET $3`,
          [s.account_id, limit, (page - 1) * limit],
        );
        res.json({ page, limit, items: result.rows });
      },
    );
  }
  const respond = (req: Request, res: Response) =>
    req.is("application/x-www-form-urlencoded")
      ? res.redirect("/?notice=accepted")
      : res.status(202).json({ accepted: true });
  app.post("/api/sync", async (req, res) => {
    if (config.ENABLE_REAL_EMAIL_EXTRACTION !== "true") {
      res.status(409).json({ error: "PROCESSING_DISABLED" });
      return;
    }
    await pipeline.schedule((res.locals.session as Session).account_id);
    respond(req, res);
  });
  const review = z.object({
    choice: z.enum(["approve", "reject", "retry"]),
    due: z.union([z.iso.datetime({ offset: true }), z.literal("")]).optional(),
    title: z.string().trim().min(1).max(160).optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    targetVersion: z.coerce.number().int().positive().optional(),
    targetChoice: z.string().regex(/^[0-9a-f-]{36}:[1-9][0-9]{0,8}$/i).optional(),
    targetId: z.union([z.uuid(), z.literal("")]).optional(),
  });
  app.post("/api/messages/:id/review", async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const input = review.parse(req.body?.choice === "approve" ? req.body : { choice: req.body?.choice });
    const [targetId, targetVersion] = input.targetChoice?.split(":") ?? [];
    try {
      await pipeline.review(
        (res.locals.session as Session).account_id,
        id,
        { ...input, targetId: targetId ? z.uuid().parse(targetId) : input.targetId, targetVersion: targetVersion ? Number(targetVersion) : input.targetVersion },
      );
      respond(req, res);
    } catch (error) {
      if (!(error instanceof ReviewConflictError)) throw error;
      if (req.is("application/x-www-form-urlencoded")) { res.redirect("/?notice=conflict"); return; }
      res.status(409).json({
        error: "REVIEW_CONFLICT",
        message:
          "Check the item state, future ISO time and active target. A queued change must finish first.",
      });
    }
  });
  const savePreferences = async (req: Request, res: Response) => {
    let preferences: unknown = req.body?.preferences;
    if (typeof preferences === "string") {
      try {
        preferences = JSON.parse(preferences);
      } catch {
        res.status(400).json({ error: "INVALID_PREFERENCES_JSON" });
        return;
      }
    }
    const input = z
      .object({ timezone: z.string().max(64), preferences: preferencesSchema })
      .strict()
      .parse({ timezone: req.body?.timezone, preferences });
    try {
      new Intl.DateTimeFormat("en", { timeZone: input.timezone });
    } catch {
      res.status(400).json({ error: "INVALID_TIMEZONE" });
      return;
    }
    await pool.query(
      "UPDATE accounts SET timezone=$2,preferences=$3 WHERE id=$1",
      [
        (res.locals.session as Session).account_id,
        input.timezone,
        input.preferences,
      ],
    );
    if (req.is("application/x-www-form-urlencoded")) res.redirect("/");
    else res.json({ saved: true });
  };
  app.patch("/api/preferences", savePreferences);
  app.post("/api/preferences", savePreferences);
  app.post("/api/logout", async (req, res) => {
    await pool.query("DELETE FROM sessions WHERE token_hash=$1", [
      (res.locals.session as Session).token_hash,
    ]);
    res.clearCookie("dd_session", cookieOptions);
    respond(req, res);
  });
  for (const deleting of [false, true])
    app.post(
      deleting ? "/api/delete-account" : "/api/disconnect",
      async (req, res) => {
        const accountId = (res.locals.session as Session).account_id;
        const lock = await pool.connect();
        let acquired = false;
        try {
          acquired = (
            await lock.query(
              "SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS acquired",
              [accountId],
            )
          ).rows[0].acquired;
          if (!acquired) {
            res.status(409).json({ error: "PROCESSING_IN_PROGRESS" });
            return;
          }
          const account = (
            await pool.query(
              "SELECT credentials,calendar_id FROM accounts WHERE id=$1",
              [accountId],
            )
          ).rows[0];
          if (
            deleting &&
            (req.body.removeCalendar === true ||
              req.body.removeCalendar === "true") &&
            account.calendar_id
          ) {
            if (!account.credentials) {
              res.status(409).json({ error: "RECONNECT_TO_DELETE_CALENDAR" });
              return;
            }
            const { decryptToken } = await import("./crypto.js");
            const client = new google.auth.OAuth2(
              config.GOOGLE_CLIENT_ID,
              config.GOOGLE_CLIENT_SECRET,
              config.GOOGLE_REDIRECT_URI,
            );
            client.setCredentials(
              decryptToken(account.credentials, config.key),
            );
            try {
              await google
                .calendar({ version: "v3", auth: client })
                .calendars.delete({ calendarId: account.calendar_id });
            } catch (error) {
              const status = (error as { response?: { status?: number } })
                ?.response?.status;
              if (status !== 404 && status !== 410) throw error;
            }
          }
          if (account.credentials) {
            const { decryptToken } = await import("./crypto.js");
            const credentials = decryptToken(account.credentials, config.key);
            try {
              await new google.auth.OAuth2().revokeToken(
                credentials.refresh_token,
              );
            } catch {
              console.warn(
                JSON.stringify({
                  event: "remote_revocation_failed",
                  requestId: res.locals.requestId,
                }),
              );
            }
          }
          await transaction(pool, async (tx) => {
            if (deleting)
              await tx.query("DELETE FROM accounts WHERE id=$1", [accountId]);
            else {
              await tx.query(
                "UPDATE accounts SET connected=false,credentials=NULL WHERE id=$1",
                [accountId],
              );
              await tx.query(
                "UPDATE jobs SET status='DEAD',error_code='DISCONNECTED',lease_id=NULL,lease_until=NULL WHERE account_id=$1 AND status IN ('QUEUED','RUNNING')",
                [accountId],
              );
              await tx.query(
                "UPDATE messages SET status='FAILED',error_code='DISCONNECTED' WHERE account_id=$1 AND status IN ('PENDING','READY')",
                [accountId],
              );
            }
          });
          if (deleting) res.clearCookie("dd_session", cookieOptions);
          respond(req, res);
        } finally {
          try {
            if (acquired)
              await lock.query(
                "SELECT pg_advisory_unlock(hashtextextended($1,0))",
                [accountId],
              );
          } finally {
            lock.release();
          }
        }
      },
    );
  app.use(
    (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const bodyError = error as { type?: string };
      if (bodyError?.type === "entity.parse.failed") {
        res.status(400).json({ error: "INVALID_JSON" });
        return;
      }
      if (bodyError?.type === "entity.too.large") {
        res.status(413).json({ error: "BODY_TOO_LARGE" });
        return;
      }
      if (error instanceof z.ZodError) {
        res.status(400).json({
          error: "VALIDATION_ERROR",
          fields: error.issues.map((i) => i.path.join(".")),
        });
        return;
      }
      console.error(
        JSON.stringify({
          event: "request_failed",
          requestId: res.locals.requestId,
        }),
      );
      res
        .status(500)
        .json({ error: "INTERNAL_ERROR", requestId: res.locals.requestId });
    },
  );
  return app;
}
