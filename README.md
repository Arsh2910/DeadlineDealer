# DeadlineDealer

AI-assisted Gmail deadline extraction with PostgreSQL, a durable job queue and Google Calendar synchronization. A backend résumé project: runnable locally, with production-style boundaries and failure handling. It has not been operated as a public service.

For a guided explanation, open [project-guide.html](project-guide.html) in a browser. It works offline and includes the architecture, database map, interactive failure simulation, source-reading route and a complexity review.

See the [repository flow diagram and reliability guide](docs/ARCHITECTURE-AND-RELIABILITY.md) for the production, demo, and verification paths.

## Review, evaluation and credential-free demo

Run `npm run demo` and open http://127.0.0.1:3002 to explore synthetic review, recovery and history states without Google, PostgreSQL or a model. This preview has no mutation endpoints.

The main dashboard now shows source evidence, decision explanations, editable titles/due times/timezones, suggested extension/cancellation targets, local dates, queue attempts/retry times, last successful sync and worker heartbeat status. Suggestions never automatically select a target. Changes require its current revision. JSON clients must send `targetId` and `targetVersion` for extensions/cancellations; `/api/messages/:id/suggestions` returns account-scoped candidate IDs and revisions. The server-rendered form carries the revision in its `targetChoice` value.

`npm run eval` validates the evaluation harness against reference outputs. `npm run eval:live` measures the configured provider against synthetic emails and writes `reports/extraction-live.json`. Reference replay is not model accuracy. The evaluation covers 15 cases and reports false additions, missed relevant deadlines, wrong dates and invalid outputs.

See [the demo and verification guide](docs/DEMO-AND-VERIFICATION.md) for architecture, reading order, measured checks, Windows port overrides and a live Gmail/Calendar test checklist. Apply new migrations before starting an existing installation.

## Stack and tradeoffs

- Node 24, TypeScript, Express 5, Zod.
- PostgreSQL 18 with `pg`, SQL migrations, composite foreign keys and parameterized queries.
- PostgreSQL-backed jobs with `FOR UPDATE SKIP LOCKED`, expiring leases, lease ownership checks, heartbeat renewal, retries and a dead-letter state.
- Google OAuth, Gmail history synchronization and an app-created Calendar per account.
- Ollama or Gemini through one structured-output extraction boundary. Provider selection is explicit; there is no cloud fallback.
- Server-rendered review page and JSON APIs; Docker Compose and CI checks.

SQL is used directly rather than Prisma because the important work here is explicit transactions, locking and durable queue semantics. Redis/BullMQ would be reasonable at larger scale, but the database queue keeps enqueueing and business changes in the same transaction, without a second datastore.

## Run locally

Requires Node 24+, Docker Desktop, a Google OAuth web client, and Ollama for local inference. In Google Cloud, enable Gmail and Calendar APIs, configure consent/test users, and register `http://localhost:3001/oauth2/callback`.

```powershell
npm install
docker compose up -d --wait postgres
```

Copy `.env.example` to `.env` only if you do not already have one. Preserve existing secrets. For an existing SQLite installation, add/update:

```dotenv
PORT=3001
HOST=127.0.0.1
APP_ORIGIN=http://localhost:3001
DATABASE_URL=postgresql://deadline:deadline_local_only@localhost:55432/deadline_dealer
GOOGLE_REDIRECT_URI=http://localhost:3001/oauth2/callback
BOOTSTRAP_DAYS=1
ENABLE_REAL_EMAIL_EXTRACTION=true
AI_PROVIDER=ollama
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen3.5:4b
```

Also set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `TOKEN_ENCRYPTION_KEY`. Generate the encryption key once with `npm run token:key`; keep it stable and private. The default database password is only for isolated local development; change both the Compose password and URL when needed.

```powershell
ollama pull qwen3.5:4b
npm run db:migrate
npm run dev
```

Open **http://localhost:3001**, sign in with Google, then refresh the page to see results. `npm run dev` runs API and worker together. Stop an older process on port 3001 before starting.

For separate compiled processes:

```powershell
npm run build
npm start
# In another terminal:
npm run worker
```

The API serves requests; the worker performs discovery, extraction and Calendar delivery. Starting only the API does not process emails. `/api/status` reports recent worker activity and your own job/message counts.

## Run with Compose

```powershell
docker compose --profile app build
docker compose --profile app run --rm api node dist/production/main.js --migrate
docker compose --profile app up -d api worker
```

Compose binds PostgreSQL to host port 55432 and the API to 3001 on loopback. Inside containers, Ollama uses `host.docker.internal:11434`. The API/worker image runs as the unprivileged `node` user. The API and worker use the same `APP_ORIGIN`, database and encryption key. PostgreSQL persists in a named volume.

## Processing flow

```mermaid
flowchart TD
  A[Google sign-in] --> B[Encrypted account credentials in PostgreSQL]
  B --> C[Worker schedules ingestion]
  C --> D[Gmail history cursor or bounded recovery scan]
  D --> E[Transaction: insert message IDs and extraction jobs; advance cursor]
  E --> F[Fetch and normalize email in memory]
  F --> G[Ollama or Gemini structured output]
  G --> H[Zod and relevance/date/evidence policy]
  H --> I[Rejected or review]
  H --> J[Transaction: save extraction, deadline and Calendar job]
  I --> K[User approves and selects update target]
  K --> J
  J --> L[Idempotent Calendar create/update/delete]
  L --> M[Transaction: mark completed and append audit event]
```

Initial synchronization scans the configured `BOOTSTRAP_DAYS` of inbox mail, default one day. A baseline history ID is captured before scanning so concurrent arrivals are picked up by the next pass. Incremental synchronization paginates Gmail history. A `404` expired cursor triggers the bounded scan again. IDs/jobs and the replacement cursor commit together; an incomplete scan never advances it. Recovery does not promise to recover every message older than the configured bootstrap window.

Each account has its own interests, timezone, encrypted credentials, cursor, messages and Calendar. Every authenticated query is scoped to that account. Composite foreign keys prevent attaching another account's message or deadline to a job.

## Reliability

- Queue keys and `(account_id,gmail_id)` prevent duplicate discovery work.
- Workers claim jobs without blocking each other. A per-account advisory lock serializes side effects for one account while allowing other accounts to run in parallel.
- A claimed job has a five-minute lease, renewed every 30 seconds. Expired work can be reclaimed; the old lease owner cannot commit completion. A process death releases its advisory lock.
- External network calls happen outside SQL transactions. Extraction and Calendar jobs are separate, so a Calendar failure reuses the saved extraction.
- Retries use exponential backoff with jitter, up to five attempts. Dead jobs remain visible with safe error codes; raw tokens, provider payloads and email bodies are not logged.
- Calendar event IDs derive from a durable deadline identity. A duplicate insert updates the same event. Delivery is **at least once**, not an exactly-once transaction across PostgreSQL and Google.
- Approved extensions/cancellations explicitly select an active deadline. Jobs carry its version; a stale update is refused rather than overwriting a newer change.
- Resolved future deadlines with strong relevance/deadline signals can be auto-added. Past, far-future, ambiguous, truncated and unverified-quote cases require review. Model scores are heuristic, not calibrated probabilities.
- Identical normalized title/date announcements require review. Fuzzy semantic matching is intentionally not automatic.

There is an unavoidable boundary around first-time Calendar creation: Google does not accept our idempotency key for creating a calendar. A crash after creation but before persisting its ID may leave an orphan secondary calendar. Event retries are deterministic; calendar creation is not exactly once.

## Review and APIs

The home page shows the latest 100 messages and deadlines with approve/reject/retry forms. Paginated JSON endpoints are available for the rest. Sign-in creates an opaque seven-day session; only its hash is stored. Mutations require both the configured Origin and the session CSRF token.

| Endpoint | Purpose |
| --- | --- |
| `GET /health/live`, `/health/ready` | Process and database readiness |
| `GET /auth/google`, `/oauth2/callback` | Google sign-in with expiring, one-use, browser-bound state |
| `GET /api/me` | Account settings and CSRF token |
| `GET /api/status` | Account queue counts and recent worker availability |
| `GET /api/messages`, `/api/deadlines`, `/api/jobs`, `/api/audit` | Account-scoped pagination, `?page=1&limit=25` |
| `POST /api/sync` | Schedule inbox discovery |
| `POST /api/messages/:id/review` | `{choice: approve/reject/retry, due?, targetId?}` |
| `PATCH /api/preferences` | `{timezone, preferences: {relevantCategories, blockedCategories}}` |
| `POST /api/logout` | Delete this browser session |
| `POST /api/disconnect` | Revoke access where available, erase tokens, stop account jobs |
| `POST /api/delete-account` | Delete account and dependent data; optional `{removeCalendar: true}` |

For JSON mutations, use `Content-Type: application/json`, `Origin: APP_ORIGIN`, your session cookie and `X-CSRF-Token` from `/api/me`. Due times must be ISO 8601 with an offset. Extensions/cancellations require a deadline UUID from your own account. Do not expose `/api/me` responses or cookies in screenshots.

Error codes include `MODEL_TIMEOUT`, `INVALID_MODEL_OUTPUT`, `INVALID_MODEL_JSON`, `PROVIDER_RATE_LIMIT`, `NETWORK_ERROR`, `GOOGLE_RECONNECT_REQUIRED`, `GOOGLE_PERMISSION_DENIED`, `STALE_TARGET`, and `DEADLINE_PASSED`. The UI retains the subject before extraction, and shows the failed stage. Review conflicts return 409; invalid request shapes return 400.

## Tests

```powershell
npm test
npm run typecheck
docker compose -f compose.test.yaml up -d --wait
npm run test:integration
npm run build
```

Integration tests use a disposable PostgreSQL database on port 55433 with synthetic messages and mocked Google/model APIs. They refuse database names not ending in `_test`, and truncate only that test database. Set `TEST_DATABASE_URL` for another dedicated test instance. Stop it with `docker compose -f compose.test.yaml stop` when finished. CI runs the same tests against a PostgreSQL service.

Tests cover transactions, competing claims, row locks, lease reclamation/fencing, retries/dead letters, account advisory locks, history pagination/recovery, cursor preservation on failure, extraction reuse, Calendar replay, ambiguous dates, tenant isolation and session/CSRF checks.

## Scope and privacy

This repository demonstrates backend architecture; it is not a claim of production operation or public-launch readiness. There is no deployment or marketing setup. Live Google consent and provider quality still need manual verification after configuration.

Only IDs, subjects, short evidence quotes and structured metadata are persisted; full bodies exist only in memory during processing. PostgreSQL metadata is not encrypted by the application; credentials use AES-256-GCM with a separate environment key. The worker's date/quote checks mitigate mistakes but cannot guarantee an LLM's interpretation.

Ollama processing requires the host machine to remain on. Google delivers reminders independently once events exist. Gemini is optional and sends email text to the configured cloud service; public use would require reviewing provider terms and Google's restricted-scope requirements. External-testing refresh tokens can expire; reconnect when requested.

Default hosting is loopback. A public service would still need HTTPS/proxy configuration, distributed abuse controls, secrets rotation, monitoring, backup/restore drills, retention rules, Google verification and a real operational review. The in-memory HTTP rate limiter is per API process. Sessions expire; metadata is retained until account deletion. No automatic retention policy is represented as implemented.

## SQLite prototype

`npm run local` still starts the original local MVP using `.deadline-dealer/`. Existing files and Calendar events are untouched. The PostgreSQL application uses new sessions/account records and requires a fresh Google connection. It does not silently import SQLite records or reuse the prototype's calendar; keep the prototype stopped while testing the new app.

## Source map

- `src/production/app.ts`: HTTP/session/OAuth boundaries and tenant-scoped API.
- `service.ts`: ingestion, extraction, review and Calendar orchestration.
- `queue.ts`, `runner.ts`: leases, retries, locking and job execution.
- `google.ts`, `crypto.ts`: Google clients, refresh persistence and credential encryption.
- `migrations/`: versioned PostgreSQL schema.
- `src/extraction/`: provider adapters, validation and decision policy.
- `src/gmail/`: MIME normalization; `src/calendar/`: event construction/idempotency.
