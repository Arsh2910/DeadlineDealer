# Design decisions

## 2026-11-30: PostgreSQL résumé backend

User requested a production-style architecture for a résumé project without deployment/marketing. The default app now uses PostgreSQL via `pg` and SQL migrations; the SQLite prototype remains available as `npm run local`.

Chose a PostgreSQL job table over Redis/BullMQ so message/cursor changes and enqueue operations share a transaction. Claims use `SKIP LOCKED`, renewable leases and lease-owner checks. Per-account advisory locks serialize external side effects, while independent accounts can run on separate workers. Direct SQL makes these concurrency boundaries explicit; Prisma would still require raw SQL for most queue claims.

API and worker can run separately. Account-scoped sessions, encrypted database credentials, per-account calendars, Gmail history recovery, structured error codes, revision-checked review updates, Compose and real PostgreSQL integration tests replace the earlier single-process assumptions. Event delivery remains at least once; first calendar creation still has a crash window. Public hosting, Pub/Sub, operational readiness and provider policy verification are not claimed complete.

## 2026-11-29: Personal local MVP scope

- SQLite via Node 24's built-in `node:sqlite`, replacing the planned PostgreSQL/Redis stack for this single-process version.
- A persisted paginated inbox scan window plus message-ID uniqueness replaces Pub/Sub/history cursors for now. Scanning and worker state survive restart; external calls remain outside SQLite transactions.
- Store extraction before Calendar writes. Deterministic IDs let a crashed delivery replay safely, and extraction is reused on delivery retries.
- Review changes explicitly select an existing Calendar deadline. Extensions and cancellations never select targets automatically.
- Server-rendered review forms keep the frontend small. Bind only to loopback; use escaped content, same-site OAuth state cookie, one-time expiring OAuth state, and CSRF tokens for mutations.
- User approved completing the remaining local MVP in one implementation pass, superseding the earlier handwritten/single-slice build sequence. Cloud deployment and multiple users remain out of scope.

## 2026-11-29: Encrypted local OAuth token storage

- Store the single-user proof-of-concept credentials in an ignored local file encrypted with AES-256-GCM.
- Supply the 32-byte encryption key separately through `TOKEN_ENCRYPTION_KEY`.
- Treat missing storage as disconnected, but fail loudly for corrupt data or a wrong key.
- Keep OAuth callback and inbox synchronization as separate routes so a stored refresh token can be reused after restart.

Why: a refresh token is a long-lived secret and must not be committed or stored as plaintext. AES-GCM supplies both confidentiality and tamper detection. The storage interface can later be replaced by a PostgreSQL implementation without changing Gmail processing.

## 2026-11-29: Configurable AI provider

- Use local Ollama with `qwen3.5:4b` by default for private, quota-free development.
- Keep Gemini available through `AI_PROVIDER=gemini` without changing callers.
- Require both providers to return the same JSON schema and pass the same Zod validation.

Why: provider selection should not leak into Gmail or Calendar code. Ollama avoids sending development email text to a cloud model, while the optional Gemini path remains useful for later quality comparisons and deployment.

## 2026-11-29: Gmail body normalization

- Prefer `text/plain` MIME parts.
- When an email only contains HTML, convert it locally with `html-to-text` instead of sending raw markup to the model.
- Ignore attachment bodies during deadline extraction.

Why: Gemini receives smaller, readable input and the backend does not need to maintain a fragile custom HTML parser. A custom tag-stripping function was rejected because malformed HTML, entities and layout are easy to handle incorrectly.

## 2026-11-29: Calendar representation and access

- Create a dedicated secondary calendar named `DeadlineDealer` using the narrow `calendar.app.created` scope.
- Store its ID in the ignored `.deadline-dealer/calendar-state.json` file for this single-user proof of concept. A multi-user version will store one calendar ID per user in PostgreSQL.
- Represent a deadline as a private, transparent 15-minute event beginning at the due instant, with popup reminders 24 hours and 1 hour beforehand.

Why: a dedicated calendar is easy to enable, hide or delete, while a short transparent event preserves the exact deadline without blocking the user's availability. An all-day event loses the due time; a zero-duration event is not a useful Calendar representation.

## 2026-11-29: Calendar retry safety

- Derive a deterministic Google Calendar event ID from the Gmail message ID.
- Attempt insertion first; if Google reports that the ID already exists, update that same event.
- Only `AUTO_ADD` decisions create events. Reviews, extensions and cancellations wait for later review and deadline-matching slices.

Why: retrying the same email cannot create duplicate events. Extensions and cancellations need matching against an existing stored deadline before Calendar can safely update or remove anything.

## 2026-12-08: Explainable review and honest extraction evaluation

- Keep the existing PostgreSQL queue and server-rendered dashboard. Add review/history/error filters, editable extracted fields, local date formatting and actionable service recovery details rather than introducing a new frontend framework or monitoring stack.
- Suggest account-scoped active deadline targets from title overlap and source Gmail thread. Conflicting numeric identifiers disqualify a candidate. A suggestion is not an identity claim: users explicitly choose a target and confirm its version before Calendar enqueueing.
- Store last successful inbox sync only in the same transaction that durably records discovery and advances history. Store short decision explanations alongside extraction; full email bodies remain transient.
- Add a separate synthetic read-only demo that imports no OAuth, database or extraction setup. It cannot mutate a real inbox or Calendar.
- Separate deterministic reference replay from live-provider evaluation. Score actual decision/action/date/evidence outcomes, not model confidence equality. The small synthetic regression set cannot establish real-inbox accuracy.
- Preserve the single-result extraction contract. Multiple independent deadlines are review cases, not silently complete multi-deadline extraction.
- Use HTTP readiness with bounded startup diagnostics for the SQLite compatibility test rather than relying on a single stdout chunk and a short cold-start timeout.
- Allow local PostgreSQL/test ports to be overridden when Windows reserves the defaults. Preserve existing named volumes.
