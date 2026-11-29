import { describe, expect, it } from "vitest";
import { deriveExtractionDecision } from "./decision.js";
import { extractionFixtures } from "./fixtures.js";

describe("deriveExtractionDecision", () => {
  it("automatically adds a clear, relevant assignment", () => {
    expect(deriveExtractionDecision(extractionFixtures[0]!.expected)).toBe(
      "AUTO_ADD",
    );
  });

  it("rejects a clear but irrelevant shopping promotion", () => {
    expect(deriveExtractionDecision(extractionFixtures[2]!.expected)).toBe(
      "REJECT",
    );
  });

  it("sends an ambiguous but relevant deadline to review", () => {
    expect(deriveExtractionDecision(extractionFixtures[5]!.expected)).toBe(
      "NEEDS_REVIEW",
    );
  });

  it("rejects an email that has no deadline and low relevance", () => {
    expect(deriveExtractionDecision(extractionFixtures[6]!.expected)).toBe(
      "REJECT",
    );
  });

  it("does not automatically create a new event for an extension", () => {
    expect(deriveExtractionDecision(extractionFixtures[3]!.expected)).toBe(
      "NEEDS_REVIEW",
    );
  });

  it("does not automatically create a new event for a cancellation", () => {
    expect(deriveExtractionDecision(extractionFixtures[4]!.expected)).toBe(
      "NEEDS_REVIEW",
    );
  });

  it("requires review when a relevant deadline has no resolved instant", () => {
    expect(
      deriveExtractionDecision({
        ...extractionFixtures[0]!.expected,
        due_datetime: null,
        ambiguity_reason: "The exact time is unclear.",
      }),
    ).toBe("NEEDS_REVIEW");
  });
});

