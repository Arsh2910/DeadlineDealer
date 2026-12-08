import type { ViewMessage, ViewDeadline, ViewHealth } from "./view.js";
import { extractionFixtures } from "../extraction/fixtures.js";
export function demoData(now = Date.now()): { messages: ViewMessage[]; deadlines: ViewDeadline[]; health: ViewHealth } {
  const base = extractionFixtures[0]!.expected;
  const due = new Date(now + 3 * 86400000);
  const deadline = { id: "demo-assignment", title: "DBMS Assignment 3 submission", due_at: due, status: "ACTIVE", version: 2, thread_id: "demo-thread" };
  const make = (id: string, changes: Partial<ViewMessage>): ViewMessage => ({ id, gmail_id: `synthetic-${id}`, subject: "DBMS Assignment 3", status: "REVIEW", error_code: null, error_stage: null, extraction: { ...base, due_datetime: due.toISOString(), source_quote: "Please submit DBMS Assignment 3 through the university portal." }, ...changes });
  return {
    messages: [
      make("extension", { thread_id: "demo-thread", subject: "DBMS Assignment 3 extended", extraction: { ...base, action: "extension", due_datetime: new Date(now + 5 * 86400000).toISOString(), source_quote: "The submission deadline for DBMS Assignment 3 has been extended by two days." } }),
      make("ambiguous", { extraction: { ...base, title: "Hackathon registration", type: "hackathon", due_datetime: null, ambiguity_reason: "The email says midnight without specifying the start or end of the day.", source_quote: "Registration closes at midnight on Friday." } }),
      make("timeout", { subject: "Backend internship application", status: "PENDING", extraction: null, error_code: "MODEL_TIMEOUT", error_stage: "EXTRACT", job_status: "QUEUED", attempts: 2, run_at: new Date(now + 60000) }),
      make("synced", { status: "SYNCED", job_status: "DONE", attempts: 1 }),
      make("promotion", { subject: "Headphone sale ends soon", status: "REJECTED", extraction: { ...base, title: "Headphone sale", type: "promotion", relevance_confidence: 0.01, due_datetime: due.toISOString(), source_quote: "Our headphone sale ends this Friday." } }),
    ],
    deadlines: [deadline],
    health: { recentWorkers: 1, lastSyncedAt: new Date(now - 30000), nextSyncAt: new Date(now + 30000), queued: 1, running: 0, dead: 0 },
  };
}
