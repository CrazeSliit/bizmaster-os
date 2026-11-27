/**
 * Money helpers (rule 17.3): Prisma.Decimal only — never JS floats.
 * Every monetary record stores amount + currency + fxRate (to LKR, the base currency).
 */
import { Prisma } from "@prisma/client";
import { BASE_CURRENCY } from "@/config/brand";

export type Decimal = Prisma.Decimal;
export type DecimalInput = Prisma.Decimal | string | number;

const CURRENCY_RE = /^[A-Z]{3}$/;

export function dec(value: DecimalInput): Prisma.Decimal {
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Amount must be finite");
  return new Prisma.Decimal(value);
}

export function isCurrencyCode(code: string): boolean {
  return CURRENCY_RE.test(code);
}

/** Round to cents, half-up (the convention used on invoices). */
export function roundMoney(value: DecimalInput): Prisma.Decimal {
  return dec(value).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/**
 * Convert to the base currency (LKR). `fxRate` is "1 unit of `currency` = fxRate LKR".
 * LKR amounts must use fxRate 1.
 */
export function toBase(amount: DecimalInput, currency: string, fxRate: DecimalInput): Prisma.Decimal {
  if (!isCurrencyCode(currency)) throw new Error(`Invalid currency "${currency}"`);
  const rate = dec(fxRate);
  if (rate.lte(0)) throw new Error("fxRate must be positive");
  if (currency === BASE_CURRENCY && !rate.eq(1)) throw new Error(`${BASE_CURRENCY} amounts must use fxRate 1`);
  return roundMoney(dec(amount).mul(rate));
}

/** "LKR 1,250,000.00" (Section 12). */
export function formatMoney(amount: DecimalInput, currency: string = BASE_CURRENCY): string {
  const fixed = roundMoney(amount).toFixed(2);
  const negative = fixed.startsWith("-");
  const [int, frac] = (negative ? fixed.slice(1) : fixed).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${currency} ${grouped}.${frac}`;
}
