import "dotenv/config";
import crypto from "node:crypto";
import express from "express";
import { google } from "googleapis";
import { normalizeGmailMessage } from "./gmail/normalize-message.js";

const app = express();
const port = 3001;
let expectedState = "";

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

    const result = await gmail.users.messages.list({
      userId: "me",
      maxResults: 5,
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
          const email = normalizeGmailMessage(message.data);

          return {
            id: email.gmailMessageId,
            subject: email.subject,
            receivedAt: email.receivedAt,
            bodyCharacters: email.bodyText.length,
          };
        } catch (error) {
          console.error("Failed to normalize Gmail message", {
            messageId: id,
            error: error instanceof Error ? error.message : "Unknown error",
          });
          return null;
        }
      }),
    );

    console.log(emails.filter(Boolean));
    res.send("Success. Check the terminal for five recent emails.");
  } catch (error) {
    console.error(error);
    res.status(500).send("Google connection failed");
  }
});

app.listen(port, () => {
  console.log(`Open http://localhost:${port}`);
});
