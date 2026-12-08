# Demo and verification

## Try the project without connecting an inbox

```powershell
npm ci
npm run demo
```

Open http://127.0.0.1:3002. This separate entry point renders the same dashboard with synthetic records. It imports no Google client, database configuration or model adapter. There are no mutation endpoints or approval forms. Search and the Review, Needs attention, Processing and History tabs work. Use `DEMO_PORT` if that port is occupied.

Walkthrough:

1. In Review, inspect the assignment extension and its suggested existing deadline. A title match and shared Gmail thread explain the suggestion; the software never selects a target for the user.
2. Inspect the ambiguous hackathon date and its evidence quote.
3. Open Needs attention to see the extraction timeout, attempt count, retry time and recovery guidance.
4. Open History and search for `headphone` to see a promotion rejected for low relevance.
5. Resize to a narrow screen. Dates remain in the displayed timezone and text wraps without horizontal scrolling.

All demo dates are relative to startup/request time. The counters and connection/queue states are illustrative, not a live service health report. Real approval and Calendar replay are covered by the isolated PostgreSQL integration tests.

## Architecture and reading order

```mermaid
flowchart TD
  G[Gmail history or bounded recovery] --> I[INGEST job]
  I --> T[Transaction: message IDs, cursor, EXTRACT jobs]
  T --> M[Fetch body in memory; call configured model]
  M --> V[Zod validation, evidence and date checks]
  V --> P[Backend decision]
  P --> R[Review: evidence, edits, suggested target]
  P --> N[New deadline]
  R --> C[Confirmed target and revision]
  N --> Q[Durable CALENDAR job]
  C --> Q
  Q --> E[Deterministic Calendar event ID]
  E --> A[Delivery audit and message status]
```

- `src/production/service.ts`: external calls outside short transactions; cursor advancement and job insertion together; explicit confirmation of extensions/cancellations.
- `src/production/matching.ts`: title-token similarity and Gmail thread evidence. Conflicting assignment numbers disqualify a suggestion. This is a heuristic, not identity proof.
- `src/production/dashboard-data.ts`: account-scoped display queries, job state, sync timestamps and worker heartbeat summaries.
- `src/production/view.ts`: escaped server-rendered HTML; no frontend build system or browser JavaScript is needed for the review page.
- `src/production/queue.ts`: claims, leases, retries and dead-letter state.
- `src/extraction/evaluation-cases.ts` and `evaluation.ts`: synthetic cases and outcome scoring.

The review page searches the latest 100 messages. Target suggestions consider up to 1,000 stored deadlines and show at most three suggestions. Inspect the original email for ambiguous or unrelated matches. No sender address, full email body or embedding store was added.

## Evaluate extraction without confusing fixtures with model accuracy

```powershell
npm run eval
# Calls the provider explicitly selected in AI_PROVIDER, with synthetic emails only:
npm run eval:live
# Measure one case while iterating on a prompt:
npm run eval:live -- --case=prompt-injection
```

`eval` replays reference outputs through validation and scoring. It is a deterministic test of the fixtures/evaluation harness, **not a model benchmark**. CI runs this mode without provider credentials.

`eval:live` sends 15 synthetic emails through the existing Ollama/Gemini boundary. There is no fallback provider. Gemini may incur provider costs; Ollama requires its local service/model. Results are written to ignored `reports/extraction-live.json`; replay uses a separate file. Reports include run mode, provider/model identifier, generation time, per-case failures and aggregate counts. Do not publish a replay pass rate as AI accuracy.

Cases include clear deadlines, relative dates, unspecified timezones, ambiguous midnight, missing time, extensions, cancellations, a repeated announcement, university merchandise advertising, retrospective newsletters, past dates, multiple independent deadlines and prompt injection.

Scoring compares the allowed backend decision, action, actual due instant and verbatim evidence. It does not require identical title wording or exact confidence scores. Equivalent ISO timestamps with different offsets compare as the same instant. Metrics count false automatic additions, missed relevant deadlines, wrong dates and invalid/provider-failed outputs separately. The small hand-authored set is a regression set, not a representative estimate of real-inbox accuracy. Duplicate announcements are additionally checked at the pipeline/database boundary; the model alone has no stored history.

The one-result extraction contract cannot represent multiple independent deadlines. Such messages should enter review; extracting all deadlines is intentionally not represented as implemented.

## Run deterministic checks

```powershell
npm run typecheck
npm test
docker compose -f compose.test.yaml up -d --wait
npm run test:integration
npm run build
npm run eval
```

If Windows reserves port 55433, choose an available port and use it for both commands:

```powershell
$env:TEST_DB_PORT = '16633'
$env:TEST_DATABASE_URL = 'postgresql://deadline_test:deadline_test@localhost:16633/deadline_dealer_test'
docker compose -f compose.test.yaml up -d --wait
npm run test:integration
```

Integration tests only accept a database name ending in `_test`. They truncate synthetic account data in that test database. They must never point to your development database.

Verified on 8 December 2026: 62 unit tests, 30 PostgreSQL integration tests, typecheck, build, and 15/15 reference replay cases passed. The synthetic demo's review/recovery navigation, history search and desktop/mobile layout were checked in a browser. The responsive check used a 390px viewport and found no horizontal page overflow. Live model quality and live Google consent/delivery were not measured during this pass.

## Confirm a live flow manually

1. Apply migrations with `npm run db:migrate`, start the configured model, then run `npm run dev`.
2. Connect your own Google test account and send a synthetic assignment email from a second account. Check the dedicated Calendar's event, due time, source reference and reminders.
3. Send an extension. Inspect the suggested target, explicitly choose it and confirm. The form sends the displayed target revision, so a concurrent change forces a refresh instead of overwriting an unseen update.
4. Send a cancellation and confirm the same target. Verify that it disappears from Calendar while its stored deadline becomes cancelled.
5. Stop the provider, ingest another synthetic email and inspect the retry state. Restore the provider, then retry when automatic attempts have stopped.
6. Reconnect after revoking Google access and confirm the worker can resume. Do not use screenshots containing OAuth tokens, cookies or real email text.

These steps write real Google Calendar data and require your configured test account. They are not silently executed by the demo or evaluation commands.

On the implementation machine, Windows blocked development port 55432 as well. The ignored local `.env` now uses `POSTGRES_PORT=16632` and a matching local `DATABASE_URL`. The original named PostgreSQL volume and credentials were preserved, and migration 003 was applied. The committed default remains 55432 for other machines. No real Gmail or Calendar API calls were made during verification.
