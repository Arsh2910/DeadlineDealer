export function parseTokenEncryptionKey(value: string | undefined): Buffer {
  const encodedKey = value?.trim();

  if (!encodedKey) {
    throw new Error("TOKEN_ENCRYPTION_KEY is required");
  }

  if (
    encodedKey.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encodedKey)
  ) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be valid base64");
  }

  const key = Buffer.from(encodedKey, "base64");

  if (key.length !== 32) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes",
    );
  }

  return key;
}
