import { expect, it } from "vitest";
import { z } from "zod";
import { startupError } from "./startup-error.js";

it("names missing settings without exposing inputs", () => {
  const result = z.object({ DATABASE_URL: z.string() }).safeParse({});
  if (result.success) throw new Error("Expected invalid configuration");
  expect(startupError(result.error)).toMatchObject({
    code: "INVALID_CONFIGURATION",
    fields: ["DATABASE_URL"],
  });
});
it("explains a refused database connection", () => {
  expect(
    startupError(
      Object.assign(new Error("secret database URL"), { code: "ECONNREFUSED" }),
    ),
  ).toMatchObject({ code: "DATABASE_UNAVAILABLE" });
});
it("does not log unknown error messages that may contain credentials", () => {
  expect(
    JSON.stringify(startupError(new Error("private-client-secret"))),
  ).not.toContain("private-client-secret");
});
