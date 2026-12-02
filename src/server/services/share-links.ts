/**
 * E-93: a private link to one client document (a sent proposal or an issued invoice PDF) for a client who has no
 * account — sent over WhatsApp. The link carries the file id and an expiry, signed with HMAC-SHA256 under a key
 * derived from AUTH_SECRET, so it can't be guessed or altered and needs no table. It opens only proposal and invoice
 * files, never anything else, and every opening is audited.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const SHARE_DAYS = 30;
/** Files a client may be sent a link to. */
export const SHAREABLE = ["Proposal", "Invoice"] as const;

function key(): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set: client links can't be signed.");
  return createHmac("sha256", secret).update("bizmaster-share-link-v1").digest();
}

const sign = (payload: string) => createHmac("sha256", key()).update(payload).digest("base64url");

/** A token for one stored file, valid for SHARE_DAYS. */
export function shareToken(fileId: string, now: Date = new Date()): { token: string; expires: Date } {
  const expires = new Date(now.getTime() + SHARE_DAYS * 86400_000);
  const payload = `${fileId}.${Math.floor(expires.getTime() / 1000)}`;
  return { token: `${payload}.${sign(payload)}`, expires };
}

/** The file id a token opens, or null when it was altered or has expired. */
export function verifyShareToken(token: string, now: Date = new Date()): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [fileId, exp, sig] = parts;
  if (!/^[a-z0-9]{10,40}$/i.test(fileId) || !/^\d{9,11}$/.test(exp)) return null;
  const expected = Buffer.from(sign(`${fileId}.${exp}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  if (Number(exp) * 1000 < now.getTime()) return null;
  return fileId;
}

/** The full link the client opens. */
export function shareUrl(token: string): string {
  return `${(process.env.APP_URL ?? "").replace(/\/+$/, "")}/share/${token}`;
}

/** "94771234567" from a phone in any form we store (wa.me wants digits with the country code, no +). */
export function whatsappDigits(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("0") && digits.length === 10) return `94${digits.slice(1)}`;
  if (digits.length === 9 && digits.startsWith("7")) return `94${digits}`;
  return digits.length >= 8 ? digits : null;
}

/** The click-to-chat link that opens WhatsApp to the number with the message typed in. */
export function whatsappLink(digits: string, text: string): string {
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
