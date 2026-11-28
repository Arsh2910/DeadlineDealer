import { describe, expect, it } from "vitest";
import { deadlineExtractionSchema } from "./deadline-extraction.schema.js";
import { extractionFixtures } from "./fixtures.js";

describe("deadlineExtractionSchema", () => {
  it("accepts every documented fixture", () => {
    for (const fixture of extractionFixtures) {
      expect(
        deadlineExtractionSchema.safeParse(fixture.expected),
        fixture.id,
      ).toMatchObject({ success: true });
    }
  });

  it("rejects confidence values outside zero to one", () => {
    const invalid = {
      ...extractionFixtures[0]?.expected,
      deadline_confidence: 1.1,
    };

    expect(deadlineExtractionSchema.safeParse(invalid).success).toBe(false);
  });

  it("rejects deadline details when no action was extracted", () => {
    const invalid = {
      ...extractionFixtures[6]?.expected,
      title: "A title that should not exist",
    };

    expect(deadlineExtractionSchema.safeParse(invalid).success).toBe(false);
  });

  it("requires an ambiguity reason when a non-cancellation has no date", () => {
    const invalid = {
      ...extractionFixtures[5]?.expected,
      ambiguity_reason: null,
    };

    expect(deadlineExtractionSchema.safeParse(invalid).success).toBe(false);
  });

  it("prevents a cancellation from inventing a new due date", () => {
    const invalid = {
      ...extractionFixtures[4]?.expected,
      due_datetime: "2026-12-19T17:00:00+05:30",
      timezone: "Asia/Kolkata",
    };

    expect(deadlineExtractionSchema.safeParse(invalid).success).toBe(false);
  });
});

