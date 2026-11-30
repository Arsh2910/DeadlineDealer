import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { z } from "zod";
import {
  googleTokenSchema,
  type GoogleToken,
} from "../auth/google-token.schema.js";

export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const secret = () => randomBytes(32).toString("hex");
const envelope = z
  .object({
    v: z.literal(1),
    iv: z.string(),
    tag: z.string(),
    data: z.string(),
  })
  .strict();
export function encryptToken(token: GoogleToken, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(googleTokenSchema.parse(token)), "utf8"),
    cipher.final(),
  ]);
  return JSON.stringify({
    v: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  });
}
export function decryptToken(value: string, key: Buffer): GoogleToken {
  const e = envelope.parse(JSON.parse(value));
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(e.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(e.tag, "base64"));
  return googleTokenSchema.parse(
    JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(e.data, "base64")),
        decipher.final(),
      ]).toString("utf8"),
    ),
  );
}
