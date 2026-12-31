import { expect, it } from "vitest";
import { safeDecision, verifyExtractionEvidence } from "./policy.js";
import { extractionFixtures } from "./fixtures.js";

const fixture = extractionFixtures[0]!;

it("routes fabricated evidence and invalid timezones to review before Calendar writes", () => {
  const fabricated = verifyExtractionEvidence(
    { ...fixture.expected, source_quote: "Invented evidence" },
    fixture.body,
  );
  expect(safeDecision(fabricated, Date.parse(fixture.receivedAt))).toBe("NEEDS_REVIEW");

  const badZone = verifyExtractionEvidence(
    { ...fixture.expected, timezone: "Unknown/Timezone" },
    fixture.body,
  );
  expect(safeDecision(badZone, Date.parse(fixture.receivedAt))).toBe("NEEDS_REVIEW");
});

it("accepts a datetime whose explicit offset matches its IANA timezone", () => {
  const verified = verifyExtractionEvidence(
    {
      ...fixture.expected,
      due_datetime: "2026-12-19T17:00:00+05:30",
      timezone: "Asia/Kolkata",
    },
    fixture.body,
  );

  expect(verified.ambiguity_reason).toBeNull();
  expect(safeDecision(verified, Date.parse(fixture.receivedAt))).toBe("AUTO_ADD");
});

it("routes a datetime with a mismatched timezone offset to review", () => {
  const mismatched = verifyExtractionEvidence(
    {
      ...fixture.expected,
      due_datetime: "2026-12-19T17:00:00+05:30",
      timezone: "America/New_York",
    },
    fixture.body,
  );

  expect(mismatched.ambiguity_reason).toContain(
    "does not match the extracted timezone",
  );
  expect(safeDecision(mismatched, Date.parse(fixture.receivedAt))).toBe("NEEDS_REVIEW");
});

it("uses the timezone offset at the deadline instant, including daylight saving time", () => {
  const daylightTime = verifyExtractionEvidence(
    {
      ...fixture.expected,
      due_datetime: "2026-07-19T17:00:00-04:00",
      timezone: "America/New_York",
    },
    fixture.body,
  );

  expect(daylightTime.ambiguity_reason).toBeNull();
  expect(safeDecision(daylightTime, Date.parse(fixture.receivedAt))).toBe("AUTO_ADD");
});

it("treats a truncated body as uncertain even when its visible evidence matches", () => {
  const guarded = verifyExtractionEvidence(
    fixture.expected,
    fixture.body + " ".repeat(12000),
  );
  expect(safeDecision(guarded, Date.parse(fixture.receivedAt))).toBe("NEEDS_REVIEW");
});
