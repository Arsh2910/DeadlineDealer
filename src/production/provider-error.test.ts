import { expect, it } from "vitest";
import { callProvider } from "./provider-error.js";

it("uses the source of an authorization error to select recovery", async () => {
  const unauthorized = () => Promise.reject({ response: { status: 401 } });
  await expect(callProvider("google", unauthorized)).rejects.toMatchObject({
    code: "GOOGLE_RECONNECT_REQUIRED",
  });
  await expect(callProvider("model", unauthorized)).rejects.toMatchObject({
    code: "MODEL_ACCESS_DENIED",
  });
});

it("handles a Google quota 403 and an HTTP-date retry hint", async () => {
  const next = new Date(Date.now() + 120000).toUTCString();
  await expect(callProvider("google", () => Promise.reject({
    response: {
      status: 403,
      headers: { "retry-after": next },
      data: { error: { errors: [{ reason: "userRateLimitExceeded" }] } },
    },
  }))).rejects.toMatchObject({
    code: "PROVIDER_RATE_LIMIT",
    retryAt: Date.parse(next),
  });
});
