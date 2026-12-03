/**
 * Line, discount and tax maths shared by proposals and invoices, in Decimal
 * (rule 17.3). Tax is charged on the discounted line amount; tax rates come
 * from the configurable tax table (D-02) and must be active.
 */
import type { Db } from "@/server/db";
import { ValidationError } from "@/server/errors";
import { dec, roundMoney } from "@/lib/money";

export interface PriceLineInput {
  description: string;
  quantity: string;
  unitPrice: string;
  taxRateId?: string;
  catalogItemId?: string;
}

export async function priceLines<L extends PriceLineInput>(db: Db, lines: L[], discountPctRaw: string) {
  const taxIds = [...new Set(lines.map((l) => l.taxRateId).filter((x): x is string => !!x))];
  const taxes = taxIds.length ? await db.taxRate.findMany({ where: { id: { in: taxIds }, active: true } }) : [];
  if (taxes.length !== taxIds.length) throw new ValidationError("A tax rate on one of the lines is no longer active.");
  const discountPct = dec(discountPctRaw);
  if (discountPct.lt(0) || discountPct.gt(100)) throw new ValidationError("The discount must be between 0 and 100%.");
  let subtotal = dec(0);
  let taxTotal = dec(0);
  const priced = lines.map((l, i) => {
    const lineTotal = roundMoney(dec(l.quantity).mul(l.unitPrice));
    subtotal = subtotal.plus(lineTotal);
    const rate = taxes.find((t) => t.id === l.taxRateId);
    const taxAmount = rate
      ? roundMoney(lineTotal.mul(dec(100).minus(discountPct)).div(100).mul(rate.ratePct).div(100))
      : dec(0);
    taxTotal = taxTotal.plus(taxAmount);
    return {
      ...l,
      quantity: dec(l.quantity),
      unitPrice: dec(l.unitPrice),
      lineTotal,
      taxAmount,
      taxRateId: l.taxRateId || null,
      catalogItemId: l.catalogItemId || null,
      sortOrder: i,
    };
  });
  const discountAmount = roundMoney(subtotal.mul(discountPct).div(100));
  const total = roundMoney(subtotal.minus(discountAmount).plus(taxTotal));
  return {
    lines: priced,
    subtotal: roundMoney(subtotal),
    discountPct,
    discountAmount,
    taxTotal: roundMoney(taxTotal),
    total,
  };
}
