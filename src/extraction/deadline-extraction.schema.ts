import { z } from "zod";

const actionSchema = z.enum(["new", "extension", "cancellation"]);

const deadlineTypeSchema = z.enum([
  "assignment",
  "exam",
  "internship",
  "hackathon",
  "scholarship",
  "registration",
  "university_event",
  "promotion",
  "other",
]);

export const deadlineExtractionSchema = z
  .object({
    deadline_confidence: z.number().min(0).max(1),
    relevance_confidence: z.number().min(0).max(1),
    title: z.string().trim().min(1).max(160).nullable(),
    type: deadlineTypeSchema.nullable(),
    due_datetime: z.iso.datetime({ offset: true }).nullable(),
    timezone: z.string().trim().min(1).max(64).nullable(),
    action: actionSchema.nullable(),
    source_quote: z.string().trim().min(1).max(280).nullable(),
    ambiguity_reason: z.string().trim().min(1).max(240).nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.action === null) {
      const deadlineOnlyFields = [
        value.title,
        value.type,
        value.due_datetime,
        value.timezone,
        value.source_quote,
        value.ambiguity_reason,
      ];

      if (deadlineOnlyFields.some((field) => field !== null)) {
        context.addIssue({
          code: "custom",
          message: "Results without an action must not contain deadline details",
        });
      }

      return;
    }

    if (!value.title || !value.type || !value.source_quote) {
      context.addIssue({
        code: "custom",
        message:
          "Deadline results require title, type, action, and source_quote",
      });
    }

    if (value.action === "cancellation" && value.due_datetime !== null) {
      context.addIssue({
        code: "custom",
        path: ["due_datetime"],
        message: "Cancellation results must use a null due_datetime",
      });
    }

    if (
      value.action !== "cancellation" &&
      value.due_datetime === null &&
      value.ambiguity_reason === null
    ) {
      context.addIssue({
        code: "custom",
        path: ["due_datetime"],
        message:
          "A missing due_datetime requires an ambiguity_reason for review",
      });
    }

    if (value.due_datetime !== null && value.timezone === null) {
      context.addIssue({
        code: "custom",
        path: ["timezone"],
        message: "A resolved due_datetime requires its source timezone",
      });
    }
  });

export type DeadlineExtraction = z.infer<typeof deadlineExtractionSchema>;

