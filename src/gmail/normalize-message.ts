import { z } from "zod";
import { convert } from "html-to-text";

const BASE64_URL_PATTERN = /^(?:[A-Za-z0-9_-]+={0,2})?$/;

type GmailHeader = {
  name?: string | null;
  value?: string | null;
};

type GmailPart = {
  mimeType?: string | null;
  filename?: string | null;
  headers?: GmailHeader[] | null;
  body?: {
    data?: string | null;
  } | null;
  parts?: GmailPart[] | null;
};

const gmailHeaderSchema = z
  .object({
    name: z.string().nullish(),
    value: z.string().nullish(),
  })
  .passthrough();

const gmailPartSchema: z.ZodType<GmailPart> = z.lazy(() =>
  z
    .object({
      mimeType: z.string().nullish(),
      filename: z.string().nullish(),
      headers: z.array(gmailHeaderSchema).nullish(),
      body: z
        .object({
          data: z.string().nullish(),
        })
        .passthrough()
        .nullish(),
      parts: z.array(gmailPartSchema).nullish(),
    })
    .passthrough(),
);

const gmailMessageSchema = z
  .object({
    id: z.string().min(1),
    threadId: z.string().nullish(),
    internalDate: z.string().regex(/^\d+$/).nullish(),
    payload: gmailPartSchema,
  })
  .passthrough();

export type NormalizedEmail = {
  gmailMessageId: string;
  threadId: string | null;
  subject: string;
  from: string;
  receivedAt: string | null;
  bodyText: string;
};

export class GmailMessageNormalizationError extends Error {
  constructor(
    message: string,
    public readonly code: "INVALID_MESSAGE" | "INVALID_BODY",
  ) {
    super(message);
    this.name = "GmailMessageNormalizationError";
  }
}

function hasValidBase64UrlLength(value: string): boolean {
  const unpaddedValue = value.replace(/=+$/, "");
  const paddingLength = value.length - unpaddedValue.length;

  if (unpaddedValue.length % 4 === 1) {
    return false;
  }

  return paddingLength === 0 || value.length % 4 === 0;
}

export function decodeBase64Url(data: unknown): string {
  if (typeof data !== "string") {
    throw new GmailMessageNormalizationError(
      "Encoded email body must be a string",
      "INVALID_BODY",
    );
  }

  if (!BASE64_URL_PATTERN.test(data) || !hasValidBase64UrlLength(data)) {
    throw new GmailMessageNormalizationError(
      "Encoded email body is not valid base64url data",
      "INVALID_BODY",
    );
  }

  return Buffer.from(data, "base64url").toString("utf8");
}

function findHeader(headers: GmailHeader[] | null | undefined, name: string) {
  const header = headers?.find(
    (candidate) => candidate.name?.toLowerCase() === name.toLowerCase(),
  );

  return header?.value?.trim() ?? "";
}

function findBodyByMimeType(part: GmailPart, mimeType: string): string | null {
  const isRequestedType = part.mimeType?.toLowerCase() === mimeType;
  const isAttachment = Boolean(part.filename?.trim());

  if (isRequestedType && !isAttachment && part.body?.data != null) {
    return decodeBase64Url(part.body.data);
  }

  for (const childPart of part.parts ?? []) {
    const body = findBodyByMimeType(childPart, mimeType);

    if (body != null) {
      return body;
    }
  }

  return null;
}

function convertHtmlBodyToText(html: string): string {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { ignoreHref: true } },
      { selector: "img", format: "skip" },
    ],
  })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeReceivedAt(
  internalDate: string | null | undefined,
  dateHeader: string,
): string | null {
  if (internalDate) {
    const date = new Date(Number(internalDate));

    if (!Number.isNaN(date.getTime())) {
      return date.toISOString();
    }
  }

  if (dateHeader) {
    const date = new Date(dateHeader);

    if (!Number.isNaN(date.getTime())) {
      return date.toISOString();
    }
  }

  return null;
}

export function normalizeGmailMessage(message: unknown): NormalizedEmail {
  const parsedMessage = gmailMessageSchema.safeParse(message);

  if (!parsedMessage.success) {
    throw new GmailMessageNormalizationError(
      "Gmail message did not match the expected structure",
      "INVALID_MESSAGE",
    );
  }

  const { id, threadId, internalDate, payload } = parsedMessage.data;
  const dateHeader = findHeader(payload.headers, "date");
  const plainTextBody = findBodyByMimeType(payload, "text/plain");
  const htmlBody =
    plainTextBody === null ? findBodyByMimeType(payload, "text/html") : null;

  return {
    gmailMessageId: id,
    threadId: threadId ?? null,
    subject: findHeader(payload.headers, "subject"),
    from: findHeader(payload.headers, "from"),
    receivedAt: normalizeReceivedAt(internalDate, dateHeader),
    bodyText:
      plainTextBody ?? (htmlBody === null ? "" : convertHtmlBodyToText(htmlBody)),
  };
}
