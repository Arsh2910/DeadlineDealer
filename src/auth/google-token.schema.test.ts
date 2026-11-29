import { describe, expect, it } from "vitest";
import { googleTokenSchema } from "./google-token.schema.js";

describe("googleTokenSchema", () => {
  it("accepts valid Google credentials", () => {
    const result = googleTokenSchema.safeParse({
      refresh_token: "refresh-token",
      access_token: "access-token",
      expiry_date: 1_800_000_000_000,
      scope: "https://www.googleapis.com/auth/gmail.readonly",
      token_type: "Bearer",
    });

    expect(result.success).toBe(true);
  });

  it("rejects credentials without a refresh token", () => {
    const result = googleTokenSchema.safeParse({
      access_token: "access-token",
      expiry_date: 1_800_000_000_000,
    });

    expect(result.success).toBe(false);
  });

  it("rejects unknown fields", () => {
    const result = googleTokenSchema.safeParse({
      refresh_token: "refresh-token",
      unexpected: true,
    });

    expect(result.success).toBe(false);
  });
});
