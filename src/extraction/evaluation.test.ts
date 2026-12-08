import { expect, it } from "vitest";
import { evaluationCases } from "./evaluation-cases.js";
import { evaluateResult, summarize } from "./evaluation.js";

it("accepts reference outputs without comparing model confidence numbers or title wording", () => {
  const rows = evaluationCases.map(c => evaluateResult(c, c.reference));
  expect(rows.filter(r => !r.passed)).toEqual([]);
  expect(summarize(rows).casePassRate).toBe(1);
});
it("counts false additions, missed deadlines, wrong instants and malformed outputs", () => {
  const clear = evaluationCases.find(c => c.id === "clear-assignment")!;
  const promo = evaluationCases.find(c => c.id === "shopping-promotion")!;
  const falseAdd = evaluateResult(promo, { ...clear.reference, source_quote: promo.reference.source_quote });
  const missed = evaluateResult(clear, evaluationCases.find(c => c.id === "newsletter-date-only")!.reference);
  const wrongDate = evaluateResult(clear, { ...clear.reference, due_datetime: "2026-12-20T17:00:00+05:30" });
  const invalid = evaluateResult(clear, { title: "invalid" });
  const result = summarize([falseAdd, missed, wrongDate, invalid]);
  expect(result.falseAdditions).toBe(1);
  expect(result.missedRelevantDeadlines).toBe(1);
  expect(result.wrongDates).toBe(1);
  expect(result.invalidOutputs).toBe(1);
});
