import { randomBytes } from "node:crypto";
import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EncryptedGoogleTokenStore } from "./encrypted-google-token-store.js";
import { parseTokenEncryptionKey } from "./token-encryption-key.js";

describe("EncryptedGoogleTokenStore", () => {
  let temporaryDirectory: string;
  let tokenPath: string;

  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), "deadline-dealer-token-"));
    tokenPath = join(temporaryDirectory, "google-token.json");
  });

  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true });
  });

  it("returns null when no token has been saved", async () => {
    const store = new EncryptedGoogleTokenStore(tokenPath, randomBytes(32));

    await expect(store.load()).resolves.toBeNull();
  });

  it("round-trips a token without storing its plaintext", async () => {
    const store = new EncryptedGoogleTokenStore(tokenPath, randomBytes(32));
    const token = {
      refresh_token: "secret-refresh-token",
      access_token: "secret-access-token",
      expiry_date: 1_800_000_000_000,
      scope: "gmail.readonly",
      token_type: "Bearer",
    };

    await store.save(token);

    const storedContent = await readFile(tokenPath, "utf8");
    expect(storedContent).not.toContain(token.refresh_token);
    expect(storedContent).not.toContain(token.access_token);
    await expect(store.load()).resolves.toEqual(token);
  });

  it("rejects ciphertext that has been modified", async () => {
    const store = new EncryptedGoogleTokenStore(tokenPath, randomBytes(32));
    await store.save({ refresh_token: "secret-refresh-token" });

    const envelope = JSON.parse(await readFile(tokenPath, "utf8")) as {
      ciphertext: string;
    };
    const ciphertext = Buffer.from(envelope.ciphertext, "base64");
    ciphertext[0] = ciphertext[0]! ^ 1;
    envelope.ciphertext = ciphertext.toString("base64");
    await writeFile(tokenPath, JSON.stringify(envelope), "utf8");

    await expect(store.load()).rejects.toThrow(
      "Stored Google token is invalid or could not be decrypted",
    );
  });

  it("clears an existing token and remains safe to call twice", async () => {
    const store = new EncryptedGoogleTokenStore(tokenPath, randomBytes(32));
    await store.save({ refresh_token: "secret-refresh-token" });

    await store.clear();
    await store.clear();

    await expect(store.load()).resolves.toBeNull();
  });
});

describe("parseTokenEncryptionKey", () => {
  it("accepts a base64-encoded 32-byte key", () => {
    const key = randomBytes(32);

    expect(parseTokenEncryptionKey(key.toString("base64"))).toEqual(key);
  });

  it("rejects missing, malformed, and incorrectly-sized keys", () => {
    expect(() => parseTokenEncryptionKey(undefined)).toThrow(
      "TOKEN_ENCRYPTION_KEY is required",
    );
    expect(() => parseTokenEncryptionKey("not base64")) .toThrow(
      "TOKEN_ENCRYPTION_KEY must be valid base64",
    );
    expect(() => parseTokenEncryptionKey(Buffer.alloc(16).toString("base64")))
      .toThrow("TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes");
  });
});
