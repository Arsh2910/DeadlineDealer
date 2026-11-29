import {
  googleTokenSchema,
  type GoogleToken,
} from "./google-token.schema.js";

export type GoogleCredentialUpdate = {
  refresh_token?: string | null;
  access_token?: string | null;
  expiry_date?: number | null;
  scope?: string;
  token_type?: string | null;
};

export function mergeGoogleToken(
  update: GoogleCredentialUpdate,
  storedToken: GoogleToken | null,
): GoogleToken {
  return googleTokenSchema.parse({
    refresh_token: update.refresh_token ?? storedToken?.refresh_token,
    access_token: update.access_token ?? storedToken?.access_token,
    expiry_date: update.expiry_date ?? storedToken?.expiry_date,
    scope: update.scope ?? storedToken?.scope,
    token_type: update.token_type ?? storedToken?.token_type,
  });
}
