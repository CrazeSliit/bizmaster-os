/**
 * Module reference data (BUILD_PROMPT Section 13). Idempotent: rows are
 * created once by key and never overwritten, so configuration changes made
 * in the app survive a re-seed. Placeholder statutory values are flagged
 * `verified = false` ("verify with accountant", D-02 / D-03).
 */
import type { PrismaClient } from "@prisma/client";

export const EXPENSE_CATEGORIES: { key: string; name: string; isDirect?: boolean }[] = [
  { key: "rent", name: "Rent" },
  { key: "utilities", name: "Electricity & water" },
  { key: "internet_phone", name: "Internet & phone" },
  { key: "software_subscriptions", name: "Software & subscriptions" },
  { key: "domains_hosting", name: "Domains, hosting & cloud", isDirect: true },
  { key: "accounting_legal", name: "Accounting & legal" },
  { key: "professional_services", name: "Professional services & contracts", isDirect: true },
  { key: "subcontractors", name: "Subcontractors (client delivery)", isDirect: true },
  { key: "equipment", name: "Equipment & repairs" },
  { key: "travel", name: "Travel & transport" },
  { key: "marketing", name: "Marketing & campaigns" },
  { key: "training", name: "Training" },
  { key: "insurance", name: "Insurance" },
  { key: "bank_charges", name: "Bank charges" },
  { key: "salaries", name: "Salaries" },
  { key: "statutory", name: "EPF / ETF / statutory" },
  { key: "other", name: "Other" },
];

/** `group` is the prospect column on the Performance tab (v1.1 16B). */
export const LEAD_SOURCES: { key: string; label: string; group: "observation" | "referral" | "contact" }[] = [
  { key: "website", label: "Website form", group: "contact" },
  { key: "whatsapp", label: "WhatsApp bot", group: "contact" },
  { key: "referral", label: "Referral", group: "referral" },
  { key: "social", label: "Social media", group: "contact" },
  { key: "event", label: "Event / forum", group: "contact" },
  { key: "cold_outreach", label: "Outbound", group: "contact" },
  { key: "existing_client", label: "Existing client", group: "contact" },
  { key: "import", label: "Imported list", group: "contact" },
  { key: "other", label: "Other", group: "contact" },
  { key: "observation", label: "Observation (spotted by the rep)", group: "observation" },
];

export const LOST_REASONS = [
  { key: "price", label: "Price / budget" },
  { key: "competitor", label: "Chose a competitor" },
  { key: "timing", label: "Timing — not now" },
  { key: "no_decision", label: "No decision made" },
  { key: "scope", label: "Scope not a fit" },
  { key: "unresponsive", label: "Stopped responding" },
  { key: "other", label: "Other" },
];

/** CRM-08 service catalog (ADDED). Prices are left empty — set them in Settings before quoting. */
export const SERVICE_CATALOG: {
  key: string;
  name: string;
  isRecurring?: boolean;
  recurringKind?: "hosting" | "domain" | "software_saas" | "contract";
  billingCycle?: "monthly" | "annual";
  templateKey?: string;
}[] = [
  { key: "ai_website_chatbot", name: "AI Website Chatbot", templateKey: "chatbot" },
  { key: "ai_whatsapp_chatbot", name: "AI WhatsApp Chatbot", templateKey: "chatbot" },
  { key: "erp_pos_crm", name: "ERP / POS / CRM system", templateKey: "erp" },
  { key: "ai_agents", name: "AI Agents (BIZny)", templateKey: "chatbot" },
  { key: "ecommerce", name: "E-Commerce website", templateKey: "website" },
  { key: "web_mobile_apps", name: "Web & Mobile Apps", templateKey: "website" },
  { key: "website", name: "Business website", templateKey: "website" },
  { key: "branding_marketing", name: "Branding & Digital Marketing", templateKey: "branding" },
  {
    key: "hosting_annual",
    name: "Website hosting (annual)",
    isRecurring: true,
    recurringKind: "hosting",
    billingCycle: "annual",
  },
  {
    key: "domain_annual",
    name: "Domain registration (annual)",
    isRecurring: true,
    recurringKind: "domain",
    billingCycle: "annual",
  },
  {
    key: "saas_subscription",
    name: "SaaS subscription (monthly)",
    isRecurring: true,
    recurringKind: "software_saas",
    billingCycle: "monthly",
  },
  {
    key: "amc",
    name: "Annual maintenance contract (AMC)",
    isRecurring: true,
    recurringKind: "contract",
    billingCycle: "annual",
  },
];

/** D-02 placeholders — NOT authoritative; Finance must verify with the accountant. */
export const TAX_RATES = [
  { key: "vat", name: "VAT (verify with accountant)", ratePct: "18", appliesTo: "sales" },
  { key: "sscl", name: "SSCL (verify with accountant)", ratePct: "2.5", appliesTo: "sales" },
  { key: "wht", name: "WHT (verify with accountant)", ratePct: "5", appliesTo: "purchase" },
  { key: "epf_employee", name: "EPF employee (verify with accountant)", ratePct: "8", appliesTo: "payroll" },
  { key: "epf_employer", name: "EPF employer (verify with accountant)", ratePct: "12", appliesTo: "payroll" },
  { key: "etf", name: "ETF (verify with accountant)", ratePct: "3", appliesTo: "payroll" },
];

/** D-03 APIT monthly brackets — PLACEHOLDER structure, verify every value with the accountant. */
export const APIT_BRACKETS = [
  { fromMonthly: "0", toMonthly: "150000", ratePct: "0" },
  { fromMonthly: "150000", toMonthly: "233333", ratePct: "6" },
  { fromMonthly: "233333", toMonthly: "275000", ratePct: "18" },
  { fromMonthly: "275000", toMonthly: "316667", ratePct: "24" },
  { fromMonthly: "316667", toMonthly: "358333", ratePct: "30" },
  { fromMonthly: "358333", toMonthly: null, ratePct: "36" },
];

export const LEAVE_TYPES = [
  { key: "annual", name: "Annual", yearlyEntitlement: "14", paid: true },
  { key: "casual", name: "Casual", yearlyEntitlement: "7", paid: true },
  { key: "medical", name: "Medical", yearlyEntitlement: "7", paid: true },
  { key: "no_pay", name: "No-pay", yearlyEntitlement: "0", paid: false },
];

type TemplateTask = { title: string; stage: string; offsetDays: number };
type TemplateMilestone = { name: string; stage: string; offsetDays: number; billable: boolean };

const STANDARD_TASKS: TemplateTask[] = [
  { title: "Confirm scope, requirements and timeline with the client", stage: "planning", offsetDays: 2 },
  { title: "Assign the team and responsibilities", stage: "planning", offsetDays: 3 },
  { title: "Get the scope signed off by the client", stage: "planning", offsetDays: 7 },
  { title: "Build / configure", stage: "execution", offsetDays: 21 },
  { title: "Internal QA", stage: "execution", offsetDays: 28 },
  { title: "Client feedback round and revisions", stage: "execution", offsetDays: 32 },
  { title: "Deploy, train the client and hand over", stage: "go_live", offsetDays: 40 },
];

/** OPS-09 templates per service (website, ERP, chatbot, branding). Default = website. */
export const PROJECT_TEMPLATES: {
  key: string;
  name: string;
  serviceKeys: string[];
  isDefault?: boolean;
  tasks: TemplateTask[];
  milestones: TemplateMilestone[];
}[] = [
  {
    key: "website",
    name: "Website / e-commerce / app",
    serviceKeys: ["website", "ecommerce", "web_mobile_apps"],
    isDefault: true,
    tasks: STANDARD_TASKS,
    milestones: [
      { name: "Scope signed off", stage: "planning", offsetDays: 7, billable: false },
      { name: "Design approved", stage: "execution", offsetDays: 18, billable: false },
      { name: "Go-live", stage: "go_live", offsetDays: 40, billable: true },
    ],
  },
  {
    key: "erp",
    name: "ERP / POS / CRM implementation",
    serviceKeys: ["erp_pos_crm"],
    tasks: [...STANDARD_TASKS, { title: "Data migration dry run", stage: "execution", offsetDays: 35 }],
    milestones: [
      { name: "Scope signed off", stage: "planning", offsetDays: 10, billable: false },
      { name: "UAT passed", stage: "execution", offsetDays: 45, billable: false },
      { name: "Go-live", stage: "go_live", offsetDays: 60, billable: true },
    ],
  },
  {
    key: "chatbot",
    name: "AI chatbot / agent",
    serviceKeys: ["ai_website_chatbot", "ai_whatsapp_chatbot", "ai_agents"],
    tasks: [
      { title: "Collect FAQs, knowledge sources and tone of voice", stage: "planning", offsetDays: 3 },
      { title: "Get the scope signed off by the client", stage: "planning", offsetDays: 5 },
      { title: "Configure and train the bot", stage: "execution", offsetDays: 12 },
      { title: "Internal QA with test conversations", stage: "execution", offsetDays: 15 },
      { title: "Go-live and hand over", stage: "go_live", offsetDays: 20 },
    ],
    milestones: [
      { name: "Scope signed off", stage: "planning", offsetDays: 5, billable: false },
      { name: "Go-live", stage: "go_live", offsetDays: 20, billable: true },
    ],
  },
  {
    key: "branding",
    name: "Branding campaign",
    serviceKeys: ["branding_marketing"],
    tasks: [
      { title: "Brief and brand discovery", stage: "planning", offsetDays: 3 },
      { title: "Get the brief signed off", stage: "planning", offsetDays: 5 },
      { title: "Concepts and revisions", stage: "execution", offsetDays: 15 },
      { title: "Deliver final assets and guidelines", stage: "go_live", offsetDays: 25 },
    ],
    milestones: [
      { name: "Brief signed off", stage: "planning", offsetDays: 5, billable: false },
      { name: "Final delivery", stage: "go_live", offsetDays: 25, billable: true },
    ],
  },
];

/** DOC-05 — the first three SOPs, seeded as templates (ADDED choice). */
export const SOP_TEMPLATES = [
  {
    title: "Lead handling",
    linkedProcessKey: "crm.lead",
    content:
      "1. Every new lead gets an owner automatically.\n2. Make first contact within 1 working day and log it.\n3. Qualify: need, budget, decision-maker, timeline.\n4. Every open opportunity always has a next action and a due date.\n5. Follow up a sent proposal within 3 working days.",
  },
  {
    title: "Renewal handling",
    linkedProcessKey: "renewals",
    content:
      "1. 90 days: review need and price.\n2. 60 days: confirm the budget (price increases need approval).\n3. 30 days: prepare payment.\n4. 7 days: urgent — pay or confirm auto-renew.\n5. After payment: upload the receipt; the next renewal date is set automatically.",
  },
  {
    title: "Month-end close",
    linkedProcessKey: "finance.month_close",
    content:
      "1. Attach every receipt.\n2. Reconcile bank and payments.\n3. Chase outstanding invoices.\n4. Review P&L and cash flow with the owner.\n5. Close the month — the period locks.",
  },
];

/** ADP-05 — the six blueprint risks. */
export const RISKS = [
  {
    key: "low_adoption",
    title: "Low adoption",
    symptoms: "Team keeps using chats, Keep and spreadsheets; records go stale.",
    mitigation: "Train the team, make the dashboard the weekly meeting agenda, track usage per user.",
  },
  {
    key: "tool_sprawl",
    title: "Tool sprawl",
    symptoms: "New tools appear without an owner; data scattered across apps.",
    mitigation:
      "Tool inventory: every tool needs owner, reason and system-of-record category; new tools need owner approval.",
  },
  {
    key: "dirty_data",
    title: "Dirty data",
    symptoms: "Duplicates, missing owners and next actions, wrong stages.",
    mitigation: "Required fields, duplicate detection, import wizard validation, monthly system-health review.",
  },
  {
    key: "over_automation",
    title: "Over-automation",
    symptoms: "Too many alerts; automations doing things nobody checks.",
    mitigation: "Automate reminders, not approvals; test each workflow; kill switch per rule.",
  },
  {
    key: "access_creep",
    title: "Access creep",
    symptoms: "People keep access they no longer need.",
    mitigation: "Least-privilege roles, quarterly access review, same-day offboarding.",
  },
  {
    key: "key_person",
    title: "Key-person risk",
    symptoms: "Only one person knows a process or holds a login.",
    mitigation: "Two admins, SOPs with owners, credential holders recorded in the vault reference.",
  },
];

/** Section 15 — the 16-week rollout plan (ADP-04). */
export const ROLLOUT_PHASES = [
  {
    key: "p1_blueprint",
    name: "1 Blueprint",
    weekStart: 1,
    weekEnd: 3,
    focus: "Data structure & processes",
    deliverables: ["Fields", "Statuses", "Owners", "Naming rules", "Approval rules", "SOP map"],
  },
  {
    key: "p6_renewals",
    name: "6 Renewals (quick win)",
    weekStart: 2,
    weekEnd: 6,
    focus: "Domains, hosting, software, contracts",
    deliverables: ["Renewal database", "Reminders", "Payment workflows", "Receipts"],
  },
  {
    key: "p2_core",
    name: "2 Core setup",
    weekStart: 3,
    weekEnd: 7,
    focus: "CRM + management + tasks",
    deliverables: ["Leads", "Pipeline", "Activities", "CEO dashboard", "Task/reminder framework"],
  },
  {
    key: "p3_finance",
    name: "3 Finance",
    weekStart: 6,
    weekEnd: 10,
    focus: "Billing, expenses, payments",
    deliverables: ["Invoices", "Collections", "Recurring expenses", "Payment calendar", "Finance dashboards"],
  },
  {
    key: "p4_operations",
    name: "4 Operations",
    weekStart: 8,
    weekEnd: 12,
    focus: "Projects & client lifecycle",
    deliverables: ["Onboarding", "Project templates", "Delivery stages", "After-sales"],
  },
  {
    key: "p7_automation",
    name: "7 Automation",
    weekStart: 9,
    weekEnd: 15,
    focus: "Triggers, alerts, escalation",
    deliverables: ["Triggers", "Alerts", "Recurring records", "Escalations", "Integrations"],
  },
  {
    key: "p5_hr_assets",
    name: "5 HR & assets",
    weekStart: 11,
    weekEnd: 14,
    focus: "People & company property",
    deliverables: ["Employee master", "Leave/payroll workflows", "Asset & warranty records"],
  },
  {
    key: "p8_reporting",
    name: "8 Reporting",
    weekStart: 13,
    weekEnd: 16,
    focus: "KPI dashboards & review pack",
    deliverables: ["KPI dashboards", "Monthly review pack", "Quarterly management review"],
  },
];

/** ADP-02 first 30 days + ADP-03 decide now / start this week / review at day 90. */
export const ADOPTION_ITEMS: { key: string; group: string; label: string }[] = [
  { key: "w1_system_owner", group: "week1", label: "Appoint a system owner" },
  { key: "w1_tool_inventory", group: "week1", label: "List every tool and where its data lives (tool inventory)" },
  { key: "w1_renewals_register", group: "week1", label: "Create the renewals register — domains first" },
  { key: "w1_2fa", group: "week1", label: "Enable 2FA on all accounts" },
  { key: "w2_pipeline", group: "week2", label: "Define pipeline stages and required fields" },
  { key: "w2_drive", group: "week2", label: "Set up the Drive structure and naming rules" },
  { key: "w2_access", group: "week2", label: "Agree roles and the access matrix" },
  { key: "w2_accounting", group: "week2", label: "Choose the accounting/payroll approach with the accountant" },
  { key: "w3_crm_import", group: "week3", label: "Configure the CRM and import a clean lead list" },
  { key: "w3_ceo_dashboard", group: "week3", label: "Build the CEO dashboard v1" },
  { key: "w3_move_tasks", group: "week3", label: "Move tasks from Keep / Google Tasks" },
  { key: "w3_first_sops", group: "week3", label: "Write the first three SOPs" },
  { key: "w4_train", group: "week4", label: "Train the team" },
  { key: "w4_go_live", group: "week4", label: "Go live on CRM + tasks" },
  { key: "w4_weekly_review", group: "week4", label: "Run the first weekly review from the dashboard" },
  { key: "w4_feedback", group: "week4", label: "Collect feedback and fix pain points" },
  { key: "w4_plan_finance", group: "week4", label: "Plan the Finance phase" },
  { key: "dn_system_owner", group: "decide_now", label: "Name the system owner" },
  { key: "dn_accounting", group: "decide_now", label: "Confirm the accounting/payroll approach" },
  { key: "dn_plan", group: "decide_now", label: "Approve the 16-week plan" },
  { key: "sw_renewals", group: "start_this_week", label: "Renewals register" },
  { key: "sw_2fa", group: "start_this_week", label: "2FA on all accounts" },
  { key: "sw_pipeline", group: "start_this_week", label: "Pipeline stages and fields" },
  { key: "r90_health", group: "review_day_90", label: "System-health KPIs" },
  { key: "r90_feedback", group: "review_day_90", label: "Team adoption feedback" },
  { key: "r90_roadmap", group: "review_day_90", label: "Adjust roadmap and targets" },
];

/** 7.8 system rules AUT-1..16, and AUT-17 (E-81) — thresholds editable, cannot be deleted, Owner can disable. */
export const AUTOMATION_RULES: {
  key: string;
  name: string;
  description: string;
  trigger: string;
  config: Record<string, number>;
}[] = [
  {
    key: "AUT-1",
    name: "New lead",
    description: "Assign sales owner › first-contact task › follow-up reminder › track outcome.",
    trigger: "lead.created",
    config: { firstContactWorkingDays: 1, escalateAfterWorkingHours: 4 },
  },
  {
    key: "AUT-2",
    name: "Meeting completed",
    description: "Prompt the organiser to log notes, next action and due date; remind if not logged in 1 working day.",
    trigger: "schedule:meetings",
    config: { promptAfterHours: 1, remindAfterWorkingDays: 1 },
  },
  {
    key: "AUT-3",
    name: "Proposal sent",
    description: "Follow-up task after 3 working days › escalate after 2 more › notify owner when overdue.",
    trigger: "proposal.sent",
    config: { followUpWorkingDays: 3, escalateAfterWorkingDays: 2 },
  },
  {
    key: "AUT-4",
    name: "Deal won",
    description: "Create client + onboarding project + invoice drafts + renewals + notifications (OPS-01).",
    trigger: "deal.won",
    config: {},
  },
  {
    key: "AUT-5",
    name: "Invoice due",
    description: "Reminders −3, 0, +7, +14, +30 days › collection task › +30 escalates to the Owner.",
    trigger: "schedule:invoices",
    config: { escalateAfterDays: 30 },
  },
  {
    key: "AUT-6",
    name: "Recurring expense due",
    description: "Generate the expense ahead of time › payment reminder › receipt capture › mark paid (human).",
    trigger: "schedule:recurring_expenses",
    config: { defaultLeadDays: 4 },
  },
  {
    key: "AUT-7",
    name: "Renewal approaching",
    description: "90/60/30/7-day reminders › budget review › payment (human) › receipt › next renewal date.",
    trigger: "schedule:renewals",
    config: {},
  },
  {
    key: "AUT-8",
    name: "Project milestone due",
    description: "Reminder › escalate if late › status update › management visibility.",
    trigger: "schedule:milestones",
    config: { escalateAfterWorkingDays: 3 },
  },
  {
    key: "AUT-9",
    name: "Task overdue > 7 days",
    description: "Escalate to the manager or Owner.",
    trigger: "schedule:tasks",
    config: { overdueDays: 7 },
  },
  {
    key: "AUT-10",
    name: "Approval pending",
    description: "Reminder after 2 working days, escalate after 5.",
    trigger: "schedule:approvals",
    config: { reminderWorkingDays: 2, escalateWorkingDays: 5 },
  },
  {
    key: "AUT-11",
    name: "Health check due",
    description: "Task to the account manager at go-live + 30 days and quarterly.",
    trigger: "schedule:health_checks",
    config: { firstAfterDays: 30 },
  },
  {
    key: "AUT-12",
    name: "Employee exit date set",
    description: "Start the offboarding checklist.",
    trigger: "employee.exit_set",
    config: {},
  },
  {
    key: "AUT-13",
    name: "Quarter start",
    description: "Subscription audit, access review, Drive clean-up, management review prep.",
    trigger: "schedule:quarter",
    config: {},
  },
  {
    key: "AUT-14",
    name: "Month end",
    description: "Month-close checklist and the monthly review pack.",
    trigger: "schedule:month_end",
    config: {},
  },
  {
    key: "AUT-15",
    name: "Proposal validity expired",
    description: "Status Expired + task to the owner: renew or close.",
    trigger: "schedule:proposals",
    config: {},
  },
  {
    key: "AUT-16",
    name: "Restore test due",
    description: "Every 6 months: task to admins to test a backup restore.",
    trigger: "schedule:restore_test",
    config: { everyMonths: 6 },
  },
  {
    key: "AUT-17",
    name: "Payment confirmed: commission",
    description:
      "Advance paid, and whole sale paid: commission entries for the salesperson, management (OR) and operation, waiting for approval (E-81).",
    trigger: "payment.recorded",
    config: {},
  },
];

export async function seedModules(db: PrismaClient): Promise<void> {
  for (const [i, c] of EXPENSE_CATEGORIES.entries()) {
    await db.expenseCategory.upsert({
      where: { key: c.key },
      create: { ...c, isDirect: c.isDirect ?? false, sortOrder: i },
      update: {},
    });
  }
  for (const [i, s] of LEAD_SOURCES.entries())
    await db.leadSource.upsert({ where: { key: s.key }, create: { ...s, sortOrder: i }, update: { group: s.group } });
  for (const [i, r] of LOST_REASONS.entries())
    await db.lostReason.upsert({ where: { key: r.key }, create: { ...r, sortOrder: i }, update: {} });
  for (const [i, s] of SERVICE_CATALOG.entries())
    await db.serviceCatalogItem.upsert({ where: { key: s.key }, create: { ...s, sortOrder: i }, update: {} });
  for (const t of TAX_RATES) {
    await db.taxRate.upsert({
      where: { key: t.key },
      create: { ...t, verified: false, effectiveFrom: new Date("2026-01-01T00:00:00Z") },
      update: {},
    });
  }
  if ((await db.apitBracket.count()) === 0) {
    await db.apitBracket.createMany({ data: APIT_BRACKETS.map((b, i) => ({ ...b, verified: false, sortOrder: i })) });
  }
  for (const l of LEAVE_TYPES) await db.leaveType.upsert({ where: { key: l.key }, create: l, update: {} });
  for (const t of PROJECT_TEMPLATES) {
    await db.projectTemplate.upsert({
      where: { key: t.key },
      create: { ...t, isDefault: t.isDefault ?? false },
      update: {},
    });
  }
  for (const r of RISKS) await db.risk.upsert({ where: { key: r.key }, create: r, update: {} });
  for (const [i, p] of ROLLOUT_PHASES.entries()) {
    const { deliverables, ...phase } = p;
    const existing = await db.rolloutPhase.findUnique({ where: { key: p.key } });
    if (!existing) {
      await db.rolloutPhase.create({
        data: { ...phase, sortOrder: i, deliverables: { create: deliverables.map((label) => ({ label })) } },
      });
    }
  }
  for (const [i, a] of ADOPTION_ITEMS.entries())
    await db.adoptionChecklistItem.upsert({ where: { key: a.key }, create: { ...a, sortOrder: i }, update: {} });
  for (const r of AUTOMATION_RULES) {
    await db.automationRule.upsert({
      where: { key: r.key },
      create: { ...r, isSystem: true, enabled: true },
      update: {},
    });
  }
}

/** SOP templates need an owner — seeded with the first active Owner once one exists. */
export async function seedSopTemplates(db: PrismaClient): Promise<number> {
  if ((await db.sop.count()) > 0) return 0;
  const owner = await db.user.findFirst({
    where: { status: "active", roles: { some: { role: { key: "owner" } } } },
    orderBy: { createdAt: "asc" },
  });
  if (!owner) return 0;
  const yearAhead = new Date();
  yearAhead.setUTCFullYear(yearAhead.getUTCFullYear() + 1);
  await db.sop.createMany({
    data: SOP_TEMPLATES.map((s) => ({
      ...s,
      ownerId: owner.id,
      reviewDueAt: new Date(yearAhead.toISOString().slice(0, 10) + "T00:00:00Z"),
      status: "draft",
    })),
  });
  return SOP_TEMPLATES.length;
}
