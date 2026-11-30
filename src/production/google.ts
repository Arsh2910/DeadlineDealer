import { google, type gmail_v1, type calendar_v3 } from "googleapis";
import type { Pool } from "pg";
import type { Config } from "./config.js";
import { decryptToken, encryptToken } from "./crypto.js";
import { mergeGoogleToken } from "../auth/merge-google-token.js";
import { transaction } from "./db.js";
export type GoogleConnection = {
  gmail: gmail_v1.Gmail;
  calendar: calendar_v3.Calendar;
  flush: () => Promise<void>;
};
export type GoogleFactory = (accountId: string) => Promise<GoogleConnection>;
export function googleFactory(pool: Pool, config: Config): GoogleFactory {
  return async (accountId) => {
    const result = await pool.query(
      "SELECT credentials FROM accounts WHERE id=$1 AND connected",
      [accountId],
    );
    if (!result.rows[0]?.credentials) throw new Error("Account disconnected");
    const auth = new google.auth.OAuth2(
      config.GOOGLE_CLIENT_ID,
      config.GOOGLE_CLIENT_SECRET,
      config.GOOGLE_REDIRECT_URI,
    );
    auth.setCredentials(decryptToken(result.rows[0].credentials, config.key));
    let writes = Promise.resolve();
    auth.on("tokens", (update) => {
      writes = writes.then(() =>
        transaction(pool, async (client) => {
          const current = await client.query(
            "SELECT credentials FROM accounts WHERE id=$1 AND connected FOR UPDATE",
            [accountId],
          );
          if (!current.rows[0]?.credentials) return;
          const merged = mergeGoogleToken(
            update,
            decryptToken(current.rows[0].credentials, config.key),
          );
          await client.query("UPDATE accounts SET credentials=$2 WHERE id=$1", [
            accountId,
            encryptToken(merged, config.key),
          ]);
        }),
      );
      // Attach a handler immediately; flush still propagates a failed write.
      void writes.catch(() => {});
    });
    return {
      gmail: google.gmail({ version: "v1", auth }),
      calendar: google.calendar({ version: "v3", auth }),
      flush: () => writes,
    };
  };
}
