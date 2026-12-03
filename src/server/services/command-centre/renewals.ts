/**
 * Renewals tab (16A, 16I): domains, hosting, licences and contracts with expiry, days left, window, value
 * and owner, as they stand now. Renew, quote and cancel stay on the renewal's own screen, with its rules.
 */
import { prisma } from "@/server/db";
import type { Actor } from "@/server/policies/actor";
import { requireTab } from "@/server/policies/command";
import type { CommandFilters } from "@/server/services/command-centre/filters";
import { KIND_LABELS, LIVE } from "@/server/services/renewals";
import {
  RENEWAL_WINDOWS,
  RENEWAL_WINDOW_HINTS,
  RENEWAL_WINDOW_LABELS,
  daysBetween,
  renewalWindow,
  rupees,
  type ReportTable,
} from "@/lib/command";
import { dec, roundMoney, type Decimal } from "@/lib/money";
import { TIME_ZONE } from "@/config/brand";
import { toDateKey } from "@/lib/workdays";

const keyOf = (d: Date) => d.toISOString().slice(0, 10);

export async function renewals(actor: Actor, f: Pick<CommandFilters, "state">, now: Date = new Date()) {
  await requireTab(actor, "renewals");
  const today = toDateKey(now, TIME_ZONE);
  const items = await prisma.renewalItem.findMany({
    where: { deletedAt: null, status: { in: LIVE } },
    orderBy: [{ renewalDate: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      kind: true,
      provider: true,
      renewalDate: true,
      cost: true,
      fxRate: true,
      owner: { select: { name: true } },
      clientCompany: { select: { name: true } },
      nextAction: true,
    },
  });
  const all = items.map((r) => {
    const expiry = keyOf(r.renewalDate);
    const daysLeft = daysBetween(today, expiry);
    return {
      id: r.id,
      name: r.name,
      kind: KIND_LABELS[r.kind],
      client: r.clientCompany?.name ?? "Our own",
      provider: r.provider,
      expiry,
      daysLeft,
      window: renewalWindow(daysLeft),
      value: roundMoney(r.cost.times(r.fxRate)),
      owner: r.owner?.name ?? "No owner",
      nextAction: r.nextAction,
    };
  });
  const sum = (list: { value: Decimal }[]) => list.reduce((t, r) => t.plus(r.value), dec(0));
  const selected = RENEWAL_WINDOWS.find((w) => w === f.state) ?? null;
  return {
    today,
    selected,
    windows: RENEWAL_WINDOWS.map((w) => {
      const list = all.filter((r) => r.window === w);
      return {
        window: w,
        label: RENEWAL_WINDOW_LABELS[w],
        hint: RENEWAL_WINDOW_HINTS[w],
        count: list.length,
        value: sum(list),
      };
    }),
    rows: selected ? all.filter((r) => r.window === selected) : all,
  };
}

export type Renewals = Awaited<ReturnType<typeof renewals>>;

export function renewalsTables(r: Renewals): ReportTable[] {
  return [
    {
      key: "renewals",
      title: r.selected ? `Renewals: ${RENEWAL_WINDOW_LABELS[r.selected].toLowerCase()}` : "All renewals",
      columns: [
        { label: "Renewal" },
        { label: "Type" },
        { label: "For" },
        { label: "Provider" },
        { label: "Expiry" },
        { label: "Days left", align: "right" },
        { label: "Window" },
        { label: "Value (LKR)", align: "right" },
        { label: "Owner" },
        { label: "Next action" },
      ],
      rows: r.rows.map((x) => [
        x.name,
        x.kind,
        x.client,
        x.provider,
        x.expiry,
        String(x.daysLeft),
        RENEWAL_WINDOW_LABELS[x.window],
        rupees(x.value),
        x.owner,
        x.nextAction ?? "—",
      ]),
      total: [
        `${r.rows.length} renewal${r.rows.length === 1 ? "" : "s"}`,
        "",
        "",
        "",
        "",
        "",
        "",
        rupees(r.rows.reduce((t, x) => t.plus(x.value), dec(0))),
        "",
        "",
      ],
    },
  ];
}
