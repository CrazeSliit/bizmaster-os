/**
 * Module registry — the single source for navigation, route shells and the
 * module → milestone plan (BUILD_PROMPT.md Section 2 and Section 15).
 *
 * Every route listed in Section 2 has exactly one entry here, and every entry
 * has a page under src/app/(app). tests/unit/modules.test.ts enforces both.
 */

import type { Area } from "@/server/policies/matrix";

export type ModuleAccent = "management" | "crm" | "finance" | "operations" | "hr" | "renewals" | "brand";

export type IconName =
  | "home"
  | "gauge"
  | "list-checks"
  | "target"
  | "scale"
  | "stamp"
  | "handshake"
  | "user-plus"
  | "building"
  | "contact"
  | "kanban"
  | "file-text"
  | "phone-call"
  | "briefcase"
  | "users"
  | "folder-kanban"
  | "life-buoy"
  | "heart-pulse"
  | "wallet"
  | "receipt"
  | "banknote"
  | "credit-card"
  | "repeat"
  | "trending-up"
  | "calendar-check"
  | "refresh-cw"
  | "id-card"
  | "calendar-days"
  | "clock"
  | "landmark"
  | "user-search"
  | "laptop"
  | "truck"
  | "folder-open"
  | "book-open"
  | "bar-chart"
  | "presentation"
  | "rocket"
  | "map"
  | "activity"
  | "alert-triangle"
  | "zap"
  | "network"
  | "settings"
  | "shield"
  | "user-cog"
  | "key"
  | "scroll-text"
  | "route"
  | "bell"
  | "trophy";

/** Build milestones from Section 15. */
export type Milestone = "M1" | "M2" | "M3" | "M4" | "M5" | "M6" | "M7" | "M8" | "M9" | "M10";

export const MILESTONES: Record<Milestone, string> = {
  M1: "Foundation",
  M2: "Renewals quick win",
  M3: "Command Centre + CRM",
  M4: "Finance",
  M5: "Operations",
  M6: "Automation engine UI",
  M7: "HR, Assets, Vendors",
  M8: "Documents",
  M9: "Dashboards & reviews",
  M10: "Adoption, security hardening & launch",
};

export interface RouteDef {
  /** Unique key, e.g. "crm.leads". */
  key: string;
  href: string;
  label: string;
  icon: IconName;
  /** Milestone that builds this screen. */
  milestone: Milestone;
  /** Requirement IDs delivered on this screen (Section 7 / 11). */
  requirements: string[];
  /** One line on what the screen is for. */
  purpose: string;
  /** Empty-state copy — always names the next action (P-2, Section 4.2). */
  emptyState: { title: string; nextAction: string };
  /**
   * Route-level access (11.1/11.2). Default: the module's area at "limited".
   * `everyone`: every signed-in user may open it — content is scoped to their own
   * records (own tasks, own leave, own payslips, own assets — 11.2 self-service).
   */
  access?: RouteAccess;
  /** E-90: left out of the sidebar; the page still opens from links and search. */
  hideInNav?: boolean;
}

export interface RouteAccess {
  area?: Area;
  min?: "limited" | "full";
  everyone?: boolean;
  ownerOnly?: boolean;
}

export interface ModuleDef {
  key: string;
  label: string;
  /** Blueprint chapter, e.g. "Ch.03". */
  chapter: string;
  accent: ModuleAccent;
  icon: IconName;
  group: "run" | "insight" | "system";
  /** Access-matrix area that governs this module (11.1; E-15 for the ADDED areas). */
  area: Area;
  routes: RouteDef[];
}

export const MODULES: ModuleDef[] = [
  {
    key: "command",
    label: "Command Centre",
    chapter: "Ch.02",
    accent: "management",
    icon: "gauge",
    group: "run",
    area: "mgmt",
    routes: [
      {
        key: "command.home",
        access: { everyone: true },
        href: "/command",
        label: "Command Centre",
        icon: "gauge",
        milestone: "M3",
        requirements: ["MGT-06", "MGT-07", "MGT-11"],
        purpose: "The owner's Today / This week / This month view; every other user lands on their own My Day.",
        emptyState: {
          title: "Nothing needs your attention yet.",
          nextAction: "Create your first task with an owner, next action and due date.",
        },
      },
      {
        key: "command.tasks",
        access: { everyone: true },
        href: "/tasks",
        label: "Tasks",
        icon: "list-checks",
        milestone: "M3",
        requirements: ["MGT-01", "MGT-02", "MGT-08", "MGT-09", "MGT-10"],
        purpose:
          "Daily, weekly, monthly, strategic and delegated tasks and reminders — replaces Keep and Google Tasks.",
        emptyState: {
          title: "No open tasks.",
          nextAction: "Add a task, or import your Google Tasks and Keep notes as drafts.",
        },
      },
      {
        key: "command.goals",
        href: "/goals",
        label: "Goals",
        icon: "target",
        milestone: "M3",
        requirements: ["MGT-03"],
        purpose: "Monthly, quarterly and annual goals, auto-updated from KPI snapshots.",
        emptyState: {
          title: "No goals set for this period.",
          nextAction: "Set your first quarterly revenue goal and link it to a KPI.",
        },
      },
      {
        key: "command.decisions",
        href: "/decisions",
        label: "Decisions",
        icon: "scale",
        milestone: "M3",
        requirements: ["MGT-04"],
        purpose: "Register of important management decisions with context, options, rationale and review date.",
        emptyState: {
          title: "No decisions recorded.",
          nextAction: "Record a pending decision with its options and a review date.",
        },
      },
      {
        key: "command.approvals",
        access: { everyone: true },
        href: "/approvals",
        label: "Approvals",
        icon: "stamp",
        milestone: "M1",
        requirements: ["5.6", "P-4"],
        purpose: "Every approval request across modules — money, salary and contract approvals need a 2FA step-up.",
        emptyState: {
          title: "No approvals waiting.",
          nextAction: "Approval requests from expenses, discounts and payroll will arrive here.",
        },
      },
      {
        key: "command.ranking",
        access: { everyone: true },
        href: "/ranking",
        label: "Sales ranking",
        icon: "trophy",
        milestone: "M3",
        requirements: ["E-75"],
        purpose: "Who sells best: won deals whose advance the client has paid, for everyone to see.",
        emptyState: {
          title: "No salespeople yet.",
          nextAction: "Invite the sales team in Admin > Users and give them the Sales role.",
        },
      },
    ],
  },
  {
    key: "crm",
    label: "CRM",
    chapter: "Ch.03",
    accent: "crm",
    icon: "handshake",
    group: "run",
    area: "crm",
    routes: [
      {
        key: "crm.pipeline",
        href: "/crm",
        label: "Pipeline",
        icon: "kanban",
        milestone: "M3",
        requirements: ["CRM-06", "CRM-07", "CRM-EXIT"],
        purpose: "Kanban of the 8 canonical stages; every move runs the stage exit criteria on the server.",
        emptyState: {
          title: "No open projects.",
          nextAction: "Add your first lead.",
        },
      },
      {
        key: "crm.leads",
        href: "/crm/leads",
        label: "Leads",
        icon: "user-plus",
        milestone: "M3",
        requirements: ["CRM-01", "CRM-10", "CRM-11"],
        purpose: "Inbound and manual leads, auto-assigned, checked for duplicates, contacted within 1 working day.",
        emptyState: {
          title: "No new leads.",
          nextAction: "Add a lead or connect the website contact form.",
        },
        // Limited CRM (Admin/Ops, Finance) reads companies, contacts and won deals only (11.2).
        access: { area: "crm", min: "full" },
      },
      {
        key: "crm.companies",
        href: "/crm/companies",
        label: "Companies",
        // E-90 (owner's request): not in the sidebar; opportunities, invoices and search still link here.
        hideInNav: true,
        icon: "building",
        milestone: "M3",
        requirements: ["CRM-01", "SOR-1"],
        purpose: "Every company once, linked to its Drive client folder and full activity timeline.",
        emptyState: {
          title: "No companies yet.",
          nextAction: "Companies are created when you add or qualify a lead.",
        },
      },
      {
        key: "crm.contacts",
        href: "/crm/contacts",
        label: "Contacts",
        icon: "contact",
        milestone: "M3",
        requirements: ["CRM-01", "CRM-12"],
        purpose: "People at each company, decision-makers flagged, consent recorded (PDPA).",
        emptyState: {
          title: "No contacts yet.",
          nextAction: "Add the decision-maker for your first company.",
        },
      },
      {
        key: "crm.opportunities",
        href: "/crm/opportunities",
        label: "Projects",
        icon: "briefcase",
        milestone: "M3",
        requirements: ["CRM-02", "CRM-13", "CRM-14"],
        purpose: "List view of the pipeline with filters by owner, unit, source and value.",
        emptyState: {
          title: "No open projects.",
          nextAction: "Qualify a lead to open its first project.",
        },
      },
      {
        key: "crm.activities",
        href: "/crm/activities",
        label: "Activities",
        icon: "phone-call",
        milestone: "M3",
        requirements: ["CRM-03", "CRM-12"],
        purpose: "Calls, meetings, visits, emails and WhatsApp — each with its next action and follow-up date.",
        emptyState: {
          title: "No activities logged.",
          nextAction: "Log your first call with its outcome and next follow-up date.",
        },
      },
      {
        key: "crm.proposals",
        href: "/crm/proposals",
        label: "Proposals",
        icon: "file-text",
        milestone: "M3",
        requirements: ["CRM-04", "CRM-08", "CRM-09"],
        purpose: "Versioned, branded proposals from the service catalog, saved to Drive with the naming convention.",
        emptyState: {
          title: "No proposals yet.",
          nextAction: "Build a proposal from a qualified project.",
        },
        // Limited CRM (Admin/Ops, Finance) reads companies, contacts and won deals only (11.2).
        access: { area: "crm", min: "full" },
      },
    ],
  },
  {
    key: "ops",
    label: "Operations",
    chapter: "Ch.04",
    accent: "operations",
    icon: "folder-kanban",
    group: "run",
    area: "projects",
    routes: [
      {
        key: "ops.home",
        href: "/ops",
        label: "Operations",
        icon: "folder-kanban",
        milestone: "M5",
        requirements: ["OPS-10"],
        purpose: "Delivery overview and workload per person per week.",
        emptyState: {
          title: "No active projects.",
          nextAction: "Projects are created automatically when a deal is won.",
        },
      },
      {
        key: "ops.clients",
        href: "/ops/clients",
        label: "Clients",
        icon: "users",
        milestone: "M5",
        requirements: ["OPS-01", "OPS-02", "OPS-06"],
        purpose: "Clients from onboarding to renewal, with health score and account manager.",
        emptyState: {
          title: "No clients yet.",
          nextAction: "Win your first deal — the client record is created for you.",
        },
      },
      {
        key: "ops.projects",
        href: "/ops/projects",
        label: "Delivery",
        icon: "folder-kanban",
        milestone: "M5",
        requirements: ["OPS-03", "OPS-04", "OPS-05", "OPS-07", "OPS-09"],
        purpose: "Delivery stages with a definition of done, milestones and the handover pack.",
        emptyState: {
          title: "Nothing in delivery yet.",
          nextAction: "Delivery starts from the onboarding template when a deal is won.",
        },
      },
      {
        key: "ops.support",
        href: "/ops/support",
        label: "Support",
        icon: "life-buoy",
        milestone: "M5",
        requirements: ["OPS-08"],
        purpose: "Support tickets with priority-based SLAs and escalation.",
        emptyState: {
          title: "No open tickets.",
          nextAction: "Log a client issue as a ticket so its SLA starts.",
        },
      },
      {
        key: "ops.health",
        href: "/ops/health-checks",
        label: "Health checks",
        icon: "heart-pulse",
        milestone: "M5",
        requirements: ["OPS-06"],
        purpose: "Go-live + 30 days and quarterly client reviews that feed upsell and churn insight.",
        emptyState: {
          title: "No health checks due.",
          nextAction: "Checks are scheduled automatically 30 days after go-live.",
        },
      },
    ],
  },
  {
    key: "finance",
    label: "Finance",
    chapter: "Ch.05",
    accent: "finance",
    icon: "wallet",
    group: "run",
    area: "finance",
    routes: [
      {
        key: "finance.home",
        href: "/finance",
        label: "Finance",
        icon: "wallet",
        milestone: "M4",
        requirements: ["FIN-01", "FIN-13"],
        purpose: "Revenue, collections, customer balances and aging at a glance.",
        emptyState: {
          title: "No financial activity yet.",
          nextAction: "Approve your first invoice draft from a won deal.",
        },
      },
      {
        key: "finance.invoices",
        href: "/finance/invoices",
        label: "Invoices",
        icon: "receipt",
        milestone: "M4",
        requirements: ["FIN-02", "FIN-03", "FIN-04", "FIN-06"],
        purpose: "Invoice-to-cash: draft → approved → sent → paid, with gap-free numbering and credit notes.",
        emptyState: {
          title: "No invoices.",
          nextAction: "Invoice drafts appear here when a deal is won.",
        },
        // Limited Finance (Admin/Ops) sees recurring expenses and renewals only (DSH-S2).
        access: { area: "finance", min: "full" },
      },
      {
        key: "finance.payments",
        href: "/finance/payments",
        label: "Payments",
        icon: "banknote",
        milestone: "M4",
        requirements: ["FIN-05", "FIN-12"],
        purpose: "Payments recorded by Finance only — never automated — and reconciled against the bank.",
        emptyState: {
          title: "No payments recorded.",
          nextAction: "Record a payment against a sent invoice.",
        },
        // Limited Finance (Admin/Ops) sees recurring expenses and renewals only (DSH-S2).
        access: { area: "finance", min: "full" },
      },
      {
        key: "finance.expenses",
        href: "/finance/expenses",
        label: "Expenses",
        icon: "credit-card",
        milestone: "M4",
        requirements: ["FIN-07", "FIN-08", "FIN-09", "FIN-15"],
        purpose: "Every expense with category, vendor, receipt, responsible person and approval.",
        emptyState: {
          title: "No expenses recorded.",
          nextAction: "Record an expense and attach its receipt.",
        },
      },
      {
        key: "finance.recurring",
        href: "/finance/recurring",
        label: "Recurring",
        icon: "repeat",
        milestone: "M4",
        requirements: ["FIN-07", "SOR-5"],
        purpose: "Rent, internet, software and other monthly commitments with due-date reminders.",
        emptyState: {
          title: "No recurring expenses.",
          nextAction: "Add your monthly rent and internet as recurring expenses.",
        },
      },
      {
        key: "finance.cashflow",
        href: "/finance/cash-flow",
        label: "Cash flow",
        icon: "trending-up",
        milestone: "M4",
        requirements: ["FIN-10"],
        purpose: "Upcoming payments, expected receipts and a 13-week forecast.",
        emptyState: {
          title: "No cash position recorded.",
          nextAction: "Enter your bank balances to start the forecast.",
        },
        // Limited Finance (Admin/Ops) sees recurring expenses and renewals only (DSH-S2).
        access: { area: "finance", min: "full" },
      },
      {
        key: "finance.close",
        href: "/finance/month-close",
        label: "Month close",
        icon: "calendar-check",
        milestone: "M4",
        requirements: ["FIN-11", "FIN-14"],
        purpose: "Month-end checklist that locks the period once receipts, reconciliation and review are done.",
        emptyState: {
          title: "No periods closed yet.",
          nextAction: "Start the close for last month.",
        },
        // Limited Finance (Admin/Ops) sees recurring expenses and renewals only (DSH-S2).
        access: { area: "finance", min: "full" },
      },
    ],
  },
  {
    key: "renewals",
    label: "Renewals",
    chapter: "Ch.06",
    accent: "renewals",
    icon: "refresh-cw",
    group: "run",
    area: "renewals",
    routes: [
      {
        key: "renewals.home",
        href: "/renewals",
        label: "Renewals",
        icon: "refresh-cw",
        milestone: "M2",
        requirements: ["REN-01", "REN-02", "REN-03", "REN-04", "REN-05", "REN-06", "REN-07", "REN-08", "REN-09"],
        purpose:
          "Domains, hosting, software, contracts and warranties — reminders at 90 / 60 / 30 / 7 days, payment stays human.",
        emptyState: {
          title: "The renewals register is empty.",
          nextAction: "Create the register — start with your domains.",
        },
      },
    ],
  },
  {
    key: "hr",
    label: "People",
    chapter: "Ch.07",
    accent: "hr",
    icon: "id-card",
    group: "run",
    area: "hr",
    routes: [
      {
        key: "hr.home",
        href: "/hr",
        label: "People",
        icon: "id-card",
        milestone: "M7",
        requirements: ["HR-01", "HR-02"],
        purpose: "Employee lifecycle from recruit to exit. Restricted to HR and the owner.",
        emptyState: {
          title: "No employees recorded.",
          nextAction: "Add your first employee record.",
        },
      },
      {
        key: "hr.employees",
        href: "/hr/employees",
        label: "Employees",
        icon: "users",
        milestone: "M7",
        requirements: ["HR-01", "HR-04", "HR-10"],
        purpose: "Employee master with encrypted personal fields, onboarding and offboarding checklists.",
        emptyState: {
          title: "No employees recorded.",
          nextAction: "Add an employee to start their onboarding checklist.",
        },
      },
      {
        key: "hr.leave",
        access: { everyone: true },
        href: "/hr/leave",
        label: "Leave",
        icon: "calendar-days",
        milestone: "M7",
        requirements: ["HR-05"],
        purpose: "Leave types, balances, half-days and manager approval; holidays excluded from counts.",
        emptyState: {
          title: "No leave requests.",
          nextAction: "Set up leave types and yearly entitlements.",
        },
      },
      {
        key: "hr.attendance",
        href: "/hr/attendance",
        label: "Attendance",
        icon: "clock",
        milestone: "M7",
        requirements: ["HR-06"],
        purpose: "Manual or device-CSV attendance with late and absent flags.",
        emptyState: {
          title: "No attendance imported.",
          nextAction: "Import this month's attendance CSV.",
        },
      },
      {
        key: "hr.payroll",
        access: { everyone: true },
        href: "/hr/payroll",
        label: "Payroll",
        icon: "landmark",
        milestone: "M7",
        requirements: ["HR-07", "HR-08", "SOR-7"],
        purpose: "Monthly payroll with statutory deductions, owner approval and payslips.",
        emptyState: {
          title: "No payroll runs.",
          nextAction: "Validate rates with your accountant before the first live run.",
        },
      },
      {
        key: "hr.recruitment",
        href: "/hr/recruitment",
        label: "Recruitment",
        icon: "user-search",
        milestone: "M7",
        requirements: ["HR-03", "HR-09"],
        purpose: "Open roles and candidates; offers need owner approval.",
        emptyState: {
          title: "No open roles.",
          nextAction: "Open a role to start tracking candidates.",
        },
      },
    ],
  },
  {
    key: "assets",
    label: "Assets",
    chapter: "Ch.07",
    accent: "hr",
    icon: "laptop",
    group: "run",
    area: "assets",
    routes: [
      {
        key: "assets.home",
        access: { everyone: true },
        href: "/assets",
        label: "Assets",
        icon: "laptop",
        milestone: "M7",
        requirements: ["AST-01", "AST-02", "SOR-10"],
        purpose: "Laptops, phones and equipment with assigned user, warranty expiry and history.",
        emptyState: {
          title: "No assets registered.",
          nextAction: "Register your first laptop with its assigned user and warranty date.",
        },
      },
    ],
  },
  {
    key: "vendors",
    label: "Vendors",
    chapter: "Ch.07",
    accent: "hr",
    icon: "truck",
    group: "run",
    area: "vendors",
    routes: [
      {
        key: "vendors.home",
        href: "/vendors",
        label: "Vendors",
        icon: "truck",
        milestone: "M7",
        requirements: ["VEN-01"],
        purpose: "Vendor profiles, contracts, payment terms and ratings. New vendors need owner approval.",
        emptyState: {
          title: "No vendors recorded.",
          nextAction: "Add a vendor you pay every month.",
        },
      },
    ],
  },
  {
    key: "docs",
    label: "Documents",
    chapter: "Ch.08",
    accent: "brand",
    icon: "folder-open",
    group: "run",
    area: "docs",
    routes: [
      {
        key: "docs.home",
        href: "/docs",
        label: "Documents",
        icon: "folder-open",
        milestone: "M8",
        requirements: ["DOC-01", "DOC-02", "DOC-03", "DOC-04", "DOC-06", "SOR-8"],
        purpose: "Drive-backed library: 12-folder structure, naming convention, links — never duplicate files.",
        emptyState: {
          title: "Drive is not provisioned yet.",
          nextAction: "Provision the 12-folder shared drive structure.",
        },
      },
      {
        key: "docs.sops",
        href: "/docs/sops",
        label: "SOPs",
        icon: "book-open",
        milestone: "M8",
        requirements: ["DOC-05"],
        purpose: "SOP library with owners, versions and yearly review dates.",
        emptyState: {
          title: "No SOPs yet.",
          nextAction: "Write the first three: Lead handling, Renewal handling, Month-end close.",
        },
      },
    ],
  },
  {
    key: "dashboards",
    label: "Dashboards",
    chapter: "Ch.10",
    accent: "brand",
    icon: "bar-chart",
    group: "insight",
    area: "insight",
    routes: [
      {
        key: "dashboards.home",
        href: "/dashboards",
        label: "Dashboards",
        icon: "bar-chart",
        milestone: "M9",
        requirements: ["MGT-05", "7.9"],
        purpose: "Sales, Finance, Operations, Customers, HR and Renewals dashboards with drill-down.",
        emptyState: {
          title: "Not enough data for dashboards yet.",
          nextAction: "Run the business in the system for a few weeks first — process before dashboards.",
        },
      },
      {
        key: "reviews.home",
        href: "/reviews",
        label: "Review packs",
        icon: "presentation",
        milestone: "M9",
        requirements: ["7.9"],
        purpose: "Daily, weekly, monthly and quarterly management review packs.",
        emptyState: {
          title: "No review packs generated.",
          nextAction: "Close a month to generate its review pack.",
        },
      },
    ],
  },
  {
    key: "adoption",
    label: "Adoption",
    chapter: "★ · Ch.12–14",
    accent: "brand",
    icon: "rocket",
    group: "system",
    area: "adoption",
    routes: [
      {
        key: "adoption.home",
        href: "/adoption",
        label: "Setup & adoption",
        icon: "rocket",
        milestone: "M10",
        requirements: ["ADP-01", "ADP-02", "ADP-03", "ADP-06", "ADP-07", "ADP-08"],
        purpose: "Maturity path, first-30-days checklist and the 90-day success measures.",
        emptyState: {
          title: "You are at maturity level 1 — memory-based.",
          nextAction: "Appoint a system owner and list every tool you use today.",
        },
      },
      {
        key: "adoption.roadmap",
        href: "/adoption/roadmap",
        label: "Rollout tracker",
        icon: "map",
        milestone: "M10",
        requirements: ["ADP-04"],
        purpose: "The 16-week rollout plan with deliverables per phase.",
        emptyState: {
          title: "The rollout plan is not started.",
          nextAction: "Approve the 16-week plan to start Phase 1.",
        },
      },
      {
        key: "adoption.health",
        href: "/adoption/health",
        label: "System health",
        icon: "activity",
        milestone: "M9",
        requirements: ["7.9", "CRM-S15"],
        purpose: "The five system-health KPIs reviewed monthly.",
        emptyState: {
          title: "No health data yet.",
          nextAction: "Health KPIs start once the CRM and tasks are live.",
        },
      },
      {
        key: "adoption.risks",
        href: "/adoption/risks",
        label: "Risks",
        icon: "alert-triangle",
        milestone: "M10",
        requirements: ["ADP-05"],
        purpose: "Low adoption, tool sprawl, dirty data, over-automation, access creep, key-person risk.",
        emptyState: {
          title: "No risks recorded.",
          nextAction: "Assign an owner to each of the six seeded risks.",
        },
      },
    ],
  },
  {
    key: "settings",
    label: "Settings",
    chapter: "Ch.01 · Ch.09",
    accent: "brand",
    icon: "settings",
    group: "system",
    area: "admin",
    routes: [
      {
        key: "settings.home",
        href: "/settings",
        label: "Settings",
        icon: "settings",
        milestone: "M1",
        requirements: ["1.4", "5.4", "5.5"],
        purpose: "Approval rules, working week, holidays, numbering and tax tables.",
        emptyState: {
          title: "Default settings are in use.",
          nextAction: "Review the approval thresholds and working week.",
        },
      },
      {
        key: "settings.systemMap",
        access: { everyone: true },
        href: "/settings/system-map",
        label: "System of record",
        icon: "network",
        milestone: "M1",
        requirements: ["SOR-1", "SOR-10", "P-1"],
        purpose: "Where each kind of information lives, who owns it and the rule that keeps it there.",
        emptyState: {
          title: "The system-of-record map is generated from configuration.",
          nextAction: "Link to the existing record instead of retyping it in another module.",
        },
      },
      {
        key: "settings.automations",
        href: "/settings/automations",
        label: "Automations",
        icon: "zap",
        milestone: "M6",
        requirements: ["AUT-1", "AUT-16", "AUT-E1", "AUT-E6"],
        purpose: "Rules that create reminders and tasks — never payments, approvals or salary changes.",
        emptyState: {
          title: "No automation rules enabled.",
          nextAction: "Test each system rule in test mode before enabling it.",
        },
      },
    ],
  },
  {
    key: "admin",
    label: "Admin",
    chapter: "Ch.11",
    accent: "brand",
    icon: "shield",
    group: "system",
    area: "admin",
    routes: [
      {
        key: "admin.home",
        href: "/admin",
        label: "Admin",
        icon: "shield",
        milestone: "M1",
        requirements: ["11.3", "11.4"],
        purpose: "Users, roles, security and audit — Owner and Admin only.",
        emptyState: {
          title: "Only one admin is configured.",
          nextAction: "Add a second admin so there is no single point of failure.",
        },
      },
      {
        key: "admin.users",
        href: "/admin/users",
        label: "Users",
        icon: "user-cog",
        milestone: "M1",
        requirements: ["11.4", "SEC-S1", "SEC-S2"],
        purpose: "Individual logins with mandatory 2FA — no shared accounts.",
        emptyState: {
          title: "No users invited.",
          nextAction: "Invite your team with their Google Workspace accounts.",
        },
      },
      {
        key: "admin.roles",
        href: "/admin/roles",
        label: "Roles & access",
        icon: "key",
        milestone: "M1",
        requirements: ["11.1", "11.2", "P-5", "SEC-S3", "SEC-S4"],
        purpose: "The access matrix: Owner, Admin/Ops, Sales, Finance, HR and Project team.",
        emptyState: {
          title: "The default access matrix is in use.",
          nextAction: "Review the matrix with the owner before inviting the team.",
        },
      },
      {
        key: "admin.audit",
        href: "/admin/audit",
        label: "Audit log",
        icon: "scroll-text",
        milestone: "M1",
        requirements: ["5.8", "SEC-S5"],
        purpose: "Immutable record of every create, change, approval, login, export and permission change.",
        emptyState: {
          title: "No audit entries yet.",
          nextAction: "Entries appear as soon as people sign in and work.",
        },
      },
    ],
  },
];

/**
 * Routes not shown in the sidebar (reached from a record).
 * /lifecycle/[clientId] — Section 2 Ch.14, OPS-11.
 */
export const HIDDEN_ROUTES: RouteDef[] = [
  {
    key: "lifecycle.client",
    href: "/lifecycle/[clientId]",
    label: "Client lifecycle",
    icon: "route",
    milestone: "M5",
    requirements: ["OPS-11"],
    access: { area: "projects" },
    purpose: "One client's journey across the 13 stages, from lead to renewal and back to a new sale.",
    emptyState: {
      title: "This client's lifecycle has no recorded stages yet.",
      nextAction: "Open the lifecycle from a client record.",
    },
  },
  {
    key: "renewals.detail",
    href: "/renewals/[id]",
    label: "Renewal",
    icon: "refresh-cw",
    milestone: "M2",
    requirements: ["REN-02", "REN-03", "REN-07", "P-4"],
    purpose: "One renewal: protection checks, the 90→paid workflow, tasks, approvals and history.",
    emptyState: {
      title: "This renewal has no history yet.",
      nextAction: "Record the 90-day review when its reminder arrives.",
    },
    access: { area: "renewals" },
  },
  {
    key: "crm.opportunity",
    href: "/crm/opportunities/[id]",
    label: "Project",
    icon: "briefcase",
    milestone: "M3",
    requirements: ["CRM-02", "CRM-03", "CRM-05", "CRM-EXIT", "CRM-S14", "C-5"],
    purpose: "One project: qualification, exit criteria, activities, proposals, and the won/lost outcome.",
    emptyState: { title: "No activity on this project yet.", nextAction: "Log the first contact." },
    access: { area: "crm" },
  },
  {
    key: "crm.company",
    href: "/crm/companies/[id]",
    label: "Company",
    icon: "building",
    milestone: "M3",
    requirements: ["CRM-01", "CRM-11", "CRM-12", "SOR-1"],
    purpose: "One company: contacts with consent, projects and the full timeline.",
    emptyState: {
      title: "Nothing has happened with this company yet.",
      nextAction: "Log an activity or add a lead for it.",
    },
    access: { area: "crm" },
  },
  {
    key: "crm.proposal",
    href: "/crm/proposals/[id]",
    label: "Proposal",
    icon: "file-text",
    milestone: "M3",
    requirements: ["CRM-04", "CRM-08", "CRM-09", "DOC-02"],
    purpose: "One proposal version: lines, discount approval, branded PDF, client decision and revisions.",
    emptyState: { title: "This proposal has no lines yet.", nextAction: "Add lines from the service catalog." },
    access: { area: "crm", min: "full" },
  },
  {
    key: "finance.invoice",
    href: "/finance/invoices/[id]",
    label: "Invoice",
    icon: "receipt",
    milestone: "M4",
    requirements: ["FIN-02", "FIN-03", "FIN-04", "FIN-05", "FIN-06", "FIN-S6"],
    purpose: "One invoice: lines, approval and sending, payments, credit notes, reminders and history.",
    emptyState: { title: "No payments on this invoice yet.", nextAction: "Record the payment when it arrives." },
    access: { area: "finance", min: "full" },
  },
  {
    key: "ops.project",
    href: "/ops/projects/[id]",
    label: "Delivery project",
    icon: "folder-kanban",
    milestone: "M5",
    requirements: ["OPS-03", "OPS-04", "OPS-05", "OPS-07", "OPS-S3", "OPS-S4", "OPS-S5", "OPS-S11"],
    purpose:
      "One delivery project: its stage and definition of done, milestones, handover pack, team, tickets and lessons.",
    emptyState: {
      title: "No milestones on this delivery project.",
      nextAction: "Add the first milestone with its due date.",
    },
    access: { area: "projects" },
  },
  {
    key: "ops.client",
    href: "/ops/clients/[id]",
    label: "Client",
    icon: "users",
    milestone: "M5",
    requirements: ["OPS-01", "OPS-02", "OPS-06", "OPS-S6", "OPS-S7"],
    purpose: "One client: onboarding checklist, projects, support, health checks, renewals and email drafts.",
    emptyState: {
      title: "Nothing recorded for this client yet.",
      nextAction: "Work through the onboarding checklist.",
    },
    access: { area: "projects" },
  },
  {
    key: "hr.employee",
    href: "/hr/employees/[id]",
    label: "Employee",
    icon: "users",
    milestone: "M7",
    requirements: ["HR-01", "HR-04", "HR-08", "HR-09", "HR-10", "HR-S7", "HR-S8", "HR-S10"],
    purpose:
      "One person: profile, masked personal data, salary history, documents, leave, equipment, reviews and offboarding.",
    emptyState: { title: "Nothing recorded yet.", nextAction: "File the signed contract and ID documents." },
    // Everyone may open their own record (11.2); the service refuses anyone else's.
    access: { everyone: true },
  },
  {
    key: "asset.detail",
    href: "/assets/[id]",
    label: "Asset",
    icon: "laptop",
    milestone: "M7",
    requirements: ["AST-01", "AST-02"],
    purpose: "One asset: assignment history, warranty, condition, return and loss reporting, QR label.",
    emptyState: { title: "Never assigned.", nextAction: "Assign it to a person." },
    // The holder sees their own equipment (11.2); the service refuses others.
    access: { everyone: true },
  },
  {
    key: "dashboards.drill",
    href: "/dashboards/drill",
    label: "KPI detail",
    icon: "bar-chart",
    milestone: "M9",
    requirements: ["DSH-S3"],
    purpose: "The records behind one number — they add up to exactly what the tile shows.",
    emptyState: { title: "Nothing behind this number for the period.", nextAction: "Pick another period." },
    access: { area: "insight" },
  },
  {
    key: "account.home",
    href: "/account",
    label: "My account",
    icon: "user-cog",
    milestone: "M1",
    requirements: ["11.4", "4.2", "5.7"],
    purpose: "Your password, two-factor backup codes, sessions, theme and notification preferences.",
    emptyState: {
      title: "Your account uses the defaults.",
      nextAction: "Download a fresh set of backup codes and keep them somewhere safe.",
    },
    access: { everyone: true },
  },
  {
    key: "notifications.home",
    href: "/notifications",
    label: "Notifications",
    icon: "bell",
    milestone: "M1",
    requirements: ["5.7"],
    purpose: "Everything the system has told you, newest first.",
    emptyState: {
      title: "You're all caught up.",
      nextAction: "Notifications about approvals and your access will appear here.",
    },
    access: { everyone: true },
  },
];

export const ALL_ROUTES: RouteDef[] = [...MODULES.flatMap((m) => m.routes), ...HIDDEN_ROUTES];

export function getRoute(key: string): { route: RouteDef; module: ModuleDef | null } {
  for (const m of MODULES) {
    const route = m.routes.find((r) => r.key === key);
    if (route) return { route, module: m };
  }
  const hidden = HIDDEN_ROUTES.find((r) => r.key === key);
  if (hidden) return { route: hidden, module: null };
  throw new Error(`Unknown route key: ${key}`);
}

/** The 13 stages of the final operating model (Ch.14, OPS-11). */
export const LIFECYCLE_STAGES = [
  "Lead",
  "Contact",
  "Meeting",
  "Requirement",
  "Proposal",
  "Negotiation",
  "Won",
  "Invoice",
  "Payment",
  "Onboard",
  "Deliver",
  "Support",
  "Renew",
] as const;
