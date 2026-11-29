import { describe, expect, it, vi } from "vitest";
import type { calendar_v3 } from "googleapis";
import { extractionFixtures } from "../extraction/fixtures.js";
import {
  buildDeadlineEvent,
  deriveCalendarEventId,
  upsertDeadlineEvent,
} from "./calendar-service.js";

describe("Calendar event construction", () => {
  it("derives a stable Google-compatible event ID", () => {
    const first = deriveCalendarEventId("gmail-message-123");
    const second = deriveCalendarEventId("gmail-message-123");

    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-v]{5,1024}$/);
  });

  it("builds a private transparent event with the required reminders", () => {
    const event = buildDeadlineEvent(
      "gmail-message-123",
      extractionFixtures[0]!.expected,
    );

    expect(event.summary).toBe("Deadline: DBMS Assignment 3 submission");
    expect(event.start?.dateTime).toBe("2026-12-19T17:00:00+05:30");
    expect(event.end?.dateTime).toBe("2026-12-19T11:45:00.000Z");
    expect(event.transparency).toBe("transparent");
    expect(event.visibility).toBe("private");
    expect(event.reminders?.overrides).toEqual([
      { method: "popup", minutes: 1440 },
      { method: "popup", minutes: 60 },
    ]);
  });

  it("refuses unresolved deadlines", () => {
    expect(() =>
      buildDeadlineEvent("gmail-message-123", {
        ...extractionFixtures[0]!.expected,
        due_datetime: null,
        ambiguity_reason: "Time is unclear.",
      }),
    ).toThrow("Only resolved new deadlines can become Calendar events");
  });
});

describe("Calendar event idempotency", () => {
  it("updates the deterministic event when insert reports a conflict", async () => {
    const event = buildDeadlineEvent(
      "gmail-message-123",
      extractionFixtures[0]!.expected,
    );
    const insert = vi.fn().mockRejectedValue({ response: { status: 409 } });
    const update = vi.fn().mockResolvedValue({ data: { id: event.id } });
    const calendar = {
      events: { insert, update },
    } as unknown as calendar_v3.Calendar;

    await expect(
      upsertDeadlineEvent(calendar, "calendar-1", event),
    ).resolves.toBe(event.id);
    expect(update).toHaveBeenCalledWith({
      calendarId: "calendar-1",
      eventId: event.id,
      requestBody: event,
    });
  });
});
