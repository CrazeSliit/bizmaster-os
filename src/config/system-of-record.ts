/**
 * System-of-Record map (BUILD_PROMPT 5.1, blueprint p.06) — exactly the ten
 * rows. /settings/system-map renders this, so the page is always accurate.
 */
export interface SystemOfRecordRow {
  id: string;
  information: string;
  system: string;
  ownerRole: string;
  rule: string;
  /** Route where the record lives in BIZmaster OS (null = outside the app). */
  href: string | null;
}

export const SYSTEM_OF_RECORD: SystemOfRecordRow[] = [
  {
    id: "SOR-1",
    information: "Leads, contacts, opportunities, deals",
    system: "CRM",
    ownerRole: "Sales owner",
    rule: "Each company/client links to its Drive client folder.",
    href: "/crm",
  },
  {
    id: "SOR-2",
    information: "Tasks, reminders, approvals, goals",
    system: "Command Centre (Tasks)",
    ownerRole: "Task owner",
    rule: "Replaces Keep / Google Tasks (import from Google Tasks provided).",
    href: "/tasks",
  },
  {
    id: "SOR-3",
    information: "Projects, milestones, delivery status",
    system: "Operations (Projects)",
    ownerRole: "Project manager",
    rule: "Created automatically on Deal Won.",
    href: "/ops/projects",
  },
  {
    id: "SOR-4",
    information: "Invoices, payments, ledger, tax records",
    system: "Finance (+ Accounting adapter)",
    ownerRole: "Finance",
    rule: "Never maintained by hand in a sheet — no spreadsheet upload path for invoices.",
    href: "/finance",
  },
  {
    id: "SOR-5",
    information: "Recurring expenses & renewals register",
    system: "Renewals / Finance-recurring",
    ownerRole: "Admin / Ops",
    rule: "Reminders at 90 / 60 / 30 / 7 days.",
    href: "/renewals",
  },
  {
    id: "SOR-6",
    information: "Employee master, leave, attendance",
    system: "HR",
    ownerRole: "HR",
    rule: "Restricted access.",
    href: "/hr",
  },
  {
    id: "SOR-7",
    information: "Payroll & statutory deductions",
    system: "Payroll (HR + Finance)",
    ownerRole: "Finance + HR",
    rule: "A payroll run must be marked “validated with accountant” before the first live run.",
    href: "/hr/payroll",
  },
  {
    id: "SOR-8",
    information: "Contracts, proposals, SOPs, brand files",
    system: "Google Drive (Documents)",
    ownerRole: "Document owner",
    rule: "Linked from CRM / projects — the app stores links and metadata, never duplicate files.",
    href: "/docs",
  },
  {
    id: "SOR-9",
    information: "Email & calendar",
    system: "Google Workspace",
    ownerRole: "Each user",
    rule: "Synced to CRM activities.",
    href: null,
  },
  {
    id: "SOR-10",
    information: "Company assets & warranties",
    system: "Assets register",
    ownerRole: "Admin",
    rule: "Assigned user + expiry date required.",
    href: "/assets",
  },
];
