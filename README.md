# DeadlineDealer — local MVP

Personal Gmail deadline tracker using local Ollama, SQLite and a dedicated Google Calendar. Connect Google once, keep the app running, and review uncertain deadlines in the browser.

## Run

Requires Node 24+, npm, Ollama with `qwen3.5:4b`, and a Google OAuth web client with Gmail and Calendar APIs enabled. Register `http://localhost:3001/oauth2/callback` as an authorized redirect URI and add your account as a test user.

1. Run `npm install` and `ollama pull qwen3.5:4b`.
2. Copy `.env.example` to `.env` if you do not already have one. Preserve existing secrets.
3. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI`.
4. Run `npm run token:key` once. Paste its output into `TOKEN_ENCRYPTION_KEY` in `.env`. Keep this key stable and private; losing it prevents decrypting saved credentials.
5. Set `AI_PROVIDER=ollama`, `OLLAMA_MODEL=qwen3.5:4b`, and `ENABLE_REAL_EMAIL_EXTRACTION=true`. Ensure Ollama is running on `http://127.0.0.1:11434`.
6. Run `npm start` and open `http://localhost:3001`. Connect Google, then refresh the page to see progress.

`npm run gmail` starts the same app; `npm run dev` restarts on edits. Stop any older process on port 3001 first.

## Behavior

- Polls every 60 seconds, with a lock preventing overlapping work. The initial scan includes the last seven days of inbox mail. Later scans overlap by one hour, paginate all results, and retain discovered messages in SQLite before advancing the scan position.
- `GMAIL_MAX_RESULTS=1` limits AI work per poll, not discovery. Newest discovered items are processed first. Raise this to drain a large backlog faster.
- Stores Gmail IDs, subject, structured extraction, short source quote, processing state and Calendar IDs. Full bodies and sender addresses are not stored in SQLite.
- Completed/reviewed/rejected messages are not extracted repeatedly. A Calendar failure retries the saved extraction. After five failures the dashboard offers manual retry; delays increase from 30 seconds up to one hour.
- High-confidence relevant new deadlines become private, transparent 15-minute events at the exact deadline, with one-day and one-hour popup reminders. Reminders already in the past cannot be delivered retroactively.
- Past/far-future dates, unresolved dates, unverified quotes and truncated long emails require review. Rejected messages remain visible and can be reconsidered.
- Approve a new item or edit its ISO date/time with offset. For an extension/cancellation, explicitly select the existing synced deadline. Approved changes reuse or delete that event; the model never chooses the target automatically.
- Matching title/date announcements go to review. Semantic matching and fuzzy deduplication across unrelated messages are not implemented.
- Disconnect revokes Google access where possible and deletes the encrypted local token. History and Calendar events remain. Clear history removes local records, allowing inbox messages to be processed again; it does not remove Google events.

## Privacy and operating limits

Local data lives in ignored `.deadline-dealer/`: encrypted credentials, a plaintext SQLite database of extracted metadata, and the Calendar ID. Do not share this directory or `.env`. Encryption protects saved token contents; someone with access to both the key and token file can decrypt them.

This is a single-account, single-process app bound to loopback. Use one running instance. Switching accounts requires separate token, SQLite and Calendar state paths. It has no internet-facing login/session system.

Your computer and Ollama must stay on for extraction. Google delivers reminders for already-created events independently. OAuth tokens may expire or be revoked, particularly while a Google app is in external testing; reconnect when needed.

Set `AI_PROVIDER=gemini` and `GEMINI_API_KEY` only when you intend to send email text to that cloud provider. There is no automatic cloud fallback. This local MVP does not implement Pub/Sub, Gmail history cursors, multi-user hosting, or a durable distributed queue. Polling uses a persisted date window and SQLite inbox instead.

## Checks

```powershell
npm test
npm run typecheck
npm run extract -- clear-assignment
npm run extract -- shopping-promotion
```

To verify live restart persistence: connect once, wait for the encrypted token file, stop/restart, and confirm the page still says Google connected. Send a synthetic future assignment from another account, wait for polling, and check Calendar. Resyncing the same message should not call AI again or create another event. Unit tests use synthetic mail and mocked Google APIs.
