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
  PrefixesForm,
  RuleForm,
  WorkingWeekForm,
} from "./forms";

export const metadata: Metadata = { title: getRoute("settings.home").route.label };

type SettingMap = { [K in SettingKey]: LoadedSetting<K> };

export default async function SettingsPage() {
  const actor = await requirePage("app", "settings.home");
  const year = localYear(new Date());
  const [settingsList, holidays, nextYearHolidays, sequences, rules, units] = await Promise.all([
    listSettings(actor),
    listHolidays(actor, year),
    listHolidays(actor, year + 1),
    listSequences(actor),
    listApprovalRules(actor),
    prisma.businessUnit.findMany({ orderBy: { sortOrder: "asc" } }),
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

        <Card>
          <CardHeader
            title="Business units"
            description="5.3 — opportunities, deals, projects, invoices and expenses can be filtered by unit."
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
