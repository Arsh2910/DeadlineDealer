import { z } from "zod";

export const googleTokenSchema = z
  .object({
    refresh_token: z.string().trim().min(1),
    access_token: z.string().optional(),
    expiry_date: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .strict();

export type GoogleToken = z.infer<typeof googleTokenSchema>;
