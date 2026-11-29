import { describe, expect, it } from "vitest";
import {
  decodeBase64Url,
  GmailMessageNormalizationError,
  normalizeGmailMessage,
} from "./normalize-message.js";

describe("decodeBase64Url", () => {
  it("decodes unpadded Gmail-style base64url as UTF-8", () => {
    expect(decodeBase64Url("SGVsbG8gd29ybGQ")).toBe("Hello world");
    expect(decodeBase64Url("8J-Yig")).toBe("😊");
  });

  it("accepts an empty encoded body", () => {
    expect(decodeBase64Url("")).toBe("");
  });

  it("rejects non-string input", () => {
    expect(() => decodeBase64Url(123)).toThrow(
      GmailMessageNormalizationError,
    );
  });

  it("rejects characters outside the base64url alphabet", () => {
    expect(() => decodeBase64Url("abc$")).toThrow(
      "Encoded email body is not valid base64url data",
    );
  });

  it("rejects impossible base64url lengths", () => {
    expect(() => decodeBase64Url("a")).toThrow(
      "Encoded email body is not valid base64url data",
    );
  });
});

describe("normalizeGmailMessage", () => {
  it("normalizes headers, identifiers, date and a single-part body", () => {
    const message = normalizeGmailMessage({
      id: "message-1",
      threadId: "thread-1",
      internalDate: String(Date.UTC(2026, 10, 28, 12, 30)),
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "subject", value: "  DBMS Assignment  " },
          { name: "FROM", value: "Teacher <teacher@example.edu>" },
        ],
        body: {
          data: Buffer.from("Submit by 19 December.").toString("base64url"),
        },
      },
    });

    expect(message).toEqual({
      gmailMessageId: "message-1",
      threadId: "thread-1",
      subject: "DBMS Assignment",
      from: "Teacher <teacher@example.edu>",
      receivedAt: "2026-11-28T12:30:00.000Z",
      bodyText: "Submit by 19 December.",
    });
  });

  it("recursively prefers a plain-text body over HTML", () => {
    const message = normalizeGmailMessage({
      id: "message-2",
      payload: {
        mimeType: "multipart/mixed",
        parts: [
          {
            mimeType: "text/html",
            body: {
              data: Buffer.from("<p>HTML body</p>").toString("base64url"),
            },
          },
          {
            mimeType: "multipart/alternative",
            parts: [
              {
                mimeType: "text/plain",
                body: {
                  data: Buffer.from("Plain body").toString("base64url"),
                },
              },
            ],
          },
        ],
      },
    });

    expect(message.bodyText).toBe("Plain body");
  });

  it("converts an HTML-only body into readable text", () => {
    const message = normalizeGmailMessage({
      id: "message-html",
      payload: {
        mimeType: "text/html",
        body: {
          data: Buffer.from(
            "<html><body><h1>Assignment</h1><p>Submit by <strong>Friday</strong>.</p><script>ignoreMe()</script></body></html>",
          ).toString("base64url"),
        },
      },
    });

    expect(message.bodyText).toContain("ASSIGNMENT");
    expect(message.bodyText).toContain("Submit by Friday.");
    expect(message.bodyText).not.toContain("ignoreMe");
    expect(message.bodyText).not.toContain("<strong>");
  });

  it("does not use a text attachment as the email body", () => {
    const message = normalizeGmailMessage({
      id: "message-3",
      payload: {
        mimeType: "multipart/mixed",
        parts: [
          {
            mimeType: "text/plain",
            filename: "notes.txt",
            body: {
              data: Buffer.from("Attachment contents").toString("base64url"),
            },
          },
        ],
      },
    });

    expect(message.bodyText).toBe("");
  });

  it("falls back to the Date header and defaults missing fields", () => {
    const message = normalizeGmailMessage({
      id: "message-4",
      payload: {
        headers: [
          {
            name: "Date",
            value: "Sat, 28 Nov 2026 18:00:00 +0530",
          },
        ],
      },
    });

    expect(message).toEqual({
      gmailMessageId: "message-4",
      threadId: null,
      subject: "",
      from: "",
      receivedAt: "2026-11-28T12:30:00.000Z",
      bodyText: "",
    });
  });

  it("rejects a malformed Gmail response", () => {
    expect(() =>
      normalizeGmailMessage({
        payload: {},
      }),
    ).toThrow(GmailMessageNormalizationError);
  });
});
