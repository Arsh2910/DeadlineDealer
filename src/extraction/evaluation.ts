import { deadlineExtractionSchema } from "./deadline-extraction.schema.js";
import { safeDecision, verifyExtractionEvidence } from "./policy.js";
import type { EvaluationCase } from "./evaluation-cases.js";

export function evaluateResult(test: EvaluationCase, output: unknown) {
  const parsed = deadlineExtractionSchema.safeParse(output);
  if (!parsed.success) return { id: test.id, passed: false, invalid: true, falseAddition: false, missed: false, wrongDate: false, issues: ["Invalid structured output"] };
  const value = verifyExtractionEvidence(parsed.data, test.input.email.body);
  const decision = safeDecision(value, Date.parse(test.now));
  const falseAddition = !test.relevant && decision === "AUTO_ADD";
  const missed = test.relevant && decision === "REJECT" && !test.decisions.includes("REJECT");
  const wrongDate = Boolean(test.due && value.due_datetime && Date.parse(test.due) !== Date.parse(value.due_datetime));
  const issues: string[] = [];
  if (!test.decisions.includes(decision)) issues.push(`Decision: expected ${test.decisions.join(" or ")}, got ${decision}`);
  if (value.action !== test.action) issues.push("Incorrect action");
  if (test.due && !value.due_datetime) issues.push("Missing due instant");
  if (wrongDate) issues.push("Incorrect due instant");
  if (value.source_quote && !test.input.email.body.includes(value.source_quote)) issues.push("Evidence quote not present in email");
  return { id: test.id, passed: issues.length === 0, invalid: false, falseAddition, missed, wrongDate, issues };
}
export type EvaluationRow = ReturnType<typeof evaluateResult>;
export function summarize(rows: EvaluationRow[]) {
  return { total: rows.length, casePassRate: rows.length ? rows.filter(r => r.passed).length / rows.length : 0,
    falseAdditions: rows.filter(r => r.falseAddition).length, missedRelevantDeadlines: rows.filter(r => r.missed).length,
    wrongDates: rows.filter(r => r.wrongDate).length, invalidOutputs: rows.filter(r => r.invalid).length };
}
