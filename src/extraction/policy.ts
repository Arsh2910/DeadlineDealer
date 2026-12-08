import type { DeadlineExtraction } from "./deadline-extraction.schema.js";
import { deriveExtractionDecision } from "./decision.js";

export function safeDecision(extraction: DeadlineExtraction, now = Date.now()) {
  const decision = deriveExtractionDecision(extraction);
  if (
    decision === "AUTO_ADD" &&
    extraction.due_datetime &&
    (Date.parse(extraction.due_datetime) <= now ||
      Date.parse(extraction.due_datetime) > now + 366 * 86400000 ||
      extraction.ambiguity_reason)
  )
    return "NEEDS_REVIEW";
  return decision;
}

/** Use the same evidence boundary for live processing and synthetic evaluation. */
export function verifyExtractionEvidence(extraction: DeadlineExtraction, body: string): DeadlineExtraction {
  const reasons = extraction.ambiguity_reason ? [extraction.ambiguity_reason] : [];
  if (extraction.action && body.length > 12000) reasons.push("Long email was truncated. Verify the original.");
  if (extraction.source_quote && !body.includes(extraction.source_quote)) reasons.push("Evidence quote could not be verified.");
  if (extraction.timezone) {
    try { new Intl.DateTimeFormat("en", { timeZone: extraction.timezone }); }
    catch { reasons.push("The extracted timezone is invalid. Correct it before approval."); }
  }
  return { ...extraction, ambiguity_reason: reasons.length ? reasons.join(" ").slice(0, 240) : null };
}
