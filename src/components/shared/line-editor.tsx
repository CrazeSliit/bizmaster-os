"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";

export type LineCatalogItem = { id: string; name: string; unitPrice: string | null; isRecurring: boolean };

/** Priced lines picked from the service catalog (CRM-08) or typed in — proposals, deals and invoices. */
export function LineEditor({
  catalog,
  taxRates,
  initial,
  withTax,
}: {
  catalog: LineCatalogItem[];
  taxRates?: { id: string; name: string }[];
  initial: { description: string; quantity: string; unitPrice: string; catalogItemId?: string; taxRateId?: string }[];
  withTax?: boolean;
}) {
  const [lines, setLines] = useState(initial.length ? initial : [{ description: "", quantity: "1", unitPrice: "" }]);
  const set = (i: number, patch: Partial<(typeof lines)[number]>) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">Products / services</legend>
      {lines.map((l, i) => (
        <div
          key={i}
          className="grid grid-cols-1 gap-2 rounded-xl border border-border p-3 sm:grid-cols-[1fr_2fr_90px_140px_auto]"
        >
          <Select
            aria-label="From the service catalog"
            name="lineCatalogItemId"
            value={l.catalogItemId ?? ""}
            onChange={(e) => {
              const item = catalog.find((c) => c.id === e.target.value);
              set(i, {
                catalogItemId: e.target.value || undefined,
                ...(item ? { description: item.name, unitPrice: item.unitPrice ?? l.unitPrice } : {}),
              });
            }}
          >
            <option value="">Custom line</option>
            {catalog.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.isRecurring ? " (recurring)" : ""}
              </option>
            ))}
          </Select>
          <Input
            aria-label="Description"
            name="lineDescription"
            value={l.description}
            onChange={(e) => set(i, { description: e.target.value })}
            required
          />
          <Input
            aria-label="Quantity"
            name="lineQuantity"
            inputMode="decimal"
            value={l.quantity}
            onChange={(e) => set(i, { quantity: e.target.value })}
          />
          <Input
            aria-label="Unit price"
            name="lineUnitPrice"
            inputMode="decimal"
            value={l.unitPrice}
            onChange={(e) => set(i, { unitPrice: e.target.value })}
          />
          <div className="flex gap-2">
            {withTax && taxRates && (
              <Select
                aria-label="Tax"
                name="lineTaxRateId"
                value={l.taxRateId ?? ""}
                onChange={(e) => set(i, { taxRateId: e.target.value || undefined })}
              >
                <option value="">No tax</option>
                {taxRates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
              disabled={lines.length === 1}
              aria-label="Remove line"
            >
              ✕
            </Button>
          </div>
        </div>
      ))}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setLines((ls) => [...ls, { description: "", quantity: "1", unitPrice: "" }])}
        >
          Add line
        </Button>
      </div>
    </fieldset>
  );
}
