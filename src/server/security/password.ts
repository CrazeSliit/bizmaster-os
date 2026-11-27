/**
 * Passwords (11.4): Argon2id via @node-rs/argon2 (prebuilt, no native build step).
 * Parameters follow the OWASP Password Storage Cheat Sheet (m=19 MiB, t=2, p=1).
 */
import { hash, verify } from "@node-rs/argon2";
import { randomBytes } from "node:crypto";

/** `algorithm` is omitted on purpose: the library default is Argon2id. */
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const PASSWORD_MIN_LENGTH = 12;

export function hashSecret(plain: string): Promise<string> {
  return hash(plain, OPTIONS);
}

export async function verifySecret(hashed: string, plain: string): Promise<boolean> {
  try {
    return await verify(hashed, plain);
  } catch {
    return false;
  }
}

/** Returns a reason the password is not acceptable, or null. ASVS L2: length over complexity rules. */
export function passwordProblem(plain: string, email?: string): string | null {
  if (plain.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (plain.length > 128) return "Use at most 128 characters.";
  if (/^(.)\1+$/.test(plain)) return "Do not repeat a single character.";
  // Only meaningful for names of 3+ characters — "a@…" would otherwise forbid almost every password.
  const local = email?.split("@")[0]?.toLowerCase() ?? "";
  if (local.length >= 3 && plain.toLowerCase().includes(local)) {
    return "Do not include your email name in the password.";
  }
  return null;
}

/** 10 single-use backup codes, formatted `xxxxx-xxxxx` (lower-case base32-ish, no ambiguous chars). */
export function generateBackupCodes(count = 10): string[] {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: count }, () => {
    const bytes = randomBytes(10);
    const chars = [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
  });
}

export function normalizeBackupCode(code: string): string {
  return code.trim().toLowerCase().replace(/\s+/g, "");
}
