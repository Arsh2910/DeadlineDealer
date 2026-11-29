import type { GoogleToken } from "./google-token.schema.js";

export interface GoogleTokenStore {
  load(): Promise<GoogleToken | null>;
  save(token: GoogleToken): Promise<void>;
  clear(): Promise<void>;
}
