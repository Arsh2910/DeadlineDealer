# Design decisions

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
