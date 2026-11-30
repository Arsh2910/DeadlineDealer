import { z } from "zod";

/** Describe configuration failures without logging provider payloads or secrets. */
export function startupError(error: unknown) {
  if (error instanceof z.ZodError) {
    return {
      event: "startup_failed",
      code: "INVALID_CONFIGURATION",
      fields: [...new Set(error.issues.map((issue) => issue.path.join(".")))],
      message: "Add or correct these settings in .env. See .env.example.",
    };
  }
  const code = (error as { code?: string })?.code;
  if (
    code === "ECONNREFUSED" ||
    (error instanceof AggregateError &&
      error.errors.some(
        (item: { code?: string }) => item.code === "ECONNREFUSED",
      ))
  ) {
    return {
      event: "startup_failed",
      code: "DATABASE_UNAVAILABLE",
      message:
        "Start PostgreSQL: docker compose up -d --wait postgres. Then run npm run db:migrate.",
    };
  }
  if (code === "28P01" || code === "3D000") {
    return {
      event: "startup_failed",
      code: "DATABASE_CONFIGURATION",
      message:
        "Check the database name, username and password in DATABASE_URL.",
    };
  }
  if (code === "42P01") {
    return {
      event: "startup_failed",
      code: "MIGRATIONS_REQUIRED",
      message: "Apply the schema with npm run db:migrate.",
    };
  }
  if (
    error instanceof Error &&
    /^(TOKEN_ENCRYPTION_KEY|APP_ORIGIN|Google redirect)/.test(error.message)
  ) {
    return {
      event: "startup_failed",
      code: "INVALID_CONFIGURATION",
      message: error.message,
    };
  }
  return {
    event: "startup_failed",
    code: "STARTUP_ERROR",
    message:
      "Check configuration, PostgreSQL and migrations. No credentials have been logged.",
  };
}
