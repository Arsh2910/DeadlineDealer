import type { DeadlineExtraction } from "../extraction/deadline-extraction.schema.js";
export function decisionExplanation(value: DeadlineExtraction | null, now = Date.now()): string {
  if (!value) return "Waiting for extraction. No deadline decision has been made.";
  if (value.relevance_confidence <= 0.2) return "Low relevance to your selected interests. You can inspect or retry this rejected item.";
  if (!value.action) return "No actionable deadline was identified.";
  if (value.ambiguity_reason) return value.ambiguity_reason;
  if (value.action !== "new") return "An existing deadline must be confirmed before this change can be applied.";
  if (!value.due_datetime) return "The exact due time needs your confirmation.";
  if (Date.parse(value.due_datetime) <= now) return "The extracted deadline has already passed. Verify the original email.";
  if (Date.parse(value.due_datetime) > now + 366 * 86400000) return "The date is more than a year away. Verify the year.";
  if (value.deadline_confidence >= 0.85 && value.relevance_confidence >= 0.8) return "Strong deadline and relevance signals with a resolved due time.";
  return "Deadline or relevance signals are uncertain. Review the evidence before adding.";
}
export function recoveryHint(code: string | null): string {
  switch (code) {
    case "GOOGLE_RECONNECT_REQUIRED": return "Reconnect Google, then retry this item.";
    case "GOOGLE_PERMISSION_DENIED": return "Check Gmail and Calendar permissions when reconnecting Google.";
    case "MODEL_ACCESS_DENIED": return "Check the model API key or Ollama proxy permissions, then retry this item.";
    case "GOOGLE_TIMEOUT": return "Google did not respond in time. Processing will retry automatically while attempts remain.";
    case "PROVIDER_RATE_LIMIT": return "The provider is rate limiting requests. Wait for the next retry or switch provider in configuration.";
    case "MODEL_TIMEOUT": return "Check that your configured model is running. Processing will retry automatically while attempts remain.";
    case "STALE_TARGET": return "The target changed. Refresh and review the current deadline before approving again.";
    case "DEADLINE_PASSED": return "Edit the due time after checking the email, or reject the item.";
    case "INVALID_MODEL_OUTPUT": case "INVALID_MODEL_JSON": return "The model returned unusable structured data. Inspect the source and retry.";
    case "NETWORK_ERROR": return "Check your connection and configured provider; then retry.";
    case "DISCONNECTED": return "Reconnect Google to resume processing.";
    default: return code ? "Check the failed stage and service configuration, then retry. Your saved extraction is reused for Calendar retries." : "";
  }
}
