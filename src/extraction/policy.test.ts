import { expect, it } from "vitest";
import { safeDecision, verifyExtractionEvidence } from "./policy.js";
import { extractionFixtures } from "./fixtures.js";
const fixture = extractionFixtures[0]!;
it("routes fabricated evidence and invalid timezones to review before Calendar writes", () => {
  const fabricated = verifyExtractionEvidence({ ...fixture.expected, source_quote: "Invented evidence" }, fixture.body);
  expect(safeDecision(fabricated, Date.parse(fixture.receivedAt))).toBe("NEEDS_REVIEW");
  const badZone = verifyExtractionEvidence({ ...fixture.expected, timezone: "Unknown/Timezone" }, fixture.body);
  expect(safeDecision(badZone, Date.parse(fixture.receivedAt))).toBe("NEEDS_REVIEW");
});
it("treats a truncated body as uncertain even when its visible evidence matches", () => {
  const guarded = verifyExtractionEvidence(fixture.expected, fixture.body + " ".repeat(12000));
  expect(safeDecision(guarded, Date.parse(fixture.receivedAt))).toBe("NEEDS_REVIEW");
});
