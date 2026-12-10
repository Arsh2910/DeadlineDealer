# DeadlineDealer architecture and reliability

## Repository flow

```mermaid
flowchart TD
  Browser["Browser or JSON client"]
  Gmail["Google Gmail"]
  OAuth["Google OAuth"]
  Calendar["Google Calendar"]
  Model["Ollama or Gemini"]

  subgraph Production["PostgreSQL application"]
    Main["main.ts · API, worker, or both"]
    API["Express app · dashboard, session, CSRF, review, status"]
    Worker["Worker loop · schedule, claim, run, renew lease"]
    DB[("PostgreSQL · credentials, sessions, messages, deadlines, jobs, audit")]
    Ingest["INGEST · history pagination or bounded inbox scan"]
    Extract["EXTRACT · fetch and normalize email"]
    Parse["Validate model output, evidence, relevance, and dates"]
    Decide{"Extraction decision"}
    Review["Human review · edit, approve, reject, or retry"]
    CalendarJob["CALENDAR · validate target version and apply change"]
    Failure["Provider-aware error handling"]
    Retry{"Retryable and attempts remain?"}
    Dead["Dead job · visible in the dashboard"]
    Signals["SIGINT or SIGTERM"]
    Drain["Drain HTTP and worker, then close the pool"]

    Main --> API
    Main --> Worker
    Browser --> API
    API <-->|"Sign in and redirect"| OAuth
    API <-->|"Read and write account state"| DB
    API -->|"Request sync"| DB
    API <--> Review
    Worker <-->|"Heartbeat and leased job queue"| DB
    Worker --> Ingest
    Worker --> Extract
    Worker --> CalendarJob
    Ingest <-->|"List messages and read history"| Gmail
    Ingest -->|"Commit cursor, discovered IDs, and extraction jobs together"| DB
    Extract <-->|"Fetch by message ID"| Gmail
    Extract <-->|"Request structured extraction"| Model
    Extract --> Parse --> Decide
    Decide -->|"Reject or skip"| DB
    Decide -->|"Needs review"| Review
    Review -->|"Save decision or enqueue approved change"| DB
    Decide -->|"Eligible for automatic creation"| DB
    CalendarJob <-->|"Create, update, or delete by stable event ID"| Calendar
    CalendarJob -->|"Commit deadline, job outcome, and audit event"| DB
    Ingest -.-> Failure
    Extract -.-> Failure
    CalendarJob -.-> Failure
    Failure --> Retry
    Retry -->|"Yes · schedule with backoff"| DB
    Retry -->|"No"| Dead --> DB
    Signals --> Drain
    Drain -.-> API
    Drain -.-> Worker
    Drain -.-> DB
  end

  subgraph Other["Demo, prototype, and verification"]
    Demo["npm run demo · synthetic read-only dashboard"]
    Legacy["npm run local · original Gmail and Calendar prototype"]
    SQLite[("Local SQLite state")]
    Eval["npm run eval · replay fixtures"]
    LiveEval["npm run eval:live · evaluate model on synthetic emails"]
    CI["CI · typecheck, unit tests, PostgreSQL integration tests, replay, build"]
    Migrate["npm run db:migrate · apply versioned SQL"]
  end

  Browser --> Demo
  Legacy <--> SQLite
  Legacy <--> Gmail
  Legacy <--> Calendar
  Legacy <--> Model
  LiveEval <--> Model
  CI --> Eval
  CI -->|"Use a disposable database and mocked providers"| Production
  Migrate --> DB
```

Follow [the verification guide](DEMO-AND-VERIFICATION.md) for local setup and the live workflow. The production entry point is [main.ts](../src/production/main.ts). [app.ts](../src/production/app.ts) handles HTTP and user state, [runner.ts](../src/production/runner.ts) owns worker execution, and [service.ts](../src/production/service.ts) contains the Gmail, model, and Calendar stages.

## Shutdown and failure handling

| Change | Behavior |
| --- | --- |
| Coordinated shutdown | On a stop signal, the API stops accepting connections and the worker stops its polling loop. If the worker was still scheduling, it skips the next claim. A claim already in progress can finish as part of the drain. PostgreSQL closes after both drains settle, including when a drain reports an error. The process watchdog is 150 seconds, and the Compose grace period is 160 seconds for the API and worker. |
| Provider-specific errors | Google and model calls attach their source before the queue decides what to do. Google credential expiry can require reconnection. Model authorization errors stop automatic attempts and leave Google credentials intact. Google quota errors and HTTP 429s use the later of queue backoff and a valid `Retry-After` value, with the header-derived delay capped at 24 hours. |
| Token persistence | A failed flush logs `google_token_persistence_failed` with the job ID and kind. The original job error still reaches the queue. A job whose work committed keeps that outcome. |
| Worker health and ownership | The worker updates its heartbeat every 30 seconds independently of slow jobs. The running job renews its own lease separately. A failed renewal query and a renewal that matched zero rows produce distinct logs. Expired leases cannot be renewed or used to record a failure. During shutdown, the worker waits for its active work and heartbeat write before removing its heartbeat row. |

A worker heartbeat shows the process can reach PostgreSQL. A job lease is the time-limited permission to update one job. The job's lease checks still protect PostgreSQL state if a worker loses ownership during an external request. Calendar event writes remain replayable using stable event IDs.

## Verification

1. Run `npm run typecheck`, `npm test`, and `npm run build`. The tests cover provider-specific authorization, HTTP-date retry hints, and the heartbeat during a slow worker tick.
2. Use the disposable PostgreSQL setup in the [verification guide](DEMO-AND-VERIFICATION.md), then run `npm run test:integration`. The suite covers a model 401 alongside a token write failure, rate-limit rescheduling, and revoked Google access.
3. In a test installation with a slow synthetic extraction, run `docker compose --profile app stop api worker`. Confirm each process logs `shutdown_started`, the active job can finish, and the worker stops claiming jobs. Restart the services and check for duplicate Calendar events. Use the live checklist in the verification guide if running against a Google test account.

## Further improvements

1. **Separate review conflicts from infrastructure failures.** The API currently sends generic review exceptions as `409 REVIEW_CONFLICT`. Use typed review errors for stale targets and invalid state, and send database or unexpected failures through the HTTP error handler with a request ID.
2. **Make Calendar recovery explicit.** Test the case where the app-created calendar has been deleted remotely. Define when the app should recreate it and how to reconcile saved events. Initial calendar creation still has an interruption window between the Google write and the database write.
3. **Exercise failures at process boundaries in CI.** Start the compiled worker against the test database, pause a synthetic provider response, send SIGTERM, and assert that the in-flight write completes before exit. Add a separate forced-stop test to verify lease recovery and event replay.
4. **Measure model quality and live delivery before wider use.** Run the synthetic set against the actual configured model and repeat the Gmail-to-Calendar flow with a Google test account. Track false automatic additions and missed deadlines before adjusting the auto-add policy.
