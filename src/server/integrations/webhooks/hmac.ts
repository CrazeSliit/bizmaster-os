/**
 * Signed inbound webhooks (CRM-10, Section 13 — "SSRF-safe webhooks (HMAC)").
 *
 * The sender signs `${timestamp}.${rawBody}` with HMAC-SHA256 and the shared
 * secret, and sends:
 *   X-BIZ-Timestamp: <unix seconds>
 *   X-BIZ-Signature: sha256=<hex>
 * A request older than five minutes is refused, so a captured request cannot be replayed later.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "x-biz-signature";
export const TIMESTAMP_HEADER = "x-biz-timestamp";
export const DELIVERY_HEADER = "x-biz-delivery";
export const MAX_SKEW_SECONDS = 300;

export function signPayload(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

export type SignatureCheck = "ok" | "missing" | "stale" | "invalid";

export function verifySignature(input: {
  secret: string;
  timestamp: string | null;
  signature: string | null;
  body: string;
  now?: Date;
}): SignatureCheck {
  const { secret, timestamp, signature, body } = input;
  if (!timestamp || !signature) return "missing";
  if (!/^\d{9,11}$/.test(timestamp)) return "invalid";
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_SKEW_SECONDS) return "stale";
  const expected = Buffer.from(signPayload(secret, timestamp, body));
  const given = Buffer.from(signature.trim());
  if (expected.length !== given.length) return "invalid";
  return timingSafeEqual(expected, given) ? "ok" : "invalid";
}
