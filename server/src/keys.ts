import { createHash, randomBytes, randomInt } from "node:crypto";

/*
 * Two values per session:
 *  - code: PUBLIC, goes in the friend's Telegram link. 8 characters from an alphabet with
 *    no look-alikes (no 0/O, 1/I/L), cryptographically random.
 *  - wearerKey: SECRET, held only by the wearer's app. 32 random bytes, base64url.
 *    Shown exactly once (at creation); the server stores only its SHA-256 hash.
 */

export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 8;

export function generateCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** Codes are case-insensitive in links; this is the canonical form. */
export function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

export function generateWearerKey(): string {
  return randomBytes(32).toString("base64url");
}

export function hashKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

/** "Authorization: Bearer <key>" -> key, or null. */
export function bearerToken(header: string | undefined | null): string | null {
  const m = header?.match(/^Bearer\s+([A-Za-z0-9_-]{20,200})\s*$/);
  return m ? m[1] : null;
}
