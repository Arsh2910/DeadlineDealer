import "dotenv/config";
import crypto from "node:crypto";
import express from "express";
import { google } from "googleapis";
import { syncDeadlineToCalendar } from "./calendar/calendar-service.js";
import { deriveExtractionDecision } from "./extraction/decision.js";
import { extractDeadline } from "./extraction/extraction-service.js";
import {
  normalizeGmailMessage,
  type NormalizedEmail,
} from "./gmail/normalize-message.js";

const app = express();
const port = 3001;
const realEmailExtractionEnabled =
  process.env.ENABLE_REAL_EMAIL_EXTRACTION === "true";
const gmailMaxResults = Number(process.env.GMAIL_MAX_RESULTS ?? 1);
let expectedState = "";

if (!Number.isInteger(gmailMaxResults) || gmailMaxResults < 1 || gmailMaxResults > 10) {
  throw new Error("GMAIL_MAX_RESULTS must be an integer from 1 to 10");
}

function isNormalizedEmail(
  email: NormalizedEmail | null,
): email is NormalizedEmail {
  return email !== null;
}

const oauth2Client = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  process.env.GOOGLE_REDIRECT_URI,
);

const scopes = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.app.created",
];

app.get("/", (_req, res) => {
  res.send('<a href="/auth/google">Connect Google account</a>');
});

app.get("/auth/google", (_req, res) => {
  expectedState = crypto.randomBytes(32).toString("hex");

  const url = oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    scope: scopes,
    state: expectedState,
  });

  res.redirect(url);
});

app.get("/oauth2/callback", async (req, res) => {
  try {
    const code = String(req.query.code ?? "");
    const state = String(req.query.state ?? "");

    if (!code || state !== expectedState) {
      res.status(400).send("Invalid OAuth callback");
      return;
    }

    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);

    const gmail = google.gmail({
      version: "v1",
      auth: oauth2Client,
    });
    const calendar = google.calendar({
      version: "v3",
      auth: oauth2Client,
    });

    const result = await gmail.users.messages.list({
      userId: "me",
      maxResults: gmailMaxResults,
      labelIds: ["INBOX"],
      q: "newer_than:7d",
    });

    const messages = result.data.messages ?? [];

    const emails = await Promise.all(
      messages.map(async ({ id }) => {
        if (!id) return null;

        const message = await gmail.users.messages.get({
          userId: "me",
          id,
          format: "full",
        });

        try {
          return normalizeGmailMessage(message.data);
        } catch (error) {
          console.error("Failed to normalize Gmail message", {
            messageId: id,
            error: error instanceof Error ? error.message : "Unknown error",
          });
          return null;
        }
      }),
    );

    const normalizedEmails = emails.filter(isNormalizedEmail);

    console.log(
      normalizedEmails.map((email) => ({
        id: email.gmailMessageId,
        subject: email.subject,
        receivedAt: email.receivedAt,
        bodyCharacters: email.bodyText.length,
      })),
    );

    if (!realEmailExtractionEnabled) {
      res.send(
        "Success. Email bodies were normalized locally. Real-email AI extraction is disabled.",
      );
      return;
    }

    res.send(
      `Google connected. Processing ${normalizedEmails.length} email(s) in the background; check the terminal for progress.`,
    );

    console.log(`Starting AI extraction for ${normalizedEmails.length} email(s)...`);
    const extractionResults = [];

    for (const [index, email] of normalizedEmails.entries()) {
      const progress = `[${index + 1}/${normalizedEmails.length}]`;

      if (!email.bodyText.trim()) {
        console.log(`${progress} Skipped empty message ${email.gmailMessageId}`);
        extractionResults.push({
          id: email.gmailMessageId,
          subject: email.subject,
          status: "SKIPPED_EMPTY_BODY",
        });
        continue;
      }

      try {
        console.log(`${progress} Extracting message ${email.gmailMessageId}...`);
        const extraction = await extractDeadline({
          preferences: {
            relevantCategories: [
              "assignment",
              "exam",
              "internship",
              "hackathon",
              "scholarship",
              "registration",
              "university_event",
            ],
            blockedCategories: ["shopping"],
          },
          email: {
            subject: email.subject,
            body: email.bodyText,
            receivedAt: email.receivedAt,
            userTimezone: process.env.USER_TIMEZONE ?? "Asia/Kolkata",
          },
        });
        const decision = deriveExtractionDecision(extraction);
        const calendarSync = await syncDeadlineToCalendar({
          calendar,
          gmailMessageId: email.gmailMessageId,
          extraction,
          timezone: process.env.USER_TIMEZONE ?? "Asia/Kolkata",
        });

        console.log(
          `${progress} Decision: ${decision}; Calendar: ${calendarSync.status}`,
        );

        extractionResults.push({
          id: email.gmailMessageId,
          subject: email.subject,
          decision,
          title: extraction.title,
          type: extraction.type,
          dueDatetime: extraction.due_datetime,
          deadlineConfidence: extraction.deadline_confidence,
          relevanceConfidence: extraction.relevance_confidence,
          calendar: calendarSync,
        });
      } catch (error) {
        console.error(`${progress} Processing failed`, {
          messageId: email.gmailMessageId,
          error: error instanceof Error ? error.message : "Unknown error",
        });
        extractionResults.push({
          id: email.gmailMessageId,
          subject: email.subject,
          status: "PROCESSING_FAILED",
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }

    console.log("AI extraction results:");
    console.log(extractionResults);
  } catch (error) {
    console.error(error);

    if (!res.headersSent) {
      res.status(500).send("Google connection failed");
    }
  }
});

app.listen(port, () => {
  console.log(`Open http://localhost:${port}`);
});
