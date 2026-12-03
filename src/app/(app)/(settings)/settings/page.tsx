import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { TIME_ZONE } from "@/config/brand";
import { requirePage } from "@/server/auth/next";
import {
  canEditSetting,
  listSettings,
  SETTING_LABELS,
  type LoadedSetting,
  type SettingKey,
} from "@/server/services/settings";
import { listHolidays } from "@/server/services/calendar";
import { listSequences } from "@/server/services/numbering";
import { listApprovalRules } from "@/server/services/approvals";
import { APPROVAL_TYPE_LABELS, ruleConditionsSchema } from "@/server/services/approval-routing";
import { ROLES } from "@/server/policies/matrix";
import { prisma } from "@/server/db";
import { PageHeader } from "@/components/shared/page-header";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Callout, StatusBadge } from "@/components/ui/status";
import { Badge } from "@/components/ui/badge";
import { formatDate, localYear } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import {
  AddHolidayForm,
  ApprovalTimingForm,
  DeleteHolidayForm,
  DigestForm,
  DueDateShiftForm,
  ImportHolidaysForm,
  ModuleSettingForm,
  PrefixesForm,
  RuleForm,
  WorkingWeekForm,
  type SettingField,
} from "./forms";

const pct = (name: string, label: string): SettingField => ({ name, label, kind: "number", hint: "%" });

/** Module rules editable here; the automation switch, rollout date and health targets live on their own pages. */
const MODULE_CARDS: { key: SettingKey; description: string; fields: SettingField[] }[] = [
  {
    key: "crm.rules",
    description: "CRM-07 speed standards (working days / hours) and the CRM-09 discount that needs Owner approval.",
    fields: [
      {
        name: "leadFirstContactWorkingDays",
        label: "First contact within (working days)",
        kind: "number",
        step: "0.5",
      },
      {
        name: "leadEscalateAfterWorkingHours",
        label: "Escalate an uncontacted lead after (working hours)",
        kind: "number",
      },
      { name: "proposalFollowUpWorkingDays", label: "Proposal follow-up after (working days)", kind: "number" },
      {
        name: "proposalEscalateAfterWorkingDays",
        label: "Escalate a silent proposal after (working days)",
        kind: "number",
      },
      pct("discountApprovalPct", "Discount above this needs the Owner"),
      { name: "defaultProposalValidityDays", label: "Proposals valid for (days)", kind: "number" },
    ],
  },
  {
    key: "finance.invoicing",
    description: "FIN-03: default payment terms and the payment instructions printed on every invoice.",
    fields: [
      { name: "defaultDueDays", label: "Payment due after (days)", kind: "number" },
      {
        name: "paymentInstructions",
        label: "Payment instructions",
        kind: "text",
        hint: "Bank, account name and number, branch",
      },
    ],
  },
  {
    key: "finance.collection",
    description: "FIN-10: expected receipts in the cash-flow forecast = outstanding × this probability.",
    fields: [
      pct("notDue", "Not yet due"),
      pct("late1to30", "1–30 days late"),
      pct("late31to60", "31–60 days late"),
      pct("late61to90", "61–90 days late"),
      pct("lateOver90", "Over 90 days late"),
    ],
  },
  {
    key: "finance.reminders",
    description: "FIN-04: reminders are drafted for Finance; the first one may go out by itself.",
    fields: [{ name: "autoSendFirstReminder", label: "Email the first reminder automatically", kind: "switch" }],
  },
  {
    key: "finance.salesPaymentBadge",
    description: "C-5: Sales sees a read-only paid / part-paid / unpaid badge on their own deals.",
    fields: [{ name: "enabled", label: "Show the payment badge to Sales", kind: "switch" }],
  },
  {
    key: "hr.statutory",
    description: "HR-07: EPF / ETF rates used by payroll. Placeholders until the accountant confirms them.",
    fields: [
      pct("epfEmployeePct", "EPF — employee"),
      pct("epfEmployerPct", "EPF — employer"),
      pct("etfPct", "ETF — employer"),
      { name: "verifiedWithAccountant", label: "Verified with the accountant", kind: "switch" },
    ],
  },
  {
    key: "hr.payroll",
    description:
      "Salaries are paid on this day (moved to the previous working day); lateness threshold for attendance.",
    fields: [
      { name: "payDay", label: "Pay day (1–28)", kind: "number" },
      { name: "lateAfterMinutes", label: "Late after (minutes past day start)", kind: "number" },
    ],
  },
  {
    key: "finance.staffPay",
    description:
      "When Finance records the advance, and again the full payment, of a sale, commission entries are made for approval (AUT-17): the salesperson gets the first %, the management team shares the OR %, the operation team shares the operation % — each of the part paid, before tax (0 = no entry). Pay entries above the limit also need the CEO (0 = every entry); bonuses always do.",
    fields: [
      pct("commissionPct", "Salesperson commission on sales"),
      pct("managementOrPct", "Management OR commission on sales"),
      pct("operationPct", "Operation commission on sales"),
      { name: "approvalLimit", label: "CEO approval above (LKR)", kind: "number" },
    ],
  },
  {
    key: "finance.salesSplit",
    description:
      "The Finance tab plans each month's sales (fully paid, before tax) by these shares and shows them against what was paid and spent. Company, Sales and Expenses add up to 100; the four teams share the Sales part and add up to 100. All 0 = not set. Nothing is paid from here.",
    fields: [
      pct("companyPct", "Company"),
      pct("salesPct", "Sales (commission and incentive)"),
      pct("expensesPct", "Expenses"),
      pct("salesTeamPct", "Sales share: salesperson commission + incentive"),
      pct("managementPct", "Sales share: management OR commission + incentive"),
      pct("operationPct", "Sales share: operation commission + incentive"),
      pct("partnerPct", "Sales share: partner commission"),
    ],
  },
  {
    key: "command.dashboard",
    description: "The month the financial year starts. Year to date and the running sales total reset there.",
    fields: [{ name: "financialYearStartMonth", label: "First month (1 = January)", kind: "number" }],
  },
  {
    key: "ops.slaHours",
    description: "OPS-08: first-response SLA per ticket priority, in working hours.",
    fields: [
      { name: "urgent", label: "Urgent", kind: "number" },
      { name: "high", label: "High", kind: "number" },
      { name: "normal", label: "Normal", kind: "number" },
      { name: "low", label: "Low", kind: "number" },
    ],
  },
];

export const metadata: Metadata = { title: getRoute("settings.home").route.label };

type SettingMap = { [K in SettingKey]: LoadedSetting<K> };

export default async function SettingsPage() {
  const actor = await requirePage("app", "settings.home");
  const year = localYear(new Date());
  const [settingsList, holidays, nextYearHolidays, sequences, rules, units, sources, sellers] = await Promise.all([
    listSettings(actor),
    listHolidays(actor, year),
    listHolidays(actor, year + 1),
    listSequences(actor),
    listApprovalRules(actor),
    prisma.businessUnit.findMany({ orderBy: { sortOrder: "asc" } }),
    prisma.leadSource.findMany({ orderBy: { label: "asc" } }),
    prisma.user.findMany({
      where: { status: "active", roles: { some: { role: { key: { in: ["sales", "owner"] } } } } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);
  const s = Object.fromEntries(settingsList.map((x) => [x.key, x])) as SettingMap;
  const can = (key: SettingKey) => canEditSetting(actor, key);
  const unverified = holidays.filter((h) => !h.verified).length;
  const invalid = settingsList.filter((x) => x.invalid);
  const { route } = getRoute("settings.home");
  const roleName = (key: string | null) => ROLES.find((r) => r.key === key)?.name ?? key ?? "—";

  return (
    <>
      <PageHeader eyebrow="Settings · Ch.01" title={route.label} description={route.purpose} icon="settings" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {invalid.length > 0 && (
          <Callout tone="danger" role="alert" title="Some stored settings were invalid — defaults are in use">
            {invalid.map((x) => SETTING_LABELS[x.key]).join(", ")}. Save them again to fix.
          </Callout>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader
              title="Working week"
              description={`Used for "within N working days", SLAs, approval escalation and leave counts. Time zone: ${TIME_ZONE}.`}
            />
            <WorkingWeekForm
              value={s["calendar.workingWeek"].value}
              version={s["calendar.workingWeek"].version}
              disabled={!can("calendar.workingWeek")}
            />
          </Card>
          <Card>
            <CardHeader title="Due dates on holidays" description="When a due date falls on a weekend or holiday." />
            <DueDateShiftForm
              value={s["calendar.dueDateShift"].value}
              version={s["calendar.dueDateShift"].version}
              disabled={!can("calendar.dueDateShift")}
            />
          </Card>
          <Card>
            <CardHeader
              title="Approval reminders and escalation"
              description="5.6: remind the approver, then escalate to an Owner. Owner only."
            />
            <ApprovalTimingForm
              value={s["approvals.timing"].value}
              version={s["approvals.timing"].version}
              disabled={!can("approvals.timing")}
            />
          </Card>
          <Card>
            <CardHeader
              title="Daily digest"
              description="Each person's approvals and unread notifications, every working morning."
            />
            <DigestForm
              value={s["notifications.digest"].value}
              version={s["notifications.digest"].version}
              disabled={!can("notifications.digest")}
            />
          </Card>
        </div>

        <Card>
          <CardHeader
            id="holidays"
            title={`Holidays ${year}`}
            description="Sri Lankan public, bank, Poya and mercantile holidays. Import the gazetted list each year."
          />
          <div className="mb-4 flex flex-col gap-3">
            {unverified > 0 && (
              <Callout
                tone="warning"
                title={`${unverified} holiday${unverified === 1 ? " is" : "s are"} placeholders — verify`}
              >
                The seeded list is a placeholder. Import the official gazette list to replace it.
              </Callout>
            )}
            {nextYearHolidays.length === 0 && (
              <Callout tone="warning" title={`No holidays for ${year + 1} yet`}>
                Deadlines in {year + 1} will treat every weekday as a working day until you import next year&apos;s
                list.
              </Callout>
            )}
          </div>
          <TableWrap label={`Holidays ${year}`}>
            <thead>
              <tr>
                <th className={th}>Date</th>
                <th className={th}>Holiday</th>
                <th className={th}>Kind</th>
                <th className={th}>Status</th>
                <th className={th}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {holidays.map((h) => (
                <tr key={h.id}>
                  <td className={td}>{formatDate(h.date, "UTC")}</td>
                  <td className={td}>{h.name}</td>
                  <td className={td}>{h.kind}</td>
                  <td className={td}>
                    <StatusBadge tone={h.verified ? "success" : "warning"}>
                      {h.verified ? "Verified" : "Verify"}
                    </StatusBadge>
                  </td>
                  <td className={td}>
                    <DeleteHolidayForm id={h.id} />
                  </td>
                </tr>
              ))}
              {holidays.length === 0 && (
                <tr>
                  <td className={td} colSpan={5}>
                    No holidays for {year}. Import the gazette list below.
                  </td>
                </tr>
              )}
            </tbody>
          </TableWrap>
          <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
            <AddHolidayForm />
            <ImportHolidaysForm />
          </div>
        </Card>

        <Card>
          <CardHeader
            id="numbering"
            title="Document numbering"
            description="PREFIX-YYYY-NNNN, reset every 1 January. Invoices and credit notes never skip a number. Owner only."
          />
          <PrefixesForm
            sequences={sequences}
            version={s["numbering.prefixes"].version}
            disabled={!can("numbering.prefixes")}
          />
        </Card>

        <Card>
          <CardHeader
            id="approval-rules"
            title="Approval rules"
            description="The first active rule (lowest priority number) whose conditions match decides the approver. Amounts in LKR. No match → Owner. Salary, contract and discount exceptions always go to the Owner."
          />
          <TableWrap label="Approval rules">
            <thead>
              <tr>
                <th className={th}>Type</th>
                <th className={th}>Rule</th>
                <th className={th}>Conditions</th>
                <th className={th}>Approver</th>
                <th className={th}>Priority</th>
                <th className={th}>Status</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => {
                const c = ruleConditionsSchema.safeParse(r.conditions);
                const parts: string[] = [];
                if (c.success) {
                  if (c.data.minAmount) parts.push(`≥ ${formatMoney(c.data.minAmount)}`);
                  if (c.data.maxAmount) parts.push(`< ${formatMoney(c.data.maxAmount)}`);
                  if (c.data.newVendor !== undefined) parts.push(c.data.newVendor ? "new vendor" : "existing vendor");
                  if (c.data.withinBudget !== undefined)
                    parts.push(c.data.withinBudget ? "within budget" : "over budget");
                  if (c.data.categoryKeys?.length) parts.push(`category: ${c.data.categoryKeys.join(", ")}`);
                }
                return (
                  <tr key={r.id}>
                    <td className={td}>{APPROVAL_TYPE_LABELS[r.type]}</td>
                    <td className={td}>{r.name}</td>
                    <td className={td}>
                      {c.success ? (
                        parts.join(" · ") || "always"
                      ) : (
                        <StatusBadge tone="danger">invalid — never matches</StatusBadge>
                      )}
                    </td>
                    <td className={td}>{roleName(r.approverRoleKey)}</td>
                    <td className={td}>{r.priority}</td>
                    <td className={td}>
                      <StatusBadge tone={r.active ? "success" : "neutral"}>{r.active ? "Active" : "Off"}</StatusBadge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </TableWrap>
          {actor.isOwner && (
            <div className="mt-6">
              <RuleForm
                rules={rules.map((r) => ({
                  id: r.id,
                  name: r.name,
                  type: r.type,
                  priority: r.priority,
                  approverRoleKey: r.approverRoleKey ?? "owner",
                  conditions: (r.conditions ?? {}) as Record<string, unknown>,
                  active: r.active,
                  version: r.version,
                }))}
              />
            </div>
          )}
        </Card>

        <section aria-labelledby="module-rules" className="flex flex-col gap-4">
          <h2 id="module-rules" className="text-lg font-semibold">
            Module rules
          </h2>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader
                title={SETTING_LABELS["crm.assignment"]}
                description="CRM-10: new leads go round-robin among Sales, or to a fixed person per source."
              />
              <ModuleSettingForm
                settingKey="crm.assignment"
                value={{
                  mode: s["crm.assignment"].value.mode,
                  ...Object.fromEntries(
                    Object.entries(s["crm.assignment"].value.bySource).map(([k, v]) => [`src_${k}`, v]),
                  ),
                }}
                version={s["crm.assignment"].version}
                disabled={!can("crm.assignment")}
                fields={[
                  {
                    name: "mode",
                    label: "Assign new leads",
                    kind: "select",
                    options: [
                      { value: "round_robin", label: "Round-robin among Sales" },
                      { value: "by_source", label: "By source (unmapped → round-robin)" },
                    ],
                  },
                  ...sources.map((src): SettingField => ({
                    name: `src_${src.key}`,
                    label: src.label,
                    kind: "select",
                    options: [
                      { value: "", label: "Round-robin" },
                      ...sellers.map((u) => ({ value: u.id, label: u.name })),
                    ],
                  })),
                ]}
              />
            </Card>
            {MODULE_CARDS.map((c) => (
              <Card key={c.key}>
                <CardHeader title={SETTING_LABELS[c.key]} description={c.description} />
                <ModuleSettingForm
                  settingKey={c.key}
                  fields={c.fields}
                  value={s[c.key].value as Record<string, unknown>}
                  version={s[c.key].version}
                  disabled={!can(c.key)}
                />
              </Card>
            ))}
          </div>
        </section>

        <Card>
          <CardHeader
            title="Business units"
            description="5.3 — projects, deals, delivery projects, invoices and expenses can be filtered by unit."
          />
          <ul className="flex flex-wrap gap-2">
            {units.map((u) => (
              <li key={u.id}>
                <Badge variant={u.active ? "soft" : "outline"}>{u.name}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
