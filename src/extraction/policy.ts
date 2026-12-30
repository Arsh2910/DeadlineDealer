import type { DeadlineExtraction } from "./deadline-extraction.schema.js";
import { deriveExtractionDecision } from "./decision.js";

const MINUTE_MS = 60_000;

function getExplicitOffsetMinutes(datetime: string): number | null {
  if (datetime.endsWith("Z")) return 0;

  const match = datetime.match(/([+-])(\\d{2}):(\\d{2})$/);
  if (!match) return null;

  const sign = match[1] === "+" ? 1 : -1;
  return sign * (Number(match[2]) * 60 + Number(match[3]));
}

function getTimezoneOffsetMinutes(datetime: string, timezone: string): number {
  const instant = Date.parse(datetime);
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);

  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const localAsUtc = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour),
    Number(values.minute),
    Number(values.second),
  );

  // Intl parts have second precision, so compare against the same precision.
  return (localAsUtc - Math.floor(instant / 1000) * 1000) / MINUTE_MS;
}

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
export function verifyExtractionEvidence(
  extraction: DeadlineExtraction,
  body: string,
): DeadlineExtraction {
  const reasons = extraction.ambiguity_reason ? [extraction.ambiguity_reason] : [];

  if (extraction.action && body.length > 12000) {
    reasons.push("Long email was truncated. Verify the original.");
  }

  if (extraction.source_quote && !body.includes(extraction.source_quote)) {
    reasons.push("Evidence quote could not be verified.");
  }

  if (extraction.timezone) {
    try {
      // Validate the IANA timezone even when the extraction has no resolved date.
      new Intl.DateTimeFormat("en", { timeZone: extraction.timezone });

      if (extraction.due_datetime) {
        const explicitOffset = getExplicitOffsetMinutes(extraction.due_datetime);
        const actualOffset = getTimezoneOffsetMinutes(
          extraction.due_datetime,
          extraction.timezone,
        );

        if (explicitOffset === null || explicitOffset !== actualOffset) {
          reasons.push(
            "The datetime offset does not match the extracted timezone at that instant. Verify the deadline.",
          );
        }
      }
    } catch {
      reasons.push("The extracted timezone is invalid. Correct it before approval.");
    }
  }

  return {
    ...extraction,
    ambiguity_reason: reasons.length ? reasons.join(" ").slice(0, 240) : null,
  };
}
