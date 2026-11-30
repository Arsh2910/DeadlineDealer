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
