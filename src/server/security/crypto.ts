/**
 * Field-level encryption, AES-256-GCM (11.4) — TOTP secrets now; NIC, DOB,
 * bank details and salary amounts from M7. Key: FIELD_ENCRYPTION_KEY (32 bytes, base64).
 *
 * Format: `v1:<iv b64>:<tag b64>:<ciphertext b64>` — versioned for key rotation.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";

function loadKey(raw: string | undefined = process.env.FIELD_ENCRYPTION_KEY): Buffer {
  if (!raw) throw new Error("FIELD_ENCRYPTION_KEY is not set (see .env.example)");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("FIELD_ENCRYPTION_KEY must be 32 bytes, base64-encoded");
  return key;
}

export function encryptField(plaintext: string, rawKey?: string): string {
  const key = loadKey(rawKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), ct.toString("base64")].join(":");
}

export function decryptField(payload: string, rawKey?: string): string {
  const [version, iv, tag, ct] = payload.split(":");
  if (version !== VERSION || !iv || !tag || ct === undefined) throw new Error("Unrecognised encrypted payload");
  const decipher = createDecipheriv("aes-256-gcm", loadKey(rawKey), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64")), decipher.final()]).toString("utf8");
}
