import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { calendar_v3 } from "googleapis";
import { z } from "zod";
import type { DeadlineExtraction } from "../extraction/deadline-extraction.schema.js";
import {
  deriveExtractionDecision,
  type ExtractionDecision,
} from "../extraction/decision.js";

const calendarStateSchema = z.object({
  calendarId: z.string().min(1),
});

type CalendarSyncResult =
  | {
      status: "SKIPPED";
      decision: ExtractionDecision;
    }
  | {
      status: "SYNCED";
      decision: "AUTO_ADD";
      calendarId: string;
      eventId: string;
    };

function getStatePath(): string {
  return resolve(
    process.env.CALENDAR_STATE_PATH ??
      ".deadline-dealer/calendar-state.json",
  );
}

function getHttpStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("response" in error)) {
    return undefined;
  }

  const response = error.response;

  if (typeof response !== "object" || response === null || !("status" in response)) {
    return undefined;
  }

  return typeof response.status === "number" ? response.status : undefined;
}

async function readStoredCalendarId(): Promise<string | null> {
  try {
    const content = await readFile(getStatePath(), "utf8");
    const state = calendarStateSchema.safeParse(JSON.parse(content));

    if (!state.success) {
      throw new Error("Stored Calendar state is invalid");
    }

    return state.data.calendarId;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }

    throw error;
  }
}

async function storeCalendarId(calendarId: string): Promise<void> {
  const statePath = getStatePath();
  const temporaryPath = `${statePath}.${process.pid}.tmp`;

  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(
    temporaryPath,
    JSON.stringify({ calendarId }, null, 2),
    "utf8",
  );
  await rename(temporaryPath, statePath);
}

export async function ensureDeadlineCalendar(
  calendar: calendar_v3.Calendar,
  timezone: string,
): Promise<string> {
  const storedCalendarId = await readStoredCalendarId();

  if (storedCalendarId) {
    try {
      await calendar.calendars.get({ calendarId: storedCalendarId });
      return storedCalendarId;
    } catch (error) {
      if (getHttpStatus(error) !== 404) {
        throw error;
      }
    }
  }

  const createdCalendar = await calendar.calendars.insert({
    requestBody: {
      summary: "DeadlineDealer",
      description: "Deadlines detected from Gmail by DeadlineDealer.",
      timeZone: timezone,
    },
  });

  const calendarId = createdCalendar.data.id;

  if (!calendarId) {
    throw new Error("Google Calendar did not return a calendar ID");
  }

  await storeCalendarId(calendarId);
  return calendarId;
}

export function deriveCalendarEventId(gmailMessageId: string): string {
  const digest = createHash("sha256")
    .update(gmailMessageId)
    .digest("hex");

  return `dd${digest}`;
}

export function buildDeadlineEvent(
  gmailMessageId: string,
  extraction: DeadlineExtraction,
): calendar_v3.Schema$Event {
  if (
    extraction.action !== "new" ||
    extraction.due_datetime === null ||
    extraction.title === null
  ) {
    throw new Error("Only resolved new deadlines can become Calendar events");
  }

  const start = new Date(extraction.due_datetime);
  const durationMinutes = Number(
    process.env.CALENDAR_EVENT_DURATION_MINUTES ?? 15,
  );

  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    throw new Error("CALENDAR_EVENT_DURATION_MINUTES must be positive");
  }

  const end = new Date(start.getTime() + durationMinutes * 60_000);

  return {
    id: deriveCalendarEventId(gmailMessageId),
    summary: `Deadline: ${extraction.title}`,
    description: [
      "Detected by DeadlineDealer from Gmail.",
      extraction.source_quote,
    ]
      .filter(Boolean)
      .join("\n\n"),
    start: {
      dateTime: extraction.due_datetime,
      timeZone: extraction.timezone ?? undefined,
    },
    end: {
      dateTime: end.toISOString(),
      timeZone: extraction.timezone ?? undefined,
    },
    transparency: "transparent",
    visibility: "private",
    reminders: {
      useDefault: false,
      overrides: [
        { method: "popup", minutes: 1440 },
        { method: "popup", minutes: 60 },
      ],
    },
    source: {
      title: "Open source email in Gmail",
      url: `https://mail.google.com/mail/u/0/#all/${gmailMessageId}`,
    },
    extendedProperties: {
      private: {
        deadlineDealer: "true",
        gmailMessageId,
      },
    },
  };
}

export async function upsertDeadlineEvent(
  calendar: calendar_v3.Calendar,
  calendarId: string,
  event: calendar_v3.Schema$Event,
): Promise<string> {
  if (!event.id) {
    throw new Error("Calendar event requires a deterministic ID");
  }

  try {
    const inserted = await calendar.events.insert({
      calendarId,
      requestBody: event,
    });

    return inserted.data.id ?? event.id;
  } catch (error) {
    if (getHttpStatus(error) !== 409) {
      throw error;
    }

    const updated = await calendar.events.update({
      calendarId,
      eventId: event.id,
      requestBody: event,
    });

    return updated.data.id ?? event.id;
  }
}

export async function syncDeadlineToCalendar(input: {
  calendar: calendar_v3.Calendar;
  gmailMessageId: string;
  extraction: DeadlineExtraction;
  timezone: string;
}): Promise<CalendarSyncResult> {
  const decision = deriveExtractionDecision(input.extraction);

  if (decision !== "AUTO_ADD") {
    return {
      status: "SKIPPED",
      decision,
    };
  }

  const calendarId = await ensureDeadlineCalendar(
    input.calendar,
    input.timezone,
  );
  const event = buildDeadlineEvent(input.gmailMessageId, input.extraction);
  const eventId = await upsertDeadlineEvent(input.calendar, calendarId, event);

  return {
    status: "SYNCED",
    decision,
    calendarId,
    eventId,
  };
}
