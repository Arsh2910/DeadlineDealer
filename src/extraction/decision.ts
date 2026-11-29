import type { DeadlineExtraction } from "./deadline-extraction.schema.js";

export type ExtractionDecision = "AUTO_ADD" | "NEEDS_REVIEW" | "REJECT";

const HIGH_DEADLINE_CONFIDENCE = 0.85;
const HIGH_RELEVANCE_CONFIDENCE = 0.8;
const LOW_CONFIDENCE = 0.2;

export function deriveExtractionDecision(
  extraction: DeadlineExtraction,
): ExtractionDecision {
  if (
    extraction.relevance_confidence <= LOW_CONFIDENCE ||
    (extraction.deadline_confidence <= LOW_CONFIDENCE &&
      extraction.relevance_confidence < HIGH_RELEVANCE_CONFIDENCE)
  ) {
    return "REJECT";
  }

  if (extraction.action === null) {
    return "REJECT";
  }

  if (extraction.action !== "new" || extraction.due_datetime === null) {
    return "NEEDS_REVIEW";
  }

  if (
    extraction.deadline_confidence >= HIGH_DEADLINE_CONFIDENCE &&
    extraction.relevance_confidence >= HIGH_RELEVANCE_CONFIDENCE
  ) {
    return "AUTO_ADD";
  }

  return "NEEDS_REVIEW";
}

