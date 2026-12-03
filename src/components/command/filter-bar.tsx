import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";

export interface CommandParams {
  tab?: string;
  view?: string;
  by?: string;
  table?: string;
  period?: string;
  from?: string;
  to?: string;
  team?: string;
  member?: string;
  product?: string;
  partner?: string;
  state?: string;
}

/** A /command link that keeps the current filters and changes only what is given. */
export function commandHref(params: CommandParams, change: CommandParams): string {
  const q = new URLSearchParams(Object.entries({ ...params, ...change }).filter((e): e is [string, string] => !!e[1]));
  return `/command?${q}`;
}

interface Option {
  id: string;
  name: string;
}

/** The shared filters (16A) as a plain GET form: it works without JavaScript and every view has its own link. */
export function FilterBar({
  params,
  periods,
  teams,
  members,
  products,
  partners,
}: {
  params: CommandParams;
  periods: { key: string; label: string }[];
  teams?: Option[];
  members?: Option[];
  products?: Option[];
  partners?: Option[];
}) {
  const period = params.period ?? "ytd";
  const known = period === "custom" || periods.some((p) => p.key === period);
  const pick = (name: "team" | "member" | "product" | "partner", label: string, all: string, options: Option[]) => (
    <Field label={label} htmlFor={`f-${name}`}>
      <Select id={`f-${name}`} name={name} defaultValue={params[name] ?? ""}>
        <option value="">{all}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </Select>
    </Field>
  );
  return (
    <Card>
      <form
        action="/command"
        method="get"
        aria-label="Filters"
        className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        {(["tab", "view", "by", "table", "state"] as const).map((k) =>
          params[k] ? <input key={k} type="hidden" name={k} value={params[k]} /> : null,
        )}
        <Field label="Period" htmlFor="f-period">
          <Select id="f-period" name="period" defaultValue={period}>
            {periods.map((p) => (
              <option key={p.key} value={p.key}>
                {p.key === "ytd" ? `Year to date (${p.label})` : p.label}
              </option>
            ))}
            {!known && <option value={period}>{period}</option>}
            <option value="custom">Custom dates</option>
          </Select>
        </Field>
        <Field label="From (custom)" htmlFor="f-from">
          <Input id="f-from" name="from" type="date" defaultValue={params.from ?? ""} />
        </Field>
        <Field label="To (custom)" htmlFor="f-to">
          <Input id="f-to" name="to" type="date" defaultValue={params.to ?? ""} />
        </Field>
        {teams && pick("team", "Team", "All teams", teams)}
        {members && pick("member", "Member", "All members", members)}
        {products && pick("product", "Product", "All products", products)}
        {partners && partners.length > 0 && pick("partner", "Partner", "All partners", partners)}
        <div>
          <Button type="submit">Apply</Button>
        </div>
      </form>
    </Card>
  );
}
