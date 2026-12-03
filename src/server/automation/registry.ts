/**
 * The 17 system rules (Section 7.8, AUT-17 from E-81): what each one does, which jobs / events
 * implement it, which thresholds are editable, and a read-only dry run
 * (AUT-E2) that shows what it would do right now — without side effects.
 */
import type { SettingKey } from "@/server/services/settings";
import { prisma } from "@/server/db";
import { TIME_ZONE } from "@/config/brand";
import { dateOnly, periodContaining, shiftPeriod } from "@/lib/periods";
import { addDaysToKey, toDateKey } from "@/lib/workdays";
import { assertWhitelisted, type AutomationAction } from "@/server/automation/actions";

export type Threshold =
  | { key: string; label: string; source: "rule"; fallback: number }
  | { key: string; label: string; source: "setting"; setting: SettingKey; field: string };

export interface PreviewItem {
  label: string;
  href?: string;
}

export interface RulePreview {
  summary: string;
  items: PreviewItem[];
}

export interface RuleDef {
  key: string;
  actions: AutomationAction[];
  /** Scheduled jobs (src/jobs/schedule.ts) this rule switches on and off. */
  jobs: string[];
  /** Domain events whose automation handlers this rule switches on and off. */
  events: string[];
  thresholds: Threshold[];
  /** Repo-relative source files that implement the rule — scanned by the AUT-E6 test. */
  implementation: string[];
  preview: (now: Date) => Promise<RulePreview>;
}

const take = 5;
const today = (now: Date) => toDateKey(now, TIME_ZONE);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export const RULES: RuleDef[] = [
  {
    key: "AUT-1",
    actions: ["assign_owner", "create_task", "create_reminder", "escalate"],
    jobs: ["crm-lead-speed"],
    events: [],
    thresholds: [
      {
        key: "leadFirstContactWorkingDays",
        label: "First contact within (working days)",
        source: "setting",
        setting: "crm.rules",
        field: "leadFirstContactWorkingDays",
      },
      {
        key: "leadEscalateAfterWorkingHours",
        label: "Escalate after (working hours past the deadline)",
        source: "setting",
        setting: "crm.rules",
        field: "leadEscalateAfterWorkingHours",
      },
    ],
    implementation: ["src/server/services/crm/pipeline.ts"],
    preview: async (now) => {
      const late = await prisma.lead.findMany({
        where: { firstContactedAt: null, firstContactDueAt: { lte: now } },
        take,
        orderBy: { firstContactDueAt: "asc" },
      });
      const count = await prisma.lead.count({ where: { firstContactedAt: null, firstContactDueAt: { lte: now } } });
      return {
        summary: count
          ? `Would remind the owners of ${plural(count, "lead")} past the first-contact deadline (and escalate those 4+ working hours late).`
          : "No lead is past its first-contact deadline.",
        items: late.map((l) => ({
          label: `${l.number} ${l.contactName}, ${l.companyName}`,
          href: l.opportunityId ? `/crm/opportunities/${l.opportunityId}` : "/crm/leads",
        })),
      };
    },
  },
  {
    key: "AUT-2",
    actions: ["create_task", "create_reminder"],
    jobs: ["crm-meetings"],
    events: [],
    thresholds: [
      { key: "promptAfterHours", label: "Prompt after the meeting ends (hours)", source: "rule", fallback: 1 },
      {
        key: "remindAfterWorkingDays",
        label: "Remind if not logged after (working days)",
        source: "rule",
        fallback: 1,
      },
    ],
    implementation: ["src/server/automation/cadence.ts"],
    preview: async (now) => {
      const rows = await prisma.activity.findMany({
        where: {
          type: { in: ["meeting", "visit"] },
          occurredAt: { lte: new Date(now.getTime() - 3600_000), gte: new Date(now.getTime() - 14 * 86400_000) },
          outcome: null,
          notes: null,
        },
        include: { company: { select: { name: true } } },
        take,
      });
      return {
        summary: rows.length
          ? `Would ask the organisers of ${plural(rows.length, "meeting")} to log the outcome.`
          : "Every recent meeting has its outcome logged.",
        items: rows.map((m) => ({
          label: `${m.subject} — ${m.company.name}`,
          href: m.opportunityId ? `/crm/opportunities/${m.opportunityId}` : undefined,
        })),
      };
    },
  },
  {
    key: "AUT-3",
    actions: ["create_task", "escalate", "notify"],
    jobs: ["crm-proposals"],
    events: [],
    thresholds: [
      {
        key: "proposalFollowUpWorkingDays",
        label: "Follow up after (working days)",
        source: "setting",
        setting: "crm.rules",
        field: "proposalFollowUpWorkingDays",
      },
      {
        key: "proposalEscalateAfterWorkingDays",
        label: "Escalate after another (working days)",
        source: "setting",
        setting: "crm.rules",
        field: "proposalEscalateAfterWorkingDays",
      },
    ],
    implementation: ["src/server/services/crm/proposals.ts"],
    preview: async (now) => {
      const rows = await prisma.proposal.findMany({
        where: { status: { in: ["sent", "viewed"] }, followUpDueAt: { lte: now } },
        take,
        include: { opportunity: { select: { title: true } } },
      });
      return {
        summary: rows.length
          ? `Would create follow-up tasks for ${plural(rows.length, "proposal")} (unless a follow-up was already logged).`
          : "No proposal is due a follow-up.",
        items: rows.map((p) => ({
          label: `${p.number} v${p.revision} — ${p.opportunity.title}`,
          href: `/crm/proposals/${p.id}`,
        })),
      };
    },
  },
  {
    key: "AUT-4",
    actions: ["update_status", "generate_record", "create_draft", "create_task", "notify"],
    jobs: [],
    events: ["deal.won"],
    thresholds: [],
    implementation: ["src/server/services/ops/onboarding.ts", "src/server/services/ops/projects.ts"],
    preview: async () => {
      const deal = await prisma.deal.findFirst({
        where: { cancelledAt: null },
        orderBy: { createdAt: "desc" },
        include: { lines: true, opportunity: { include: { company: { include: { client: true } } } } },
      });
      if (!deal)
        return {
          summary:
            "No deal yet — when one is won: client, project from template, invoice drafts from the payment terms, renewal drafts, notifications and a welcome email draft.",
          items: [],
        };
      const schedule = Array.isArray(deal.paymentSchedule) ? deal.paymentSchedule.length : 0;
      const recurring = deal.lines.filter((l) => l.isRecurring).length;
      return {
        summary: `Sample — ${deal.number}: ${deal.opportunity.company.client ? "reuse the existing client" : "create the client"}, one project, ${plural(schedule, "invoice draft")} (none sent), ${plural(recurring, "renewal draft")}, notifications to the PM, Finance and the Owner.`,
        items: [
          {
            label: `${deal.number} — ${deal.opportunity.company.name}`,
            href: `/crm/opportunities/${deal.opportunityId}`,
          },
        ],
      };
    },
  },
  {
    key: "AUT-5",
    actions: ["update_status", "create_task", "create_reminder", "escalate"],
    jobs: ["finance-invoice-reminders"],
    events: [],
    thresholds: [],
    implementation: ["src/server/services/finance/invoices.ts"],
    preview: async (now) => {
      const soon = dateOnly(addDaysToKey(today(now), 3));
      const rows = await prisma.invoice.findMany({
        where: { status: { in: ["sent", "partly_paid", "overdue"] }, dueDate: { lte: soon } },
        take,
        include: { company: { select: { name: true } } },
        orderBy: { dueDate: "asc" },
      });
      return {
        summary: rows.length
          ? `${plural(rows.length, "invoice")} are inside the −3 / 0 / +7 / +14 / +30-day reminder window.`
          : "No invoice is near or past its due date.",
        items: rows.map((i) => ({
          label: `${i.number} — ${i.company.name}, due ${i.dueDate.toISOString().slice(0, 10)}`,
          href: `/finance/invoices/${i.id}`,
        })),
      };
    },
  },
  {
    key: "AUT-6",
    actions: ["generate_record", "create_task", "create_reminder"],
    jobs: ["finance-recurring-expenses"],
    events: [],
    thresholds: [],
    implementation: ["src/server/services/finance/expenses.ts"],
    preview: async (now) => {
      const rows = await prisma.recurringExpense.findMany({
        where: { active: true, nextDueDate: { lte: dateOnly(addDaysToKey(today(now), 60)) } },
        orderBy: { nextDueDate: "asc" },
        take: 30,
      });
      const due = rows.filter((r) => addDaysToKey(r.nextDueDate.toISOString().slice(0, 10), -r.leadDays) <= today(now));
      return {
        summary: due.length
          ? `Would raise ${plural(due.length, "expense")} now (each routed for approval; paying stays human).`
          : "No recurring expense is inside its lead time.",
        items: due.slice(0, take).map((r) => ({
          label: `${r.name} — due ${r.nextDueDate.toISOString().slice(0, 10)}`,
          href: "/finance/recurring",
        })),
      };
    },
  },
  {
    key: "AUT-7",
    actions: ["create_task", "create_reminder", "update_status", "escalate", "create_draft"],
    jobs: ["renewals-remind", "renewals-client-billing"],
    events: [],
    thresholds: [],
    implementation: ["src/server/services/renewals.ts", "src/server/services/finance/invoices.ts"],
    preview: async (now) => {
      const rows = await prisma.renewalItem.findMany({
        where: {
          deletedAt: null,
          status: { in: ["active", "reviewing", "budget_confirmed", "payment_prepared", "due"] },
          renewalDate: { lte: dateOnly(addDaysToKey(today(now), 90)) },
        },
        orderBy: { renewalDate: "asc" },
        take,
      });
      return {
        summary: rows.length
          ? `${plural(rows.length, "renewal")} within 90 days get their 90 / 60 / 30 / 7-day stage tasks; payment stays human.`
          : "No renewal within 90 days.",
        items: rows.map((r) => ({
          label: `${r.name} — ${r.renewalDate.toISOString().slice(0, 10)}`,
          href: `/renewals/${r.id}`,
        })),
      };
    },
  },
  {
    key: "AUT-8",
    actions: ["create_task", "escalate", "notify"],
    jobs: ["ops-milestones"],
    events: [],
    thresholds: [
      {
        key: "escalateAfterWorkingDays",
        label: "Escalate to the Owner after (working days late)",
        source: "rule",
        fallback: 3,
      },
    ],
    implementation: ["src/server/services/ops/projects.ts"],
    preview: async (now) => {
      const rows = await prisma.milestone.findMany({
        where: { status: { in: ["planned", "in_progress"] }, dueDate: { lt: dateOnly(today(now)) } },
        include: { project: { select: { id: true, number: true } } },
        take,
      });
      return {
        summary: rows.length
          ? `Would remind the PM about ${plural(rows.length, "late milestone")} (and escalate those late long enough).`
          : "No milestone is late.",
        items: rows.map((m) => ({ label: `${m.project.number}: ${m.name}`, href: `/ops/projects/${m.project.id}` })),
      };
    },
  },
  {
    key: "AUT-9",
    actions: ["escalate", "notify"],
    jobs: ["tasks-escalate"],
    events: [],
    thresholds: [{ key: "overdueDays", label: "Escalate tasks overdue more than (days)", source: "rule", fallback: 7 }],
    implementation: ["src/server/services/tasks.ts"],
    preview: async (now) => {
      const rows = await prisma.task.findMany({
        where: {
          deletedAt: null,
          status: { in: ["open", "in_progress"] },
          dueAt: { lt: new Date(now.getTime() - 7 * 86400_000) },
          escalatedAt: null,
        },
        take,
        include: { owner: { select: { name: true } } },
      });
      return {
        summary: rows.length
          ? `Would escalate ${plural(rows.length, "task")} to the owner's manager (or the Owner).`
          : "No task is overdue more than 7 days.",
        items: rows.map((t) => ({
          label: `${t.title} — ${t.owner?.name ?? "no owner"}`,
          href: `/tasks?focus=${t.id}`,
        })),
      };
    },
  },
  {
    key: "AUT-10",
    actions: ["create_reminder", "escalate", "notify"],
    jobs: ["approvals-escalate"],
    events: [],
    thresholds: [
      {
        key: "reminderAfterWorkingDays",
        label: "Remind the approver after (working days)",
        source: "setting",
        setting: "approvals.timing",
        field: "reminderAfterWorkingDays",
      },
      {
        key: "escalateAfterWorkingDays",
        label: "Escalate to an Owner after (working days)",
        source: "setting",
        setting: "approvals.timing",
        field: "escalateAfterWorkingDays",
      },
    ],
    implementation: ["src/server/services/approvals.ts"],
    preview: async (now) => {
      const rows = await prisma.approvalRequest.findMany({
        where: { status: "pending", createdAt: { lt: new Date(now.getTime() - 2 * 86400_000) } },
        take,
      });
      return {
        summary: rows.length
          ? `${plural(rows.length, "approval")} have waited 2+ days — reminders, then escalation. The decision itself stays with a person.`
          : "No approval is waiting long.",
        items: rows.map((a) => ({ label: a.title, href: `/approvals?focus=${a.id}` })),
      };
    },
  },
  {
    key: "AUT-11",
    actions: ["create_task", "schedule_review"],
    jobs: ["ops-health-checks"],
    events: [],
    thresholds: [
      { key: "firstAfterDays", label: "First health check after go-live (days)", source: "rule", fallback: 30 },
    ],
    implementation: ["src/server/services/ops/clients.ts", "src/server/services/ops/projects.ts"],
    preview: async (now) => {
      const rows = await prisma.healthCheck.findMany({
        where: { completedAt: null, dueAt: { lte: dateOnly(today(now)) } },
        include: { client: { include: { company: { select: { name: true } } } } },
        take,
      });
      return {
        summary: rows.length
          ? `Would give ${plural(rows.length, "account manager")} a health-check task.`
          : "No health check is due.",
        items: rows.map((h) => ({ label: h.client.company.name, href: `/ops/health-checks?focus=${h.id}` })),
      };
    },
  },
  {
    key: "AUT-12",
    actions: ["create_task", "generate_record", "notify"],
    jobs: [],
    events: ["employee.exit_set"],
    thresholds: [],
    implementation: ["src/server/services/hr/offboarding.ts"],
    preview: async () => {
      const rows = await prisma.employee.findMany({ where: { exitDate: { not: null }, offboarding: null }, take });
      return {
        summary: rows.length
          ? `Would start the offboarding checklist for ${plural(rows.length, "employee")}.`
          : "No exit date is set without an offboarding checklist.",
        items: rows.map((e) => ({ label: `${e.empNo} ${e.fullName}`, href: `/hr/employees/${e.id}` })),
      };
    },
  },
  {
    key: "AUT-13",
    actions: ["create_task", "schedule_review"],
    jobs: ["automation-quarter-start", "renewals-quarterly-audit"],
    events: [],
    thresholds: [],
    implementation: ["src/server/automation/cadence.ts", "src/server/services/renewals.ts"],
    preview: async (now) => {
      const next = shiftPeriod(periodContaining("quarter", now), 1);
      return {
        summary: `Next run: ${next.fromKey} (${next.label}) — subscription audit, access review, Drive clean-up and management review prep tasks.`,
        items: [],
      };
    },
  },
  {
    key: "AUT-14",
    actions: ["create_task", "schedule_review"],
    jobs: ["automation-month-end"],
    events: [],
    thresholds: [],
    implementation: ["src/server/automation/cadence.ts"],
    preview: async (now) => {
      const last = shiftPeriod(periodContaining("month", now), -1);
      const close = await prisma.monthClose.findUnique({ where: { period: last.key } });
      return {
        summary:
          close?.status === "closed"
            ? `${last.label} is closed — nothing to do until the next month ends.`
            : `Would ask Finance to close ${last.label} and the Owner to review its pack.`,
        items: [{ label: `Month close ${last.label}`, href: `/finance/month-close?period=${last.key}` }],
      };
    },
  },
  {
    key: "AUT-15",
    actions: ["update_status", "create_task"],
    jobs: ["crm-proposals-expiry"],
    events: [],
    thresholds: [],
    implementation: ["src/server/services/crm/proposals.ts"],
    preview: async (now) => {
      const rows = await prisma.proposal.findMany({
        where: { status: { in: ["sent", "viewed"] }, validUntil: { lt: dateOnly(today(now)) } },
        take,
      });
      return {
        summary: rows.length
          ? `Would mark ${plural(rows.length, "proposal")} expired, each with a renew-or-close task.`
          : "No sent proposal is past its validity date.",
        items: rows.map((p) => ({ label: `${p.number} v${p.revision}`, href: `/crm/proposals/${p.id}` })),
      };
    },
  },
  {
    key: "AUT-16",
    actions: ["create_task"],
    jobs: ["automation-restore-test"],
    events: [],
    thresholds: [{ key: "everyMonths", label: "Test a restore every (months)", source: "rule", fallback: 6 }],
    implementation: ["src/server/automation/cadence.ts"],
    preview: async () => {
      const last = await prisma.restoreTest.findFirst({ orderBy: { testedAt: "desc" } });
      return {
        summary: last
          ? `Last restore test ${last.testedAt.toISOString().slice(0, 10)} (${last.result}); next due ${last.nextDueAt.toISOString().slice(0, 10)}.`
          : "No restore test recorded yet — the admins get a task now.",
        items: [{ label: "System health", href: "/adoption/health" }],
      };
    },
  },
  {
    // E-81: records only — every entry waits for Finance (and the CEO above the limit); nothing is approved or paid.
    key: "AUT-17",
    actions: ["create_draft", "create_task", "notify"],
    jobs: [],
    events: ["payment.recorded"],
    thresholds: [
      {
        key: "commissionPct",
        label: "Salesperson commission (% of the paid part)",
        source: "setting",
        setting: "finance.staffPay",
        field: "commissionPct",
      },
      {
        key: "managementOrPct",
        label: "Management OR commission (%)",
        source: "setting",
        setting: "finance.staffPay",
        field: "managementOrPct",
      },
      {
        key: "operationPct",
        label: "Operation commission (%)",
        source: "setting",
        setting: "finance.staffPay",
        field: "operationPct",
      },
    ],
    implementation: ["src/server/services/finance/auto-commission.ts"],
    preview: async () => {
      const waiting = await prisma.staffPayment.count({
        where: {
          reason: { startsWith: "Automatic commission:" },
          status: { in: ["pending_finance", "pending_owner"] },
        },
      });
      return {
        summary: `When Finance records a payment that settles a deal's advance, or the whole deal, commission entries for the salesperson, the management team and the operation team are created for approval. ${plural(waiting, "automatic entry")} waiting for approval now.`,
        items: [{ label: "Finance tab", href: "/command?tab=finance" }],
      };
    },
  },
];

for (const r of RULES) assertWhitelisted(r.key, r.actions);

export const RULE_BY_KEY = new Map(RULES.map((r) => [r.key, r]));
export const RULE_FOR_JOB = new Map(RULES.flatMap((r) => r.jobs.map((j) => [j, r.key] as const)));
