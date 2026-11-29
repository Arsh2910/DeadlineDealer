import { describe, expect, it } from "vitest";
import { mergeGoogleToken } from "./merge-google-token.js";

describe("mergeGoogleToken", () => {
  it("preserves the refresh token when Google only returns a new access token", () => {
    expect(
      mergeGoogleToken(
        {
          access_token: "new-access-token",
          expiry_date: 1_900_000_000_000,
        },
        {
          refresh_token: "stored-refresh-token",
          access_token: "old-access-token",
          expiry_date: 1_800_000_000_000,
        },
      ),
    ).toEqual({
      refresh_token: "stored-refresh-token",
      access_token: "new-access-token",
      expiry_date: 1_900_000_000_000,
    });
  });

  it("rejects an initial credential response without a refresh token", () => {
    expect(() =>
      mergeGoogleToken({ access_token: "access-token" }, null),
    ).toThrow();
  });
});
