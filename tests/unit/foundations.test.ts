import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { formatNumber, isValidPrefix, nextVersion, parseNumber, SEQUENCES } from "@/lib/numbering";
import { dec, formatMoney, roundMoney, toBase } from "@/lib/money";
import { formatDate, formatDateTime, localTime, localYear } from "@/lib/dates";
import { quietHoursEnd } from "@/lib/quiet-hours";
import { decryptField, encryptField } from "@/server/security/crypto";
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  hotp,
  otpauthUri,
  totp,
  verifyTotp,
} from "@/server/security/totp";
import {
  generateBackupCodes,
  hashSecret,
  normalizeBackupCode,
  passwordProblem,
  verifySecret,
} from "@/server/security/password";
import { MASK, changedFields, sanitize } from "@/server/audit/logger";

describe("5.5 numbering", () => {
  it("formats PREFIX-YYYY-NNNN", () => {
    expect(formatNumber("INV", 2026, 1)).toBe("INV-2026-0001");
    expect(formatNumber("LEAD", 2026, 12345)).toBe("LEAD-2026-12345");
  });

  it("formats proposal versions QUO-2026-0001-v2", () => {
    expect(formatNumber("QUO", 2026, 1, 2)).toBe("QUO-2026-0001-v2");
    expect(nextVersion("QUO-2026-0001")).toBe("QUO-2026-0001-v2");
    expect(nextVersion("QUO-2026-0001-v2")).toBe("QUO-2026-0001-v3");
  });

  it("parses and rejects", () => {
    expect(parseNumber("INV-2026-0042")).toEqual({ prefix: "INV", year: 2026, value: 42, version: 1 });
    expect(parseNumber("inv-2026-1")).toBeNull();
    expect(() => nextVersion("not a number")).toThrow();
  });

  it("validates inputs", () => {
    expect(isValidPrefix("RCPT")).toBe(true);
    expect(isValidPrefix("1NV")).toBe(false);
    expect(() => formatNumber("inv", 2026, 1)).toThrow();
    expect(() => formatNumber("INV", 26, 1)).toThrow();
    expect(() => formatNumber("INV", 2026, 0)).toThrow();
  });

  it("marks invoices and credit notes gap-free only", () => {
    const gapFree = Object.entries(SEQUENCES)
      .filter(([, d]) => d.gapFree)
      .map(([k]) => k);
    expect(gapFree.sort()).toEqual(["CN", "INV"]);
  });
});

describe("17.3 money — Decimal only", () => {
  it("formats LKR 1,250,000.00 (Section 12)", () => {
    expect(formatMoney("1250000")).toBe("LKR 1,250,000.00");
    expect(formatMoney("-99.5", "USD")).toBe("-USD 99.50");
  });

  it("rounds half-up to cents without float error", () => {
    expect(roundMoney("0.125").toString()).toBe("0.13");
    expect(dec("0.1").plus("0.2").toString()).toBe("0.3");
  });

  it("converts to the LKR base with the record's fxRate", () => {
    expect(toBase("100", "USD", "300.50").toString()).toBe("30050");
    expect(toBase("5000", "LKR", "1").toString()).toBe("5000");
  });

  it("rejects bad currency, rate or float input", () => {
    expect(() => toBase("1", "usd", "1")).toThrow();
    expect(() => toBase("1", "USD", "0")).toThrow();
    expect(() => toBase("1", "LKR", "2")).toThrow(/fxRate 1/);
    expect(() => dec(Number.NaN)).toThrow();
  });
});

describe("Section 12 date display (Asia/Colombo)", () => {
  it("formats DD MMM YYYY in Colombo time", () => {
    expect(formatDate(new Date("2026-11-27T20:00:00Z"))).toBe("28 Nov 2026");
    expect(formatDateTime("2026-11-27T03:30:00Z")).toBe("27 Nov 2026, 09:00");
    expect(localTime(new Date("2026-11-27T02:00:00Z"))).toBe("07:30");
  });

  it("resets the numbering year at local midnight on 1 January", () => {
    expect(localYear(new Date("2026-12-31T19:00:00Z"))).toBe(2027);
    expect(localYear(new Date("2026-12-31T18:00:00Z"))).toBe(2026);
  });
});

describe("5.7 quiet hours", () => {
  const tz = "Asia/Colombo";
  const at = (local: string) => new Date(`${local}+05:30`);

  it("holds an overnight window until it ends", () => {
    expect(quietHoursEnd(at("2026-11-27T22:00:00"), "21:00", "07:00", tz)?.toISOString()).toBe(
      at("2026-11-28T07:00:00").toISOString(),
    );
    expect(quietHoursEnd(at("2026-11-28T05:00:00"), "21:00", "07:00", tz)?.toISOString()).toBe(
      at("2026-11-28T07:00:00").toISOString(),
    );
    expect(quietHoursEnd(at("2026-11-28T12:00:00"), "21:00", "07:00", tz)).toBeNull();
  });

  it("handles a same-day window and no window", () => {
    expect(quietHoursEnd(at("2026-11-27T13:00:00"), "12:00", "14:00", tz)?.toISOString()).toBe(
      at("2026-11-27T14:00:00").toISOString(),
    );
    expect(quietHoursEnd(at("2026-11-27T15:00:00"), "12:00", "14:00", tz)).toBeNull();
    expect(quietHoursEnd(at("2026-11-27T13:00:00"), null, null, tz)).toBeNull();
    expect(quietHoursEnd(at("2026-11-27T13:00:00"), "09:00", "09:00", tz)).toBeNull();
  });
});

describe("11.4 field-level encryption (AES-256-GCM)", () => {
  const key = Buffer.alloc(32, 1).toString("base64");

  it("round-trips and uses a fresh IV each time", () => {
    const a = encryptField("199012345678", key);
    const b = encryptField("199012345678", key);
    expect(a).not.toBe(b);
    expect(a.startsWith("v1:")).toBe(true);
    expect(decryptField(a, key)).toBe("199012345678");
  });

  it("detects tampering and wrong keys", () => {
    const payload = encryptField("secret", key);
    const parts = payload.split(":");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => decryptField(parts.join(":"), key)).toThrow();
    expect(() => decryptField(payload, Buffer.alloc(32, 2).toString("base64"))).toThrow();
    expect(() => decryptField("v0:x:y:z", key)).toThrow(/Unrecognised/);
  });

  it("refuses a missing or short key", () => {
    expect(() => encryptField("x", "")).toThrow(/not set/);
    expect(() => encryptField("x", Buffer.alloc(16).toString("base64"))).toThrow(/32 bytes/);
  });
});

describe("11.4 TOTP (RFC 6238)", () => {
  // RFC 6238 Appendix B test secret "12345678901234567890" (SHA-1).
  const secret = base32Encode(Buffer.from("12345678901234567890"));

  it("matches the RFC 6238 test vectors", () => {
    expect(totp(secret, new Date(59_000))).toBe("287082");
    expect(totp(secret, new Date(1_111_111_109_000))).toBe("081804");
    expect(totp(secret, new Date(2_000_000_000_000))).toBe("279037");
  });

  it("matches the RFC 4226 HOTP vectors", () => {
    expect(hotp(secret, 0)).toBe("755224");
    expect(hotp(secret, 9)).toBe("520489");
  });

  it("accepts ±1 step of clock drift and nothing more", () => {
    const now = new Date(1_700_000_000_000);
    const prev = totp(secret, new Date(now.getTime() - 30_000));
    const old = totp(secret, new Date(now.getTime() - 90_000));
    expect(verifyTotp(secret, prev, now)).not.toBeNull();
    expect(verifyTotp(secret, old, now)).toBeNull();
    expect(verifyTotp(secret, "12345", now)).toBeNull();
    expect(verifyTotp(secret, "abcdef", now)).toBeNull();
  });

  it("round-trips base32 and builds an otpauth URI", () => {
    const s = generateTotpSecret();
    expect(base32Encode(base32Decode(s))).toBe(s);
    expect(() => base32Decode("!!")).toThrow();
    const uri = otpauthUri(s, "owner@bizmastersolutions.lk");
    expect(uri).toMatch(/^otpauth:\/\/totp\/BIZmaster%20OS%3Aowner%40bizmastersolutions\.lk\?secret=/);
    expect(uri).toContain("issuer=BIZmaster+OS");
  });
});

describe("11.4 passwords (Argon2id) and backup codes", () => {
  it("hashes with Argon2id and verifies", async () => {
    const h = await hashSecret("correct horse battery");
    expect(h.startsWith("$argon2id$")).toBe(true);
    expect(await verifySecret(h, "correct horse battery")).toBe(true);
    expect(await verifySecret(h, "wrong")).toBe(false);
    expect(await verifySecret("not-a-hash", "x")).toBe(false);
  });

  it("applies the password policy", () => {
    expect(passwordProblem("short")).toMatch(/12/);
    expect(passwordProblem("aaaaaaaaaaaaaa")).toMatch(/repeat/);
    expect(passwordProblem("ownername-long-password", "ownername@bizmastersolutions.lk")).toMatch(/email/);
    // A 1–2 letter email name is not checked, or nearly every password would be refused.
    expect(passwordProblem("a temporary passphrase", "a@bizmastersolutions.lk")).toBeNull();
    expect(passwordProblem("x".repeat(129))).toMatch(/128/);
    expect(passwordProblem("a perfectly fine passphrase")).toBeNull();
  });

  it("generates 10 distinct backup codes", () => {
    const codes = generateBackupCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(normalizeBackupCode(" AbCdE-12345 ")).toBe("abcde-12345");
  });
});

describe("5.8 audit masking", () => {
  it("masks sensitive keys at any depth and keeps the rest", () => {
    const out = sanitize({
      name: "A",
      passwordHash: "$argon2id$…",
      nested: { nic: "199012345678", bankAccount: "123", ok: 1 },
      list: [{ salary: "250000" }],
      none: null,
    }) as Record<string, unknown>;
    expect(out.name).toBe("A");
    expect(out.passwordHash).toBe(MASK);
    expect(out.nested).toEqual({ nic: MASK, bankAccount: MASK, ok: 1 });
    expect(out.list).toEqual([{ salary: MASK }]);
    expect(out.none).toBeNull();
  });

  it("serialises Decimal, Date and BigInt", () => {
    expect(sanitize(new Prisma.Decimal("1.50"))).toBe("1.5");
    expect(sanitize(new Date("2026-01-01T00:00:00Z"))).toBe("2026-01-01T00:00:00.000Z");
    expect(sanitize(10n)).toBe("10");
    expect(sanitize(undefined)).toBeNull();
  });

  it("diffs only changed fields, ignoring version bookkeeping", () => {
    expect(changedFields({ a: 1, b: 2, version: 1 }, { a: 1, b: 3, version: 2 })).toEqual({
      before: { b: 2 },
      after: { b: 3 },
    });
  });
});
