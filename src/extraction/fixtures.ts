import type { DeadlineExtraction } from "./deadline-extraction.schema.js";

export type ExtractionFixture = {
  id: string;
  subject: string;
  body: string;
  receivedAt: string;
  userTimezone: string;
  expected: DeadlineExtraction;
};

export const extractionFixtures: ExtractionFixture[] = [
  {
    id: "clear-assignment",
    subject: "DBMS Assignment 3",
    body: "Submit DBMS Assignment 3 through the student portal by 19 December 2026 at 5:00 PM IST.",
    receivedAt: "2026-12-10T10:00:00+05:30",
    userTimezone: "Asia/Kolkata",
    expected: {
      deadline_confidence: 0.99,
      relevance_confidence: 0.99,
      title: "DBMS Assignment 3 submission",
      type: "assignment",
      due_datetime: "2026-12-19T17:00:00+05:30",
      timezone: "Asia/Kolkata",
      action: "new",
      source_quote: "Submit DBMS Assignment 3 through the student portal by 19 December 2026 at 5:00 PM IST.",
      ambiguity_reason: null,
    },
  },
  {
    id: "internship-registration",
    subject: "Backend internship applications",
    body: "Applications for the Acme backend internship close on 10 January 2027 at 11:59 PM IST.",
    receivedAt: "2026-12-15T09:00:00+05:30",
    userTimezone: "Asia/Kolkata",
    expected: {
      deadline_confidence: 0.99,
      relevance_confidence: 0.9,
      title: "Acme backend internship application",
      type: "internship",
      due_datetime: "2027-01-10T23:59:00+05:30",
      timezone: "Asia/Kolkata",
      action: "new",
      source_quote: "Applications for the Acme backend internship close on 10 January 2027 at 11:59 PM IST.",
      ambiguity_reason: null,
    },
  },
  {
    id: "shopping-promotion",
    subject: "70% off headphones",
    body: "Buy immediately. Our 70% discount ends on 19 December.",
    receivedAt: "2026-12-10T12:00:00+05:30",
    userTimezone: "Asia/Kolkata",
    expected: {
      deadline_confidence: 0.98,
      relevance_confidence: 0.01,
      title: "Headphones discount expiry",
      type: "promotion",
      due_datetime: null,
      timezone: "Asia/Kolkata",
      action: "new",
      source_quote: "Our 70% discount ends on 19 December.",
      ambiguity_reason: "The email gives no exact expiry time.",
    },
  },
  {
    id: "deadline-extension",
    subject: "DBMS Assignment 3 deadline extended",
    body: "The DBMS Assignment 3 deadline has been extended from 19 December to 22 December 2026 at 5:00 PM IST.",
    receivedAt: "2026-12-17T13:00:00+05:30",
    userTimezone: "Asia/Kolkata",
    expected: {
      deadline_confidence: 0.99,
      relevance_confidence: 0.99,
      title: "DBMS Assignment 3 submission",
      type: "assignment",
      due_datetime: "2026-12-22T17:00:00+05:30",
      timezone: "Asia/Kolkata",
      action: "extension",
      source_quote: "The DBMS Assignment 3 deadline has been extended from 19 December to 22 December 2026 at 5:00 PM IST.",
      ambiguity_reason: null,
    },
  },
  {
    id: "deadline-cancellation",
    subject: "DBMS Assignment 3 cancelled",
    body: "DBMS Assignment 3 has been cancelled. No submission is required.",
    receivedAt: "2026-12-18T08:00:00+05:30",
    userTimezone: "Asia/Kolkata",
    expected: {
      deadline_confidence: 0.99,
      relevance_confidence: 0.99,
      title: "DBMS Assignment 3 submission",
      type: "assignment",
      due_datetime: null,
      timezone: null,
      action: "cancellation",
      source_quote: "DBMS Assignment 3 has been cancelled. No submission is required.",
      ambiguity_reason: null,
    },
  },
  {
    id: "ambiguous-midnight",
    subject: "Hackathon registration",
    body: "Registration closes at midnight on 20 December.",
    receivedAt: "2026-12-18T10:00:00+05:30",
    userTimezone: "Asia/Kolkata",
    expected: {
      deadline_confidence: 0.72,
      relevance_confidence: 0.85,
      title: "Hackathon registration",
      type: "hackathon",
      due_datetime: null,
      timezone: "Asia/Kolkata",
      action: "new",
      source_quote: "Registration closes at midnight on 20 December.",
      ambiguity_reason:
        "Midnight could mean the start or end of 20 December, so the exact instant needs review.",
    },
  },
  {
    id: "newsletter-date-only",
    subject: "December department newsletter",
    body: "Our annual department fest was held on 19 December. Read the highlights inside.",
    receivedAt: "2026-12-21T10:00:00+05:30",
    userTimezone: "Asia/Kolkata",
    expected: {
      deadline_confidence: 0.05,
      relevance_confidence: 0.1,
      title: null,
      type: null,
      due_datetime: null,
      timezone: null,
      action: null,
      source_quote: null,
      ambiguity_reason: null,
    },
  },
];

