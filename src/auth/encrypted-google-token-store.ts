import type { GoogleTokenStore } from "./google-auth-store.js";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import {
  googleTokenSchema,
  type GoogleToken,
} from "./google-token.schema.js";

const encryptedEnvelopeSchema = z
  .object({
    version: z.literal(1),
    algorithm: z.literal("aes-256-gcm"),
    iv: z.string().min(1),
    authTag: z.string().min(1),
    ciphertext: z.string().min(1),
  })
  .strict();

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === code
  );
}

export class EncryptedGoogleTokenStore implements GoogleTokenStore {
  constructor(
    private readonly filePath: string,
    private readonly encryptionKey: Buffer,
  ) {
    if (encryptionKey.length !== 32) {
      throw new Error("Token encryption key must contain exactly 32 bytes");
    }
  }

  async load(): Promise<GoogleToken | null> {
    let storedContent: string;

    try {
      storedContent = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) {
        return null;
      }

      throw error;
    }

    try {
      const envelope = encryptedEnvelopeSchema.parse(JSON.parse(storedContent));
      const iv = Buffer.from(envelope.iv, "base64");
      const authTag = Buffer.from(envelope.authTag, "base64");
      const ciphertext = Buffer.from(envelope.ciphertext, "base64");

      if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
        throw new Error("Encrypted token envelope has invalid binary fields");
      }

      const decipher = createDecipheriv(
        envelope.algorithm,
        this.encryptionKey,
        iv,
      );
      decipher.setAuthTag(authTag);

      const plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString("utf8");

      return googleTokenSchema.parse(JSON.parse(plaintext));
    } catch (error) {
      throw new Error(
        "Stored Google token is invalid or could not be decrypted",
        { cause: error },
      );
    }
  }

  async save(token: GoogleToken): Promise<void> {
    const validatedToken = googleTokenSchema.parse(token);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.encryptionKey, iv);
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(validatedToken), "utf8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    const envelope = {
      version: 1,
      algorithm: "aes-256-gcm",
      iv: iv.toString("base64"),
      authTag: authTag.toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    } as const;
    const temporaryPath = `${this.filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;

    await mkdir(dirname(this.filePath), { recursive: true });

    try {
      await writeFile(
        temporaryPath,
        JSON.stringify(envelope, null, 2),
        { encoding: "utf8", mode: 0o600 },
      );
      await rename(temporaryPath, this.filePath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }

  async clear(): Promise<void> {
    await rm(this.filePath, { force: true });
  }
}
