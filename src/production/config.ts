import "dotenv/config";
import { z } from "zod";
import { parseTokenEncryptionKey } from "../auth/token-encryption-key.js";

export function configuration(env: NodeJS.ProcessEnv = process.env) {
  const config = z
    .object({
      DATABASE_URL: z.string().min(1),
      APP_ORIGIN: z.url().default("http://localhost:3001"),
      PORT: z.coerce.number().int().min(1024).max(65535).default(3001),
      HOST: z.string().default("127.0.0.1"),
      GOOGLE_CLIENT_ID: z.string().min(1),
      GOOGLE_CLIENT_SECRET: z.string().min(1),
      GOOGLE_REDIRECT_URI: z
        .url()
        .default("http://localhost:3001/oauth2/callback"),
      TOKEN_ENCRYPTION_KEY: z.string().min(1),
      POLL_INTERVAL_SECONDS: z.coerce
        .number()
        .int()
        .min(30)
        .max(86400)
        .default(60),
      ENABLE_REAL_EMAIL_EXTRACTION: z.enum(["true", "false"]).default("false"),
      USER_TIMEZONE: z.string().default("Asia/Kolkata"),
      BOOTSTRAP_DAYS: z.coerce.number().int().min(1).max(90).default(1),
    })
    .parse(env);
  new Intl.DateTimeFormat("en", { timeZone: config.USER_TIMEZONE });
  if (new URL(config.APP_ORIGIN).origin !== config.APP_ORIGIN)
    throw new Error("APP_ORIGIN must contain only scheme, host and port");
  if (new URL(config.GOOGLE_REDIRECT_URI).origin !== config.APP_ORIGIN)
    throw new Error("Google redirect must use APP_ORIGIN");
  return {
    ...config,
    key: parseTokenEncryptionKey(config.TOKEN_ENCRYPTION_KEY),
  };
}
export type Config = ReturnType<typeof configuration>;
