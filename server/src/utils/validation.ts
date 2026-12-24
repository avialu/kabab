import { z } from "zod";

/**
 * Sanitize string input to prevent XSS attacks
 * Removes all HTML tags and dangerous content
 */
export function sanitizeString(str: string): string {
  // Plain-text only: drop anything that looks like an HTML tag or comment,
  // then any stray angle brackets. (No DOM needed, so this also runs on
  // Cloudflare Workers.)
  return str
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/[<>]/g, "")
    .trim();
}

/** Private to the player's browser (the clientId is visible to everyone) */
const secretSchema = z.string().min(16).max(64).optional();

export const joinSchema = z.object({
  name: z.string().min(1).max(50).transform(sanitizeString),
  clientId: z.string(),
  secret: secretSchema,
});

export const adminSetDeckModeSchema = z.object({
  mode: z.enum(["HOST_ONLY", "PLAYERS_ONLY", "MIXED"]),
});

export const adminSetWinTargetSchema = z.object({
  target: z.union([
    z.number().int().min(1).max(100), // Allow any integer from 1 to 100
    z.null(), // Allow null for unlimited play
  ]),
});

export const uploadImageSchema = z.object({
  imageData: z.string(), // base64 image data
  uploadId: z.string().max(64).optional(), // client id for this upload (retries reuse it)
  hash: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(), // visual fingerprint, used to reject duplicates
});

export const deleteImageSchema = z.object({
  imageId: z.string(),
});

export const storytellerSubmitSchema = z.object({
  cardId: z.string(),
  clue: z.string().min(1).max(200).transform(sanitizeString),
});

export const playerSubmitCardSchema = z.object({
  cardId: z.string(),
});

export const playerVoteSchema = z.object({
  cardId: z.string(),
});

export const changeNameSchema = z.object({
  newName: z.string().min(1).max(50).transform(sanitizeString),
});

export const kickPlayerSchema = z.object({
  targetPlayerId: z.string(),
});

export const promotePlayerSchema = z.object({
  targetPlayerId: z.string(),
});

export const reconnectSchema = z.object({
  clientId: z.string(),
  secret: secretSchema,
});

export const joinSpectatorSchema = z.object({
  clientId: z.string(),
  secret: secretSchema,
});

export const adminSetAllowPlayerUploadsSchema = z.object({
  allow: z.boolean(),
});

export const uploadTokenImageSchema = z.object({
  imageData: z.string().nullable(), // base64 image data or null to remove
});

export const setBoardBackgroundSchema = z.object({
  imageData: z.string().nullable(), // base64 image data or null to use default
});

export const setBoardPatternSchema = z.object({
  pattern: z.enum(["snake", "spiral"]), // snake (zigzag) or spiral (snail) pattern
});

export const adminSetLanguageSchema = z.object({
  language: z.enum(["en", "he"]), // English or Hebrew
});

export const adminSetSoundEnabledSchema = z.object({
  enabled: z.boolean(),
});
