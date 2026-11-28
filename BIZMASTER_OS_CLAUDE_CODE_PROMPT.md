# BIZmaster OS — Master Build Prompt for Claude Code

> **How to use this file**
> 1. Create an empty folder, put this file in it as `BUILD_PROMPT.md`, open Claude Code in that folder.
> 2. First message to Claude Code: `Read BUILD_PROMPT.md completely. Then do Section 0 (Kick-off) only and stop for my review.`
> 3. After that, run one milestone at a time: `Continue with Milestone M2 from BUILD_PROMPT.md.`
> 4. Never let it skip the acceptance tests listed for a milestone.

---

## 0. Kick-off instructions (Claude Code: do this first)

You are a senior full-stack engineer and solution architect. You are building **BIZmaster OS**, the internal
business operating system for **BIZmaster Solutions** (Sri Lanka), based on the blueprint
*"Complete Business Management Architecture v2.0 (Nov 2026)"*. Every requirement of that blueprint is
restated in this file, so this file is your single source of truth.

Before writing any feature code:

1. Create `CLAUDE.md` at the repo root that summarises: stack, folder layout, coding rules (Section 17),
   commands (dev, test, lint, migrate, seed), and the milestone currently in progress.
2. Create `docs/TRACEABILITY.md` — copy the traceability matrix from Section 16 and keep it updated: each
   requirement ID → file(s) → test(s) → status (`todo / in-progress / done`).
3. Create `docs/DECISIONS.md` and record the open decisions from Section 1.4 with the default you used.
4. Scaffold the project (Section 3), the design tokens (Section 4) and the empty module shells, then **stop
   and print a summary** of what was created and the plan for M1.

Rules that apply to the whole build:
- Do not stub, fake or leave `TODO` in shipped features. If something is out of scope for the current
  milestone, it is not built yet — don't half-build it.
- Every requirement has an ID (e.g. `CRM-07`). Reference the ID in code comments at the enforcement point and
  in the test name.
- Every business rule is enforced **server-side** (service layer), never only in the UI.
- When the blueprint and this prompt conflict, this prompt wins (the conflicts are resolved in Section 1.3).

---

## 1. Mission and context

### 1.1 The objective
Move BIZmaster from **memory-based management** (Google Keep, Google Tasks, chats, spreadsheets, personal
recall) to **one documented, scalable, automated operating system** where every lead, task, client, sale,
invoice, expense, renewal, employee record and important document has a **defined home, owner and workflow**.

**Core principle (show it on the login screen and in the empty states):**
> *If an important business activity is not recorded in the system, it should not be considered fully managed.*

**Tagline:** *More Scale. Less Complexity.* — Strategy | Technology | Growth.

### 1.2 The six design principles → system rules (non-negotiable)

| ID | Principle | How the software enforces it |
|---|---|---|
| P-1 | **One source of truth** — each kind of information has exactly one home; everything else links to it | Each entity type has one owning module (Section 5.1 System-of-Record map). Other modules show it by reference/link, never by copied fields. No "notes" field may be used to hold structured data that has a home elsewhere. |
| P-2 | **Owner · next action · due date** — no open item exists without all three | Every *open* actionable record (Task, Opportunity, Proposal, Invoice-in-collection, Renewal, Approval, Support ticket, Project milestone, Expense-awaiting-payment) has `ownerId`, `nextAction`, `nextActionDueAt` as **required DB columns** (NOT NULL while status is open). Save is rejected with a clear message if missing. |
| P-3 | **Capture once, reuse everywhere** — data entered at source flows to the next stage automatically | Deal Won creates customer, onboarding project, invoice draft, Drive folders, renewals (if any) from the deal data. No re-typing. Lead → Contact → Company → Deal fields carry forward. |
| P-4 | **Automate reminders, not approvals** — payments, salary and contracts stay under human control | Automation engine can create tasks, reminders, notifications, status changes and draft records. It can **never** mark a payment paid, approve an expense, change a salary, sign/accept a contract, issue a refund or grant a discount exception. These actions require an authenticated human with the right role (and 2FA re-check for money/salary). |
| P-5 | **Least-privilege access** — people see only what their role needs | RBAC + record-level scoping (Section 11). Sensitive HR and finance fields are field-level restricted. Deny by default. |
| P-6 | **Clean data before migration** — finalise structure and ownership first, then move data in | Import wizard (Section 7.15) validates required fields, de-duplicates, previews and requires owner assignment before commit. No bulk import that bypasses validation. |

### 1.3 Inconsistencies found in the blueprint — resolved here

| # | Blueprint conflict | Resolution used in this build |
|---|---|---|
| C-1 | Ch.3 lists 8 pipeline stages (New Lead, Contacted, Qualified, Meeting/Visit, Requirement, Proposal/Quotation, Negotiation, Won/Lost). Ch.14 operating model skips *Qualified*; the CEO dashboard chart shows Lead, Qualified, Meeting, Proposal, Negot., Won, Lost. | **Ch.3's 8 stages are canonical** (Won and Lost are two terminal stages → 9 stage values). The CEO chart groups stages: Lead = New Lead + Contacted; Meeting = Meeting/Visit + Requirement. |
| C-2 | Roadmap numbers Renewals as phase 6 but schedules it W2–W6 (pulled forward as quick win). | Build order follows the **schedule**, not the phase number (Section 15). |
| C-3 | Blueprint recommends **Zoho One** as the core OS; this project builds a custom core OS. | The custom BIZmaster OS **replaces Zoho One as the core business OS**. Google Workspace stays the communication/document layer. The **accounting/payroll system of record stays pluggable**: built-in billing + payroll register, with an `AccountingAdapter` (Zoho Books API adapter + CSV/Excel export for the accountant). Recorded in `DECISIONS.md`. |
| C-4 | Access matrix gives **Finance no access to Projects**, but invoice-to-cash needs milestone billing info. | Finance gets a **read-only "Billable milestones" view** (milestone name, amount, acceptance date) via the Finance module — not access to the Projects module. Matches the matrix and P-1. |
| C-5 | Access matrix gives **Sales no Finance access**, but sales owners must chase their deals' payments. | Sales sees a **read-only payment status badge** (Paid / Partly paid / Overdue / Not invoiced) on their own deals only. No amounts other than the deal's own invoice totals. Configurable off. |
| C-6 | Handover pack includes "credentials" but security chapter requires a password manager. | The system **never stores plaintext secrets**. Credential fields store a **reference** to a password-manager entry (vault name + item name/URL) and the **credential holder** person. |

### 1.4 Open decisions (use the default, record in DECISIONS.md, make configurable)
- Approval money thresholds — *"amounts to be set by the owner"*. Default: finance approves recurring within budget; one-off/new vendor ≥ **LKR 50,000** needs owner; configurable in Settings → Approval rules.
- Tax rates (VAT, SSCL, WHT, APIT tables), EPF/ETF rates — **configurable tables**, seeded with placeholder values marked *"verify with accountant"*. Default EPF employee 8%, employer 12%, ETF 3% — flagged for accountant validation.
- Working week — default Mon–Fri, 08:30–17:30, Asia/Colombo; optional Saturday half-day.
- Accounting target — Zoho Books adapter vs export-only. Default: export-only, adapter interface ready.

---

## 2. Scope overview — the 14 chapters as product modules

| # | Blueprint chapter | Module in BIZmaster OS | Route |
|---|---|---|---|
| ★ | Executive summary / principles / maturity path | **Setup & Adoption centre** (maturity level, first-30-days checklist, system-health) | `/adoption` |
| 01 | Complete business architecture | App shell, System-of-Record map page, integrations | `/settings/system-map` |
| 02 | Management & CEO control | **Command Centre** (tasks, reminders, goals, decisions, approvals, KPIs) | `/command`, `/tasks`, `/goals`, `/decisions`, `/approvals` |
| 03 | CRM, sales & follow-up | **CRM** (leads, companies, contacts, opportunities, activities, proposals, deals) | `/crm/*` |
| 04 | Client lifecycle & operations | **Operations** (clients, onboarding, projects, milestones, support, health checks) | `/ops/*` |
| 05 | Finance, billing & expense control | **Finance** (invoices, payments, expenses, recurring, cash flow, month close) | `/finance/*` |
| 06 | Renewals, subscriptions & payments | **Renewals register** | `/renewals` |
| 07 | HR, assets & vendor management | **People**, **Assets**, **Vendors** | `/hr/*`, `/assets`, `/vendors` |
| 08 | Document management & SOPs | **Documents** (Drive-backed library, naming, SOPs) | `/docs/*` |
| 09 | Automation & workflow engine | **Automations** (rules, runs, logs) | `/settings/automations` |
| 10 | Dashboards, KPIs & reports | **Dashboards** + review packs | `/dashboards/*`, `/reviews/*` |
| 11 | Roles, permissions & governance | **Admin**: users, roles, access matrix, security, audit | `/admin/*` |
| 12 | Implementation roadmap | **Rollout tracker** (phases/milestones of adoption) | `/adoption/roadmap` |
| 13 | Risks, adoption & first 30 days | **Adoption**: risks register, first-30-days checklist, 90-day success measures | `/adoption/*` |
| 14 | Final operating model | **Lifecycle view** — one record's journey across 13 stages | `/lifecycle/[clientId]` |

---

## 3. Technology stack and architecture

### 3.1 Stack
- **Framework:** Next.js 15 (App Router, Server Components, Server Actions), TypeScript `strict`.
- **DB:** PostgreSQL 16 + **Prisma** ORM. All money as `Decimal(14,2)`; never floats.
- **Auth:** Auth.js (NextAuth v5) — Google Workspace SSO (primary) + email/password fallback, **mandatory TOTP 2FA** for every user (Section 11.4). Argon2id password hashing.
- **UI:** Tailwind CSS v4 + **shadcn/ui** (the website already uses shadcn token names — reuse them), lucide-react icons, Recharts for charts, TanStack Table for grids, React Hook Form + Zod.
- **Validation:** Zod schemas shared between client and server (`/src/lib/validation`).
- **Jobs / scheduler:** **pg-boss** (Postgres-backed; no Redis needed). Workers in `/src/jobs`. Cron in Asia/Colombo time.
- **Email:** Gmail API via Google Workspace service account (domain-wide delegation) with SMTP fallback (Nodemailer). Templates with React Email.
- **Files:** Google Drive API (system of record for documents). Local/S3-compatible storage only for receipts uploaded before Drive sync, then moved.
- **Calendar:** Google Calendar API two-way sync of meetings/activities.
- **PDF:** proposals, quotations, invoices, receipts, payslips, review packs — `@react-pdf/renderer` with brand template.
- **Notifications:** in-app (DB + server-sent events), email, optional **WhatsApp Business Cloud API** adapter (BIZmaster sells WhatsApp bots — reuse that capability), web push (PWA).
- **Testing:** Vitest (unit/service), Playwright (E2E), `@testing-library/react`; coverage ≥ 80% on `/src/server`.
- **Quality:** ESLint, Prettier, `tsc --noEmit` in CI, Husky pre-commit, GitHub Actions CI.
- **Deploy:** Docker Compose (app, worker, postgres) + one-command `make deploy`; also deployable to Vercel + managed Postgres with the worker on a small VM.
- **Observability:** pino structured logs, Sentry (optional env), `/api/health`.

### 3.2 Folder layout
```
/src
  /app                 # routes (App Router), grouped by module: (command) (crm) (ops) (finance) ...
  /components          # ui/ (shadcn), shared/, charts/, module-specific folders
  /server
    /services          # business logic per module — the ONLY place rules live
    /policies          # RBAC + record-scope + field-level policies
    /automation        # rule engine, triggers, actions
    /integrations      # google/, accounting/, whatsapp/
    /audit             # audit logger
  /jobs                # pg-boss workers + schedules
  /lib                 # dates (working-day calendar), money, numbering, naming convention, validation
  /emails              # React Email templates
  /pdf                 # PDF templates
/prisma                # schema.prisma, migrations, seed.ts
/tests                 # unit/, integration/, e2e/
/docs                  # TRACEABILITY.md, DECISIONS.md, SOPs/, API.md, RUNBOOK.md
```

### 3.3 Architecture rules
- Route handlers / server actions → **service** → **policy check** → **Prisma** → **audit log** → **domain event** → automation engine.
- Every state change emits a **domain event** (`deal.won`, `invoice.overdue`, `renewal.window_reached` …) into an `events` table (outbox pattern). The automation engine consumes events. This guarantees "capture once" flows are reliable and replayable.
- Optimistic locking (`version` column) on all editable records — concurrent edit returns a "record changed, reload" conflict.
- Soft delete (`deletedAt`) for business records; hard delete only via PDPA erasure workflow.
- All timestamps stored UTC, displayed in **Asia/Colombo**. Currency base **LKR**; multi-currency supported (Section 7.5).

---

## 4. Brand and design system (from bizmastersolutions.lk)

The live site was inspected. It uses shadcn-style CSS variables, **Inter**, radius `1rem`, light + dark mode with a toggle,
and one brand colour: **BIZ Purple `#5D0E8B`**. Reuse these exact tokens.

### 4.1 Tokens — put in `src/app/globals.css`
```css
:root {
  /* — taken from bizmastersolutions.lk — */
  --background: #ffffff;
  --foreground: #000000;
  --card: #f8f9fa;
  --card-foreground: #000000;
  --popover: #ffffff;
  --popover-foreground: #000000;
  --primary: #5d0e8b;            /* BIZ Purple */
  --primary-hover: #4a0b70;      /* site hover/pressed state */
  --primary-foreground: #ffffff;
  --secondary: #f5f5f5;
  --secondary-foreground: #000000;
  --muted: #f5f5f5;
  --muted-foreground: #666666;
  --accent: #5d0e8b;
  --accent-foreground: #ffffff;
  --accent-soft: #f3e8ff;        /* site sidebar-accent: selected nav, chips, highlights */
  --highlight: #ffdd00;          /* site secondary CTA yellow (used at 10–15% alpha) */
  --highlight-soft: rgba(255, 221, 0, 0.10);
  --destructive: #dc2626;
  --destructive-foreground: #ffffff;
  --border: #e5e5e5;
  --input: #f9f9f9;
  --ring: #5d0e8b;
  --radius: 1rem;
  --sidebar: #f8f9fa;
  --sidebar-foreground: #000000;
  --sidebar-primary: #5d0e8b;
  --sidebar-primary-foreground: #ffffff;
  --sidebar-accent: #f3e8ff;
  --sidebar-accent-foreground: #5d0e8b;
  --sidebar-border: #e5e5e5;
  --chart-1: #5d0e8b;
  --chart-2: #000000;
  --chart-3: #666666;
  --chart-4: #333333;
  --chart-5: #999999;
  --font-sans: "Inter", "Open Sans", sans-serif;
  --font-serif: "Merriweather", serif;
  --font-mono: Menlo, monospace;

  /* — module accents (from the blueprint PDF, used only as small icons/left borders/badges) — */
  --module-management: #6a32cf;
  --module-crm: #2f6bde;
  --module-finance: #249c51;
  --module-operations: #1e9e95;
  --module-hr: #e7a01e;
  --module-renewals: #e0452b;

  /* — status — */
  --status-success: #16a34a;
  --status-warning: #d97706;
  --status-danger: #dc2626;
  --status-info: #2563eb;
}

.dark {
  --background: #000000;
  --foreground: #ffffff;
  --card: #1a1a1a;
  --card-foreground: #ffffff;
  --popover: #1a1a1a;
  --popover-foreground: #ffffff;
  --primary: #5d0e8b;
  --primary-foreground: #ffffff;
  --secondary: #333333;
  --secondary-foreground: #ffffff;
  --muted: #333333;
  --muted-foreground: #cccccc;
  --accent: #5d0e8b;
  --accent-foreground: #ffffff;
  --accent-soft: #2a0a3f;
  --highlight-soft: rgba(255, 221, 0, 0.15);
  --border: #333333;
  --input: #1a1a1a;
  --sidebar: #1a1a1a;
  --sidebar-foreground: #ffffff;
  --sidebar-accent: #333333;
  --sidebar-accent-foreground: #c89bea; /* lighter purple so text passes contrast on dark */
  --sidebar-border: #333333;
  --chart-2: #ffffff;
  --chart-3: #cccccc;
  --chart-4: #666666;
}
```

### 4.2 Visual rules
- Hero/header bands (page headers of each module, login screen, PDF covers): dark gradient like the site
  (`#000000 → #05020a → #0d0614`) with a purple glow (`#5d0e8b` at ~30% alpha) — matches the website hero and the blueprint cover.
- Primary buttons: `--primary` bg, white text, `rounded-xl`; hover `--primary-hover`. Secondary CTA: `--highlight-soft` bg with black/white text.
- Cards: `--card`, 1px `--border`, radius 1rem, no heavy shadows (site shadows are effectively flat).
- Each module shows its **module accent** as a 4px left border on KPI tiles and as its icon tint (like the blueprint's six domain cards).
- Status semantics are consistent everywhere: overdue = danger, due ≤7 days = warning, done/paid = success, info = blue.
- "NEW / ADDED" badges in the UI are **not** needed; use them only inside docs.
- Text contrast WCAG 2.2 AA in both themes; verify `#c89bea` on `#333333` and every chip combo with an automated contrast test.
- Theme toggle in the top bar ("Switch to Dark/Light"), persisted per user.
- Logo: `public/brand/logo.png` (placeholder — owner supplies `nw_logo.png`), favicon generated from it.
- Responsive: desktop-first app shell (collapsible sidebar), fully usable on mobile (≥ 360 px), installable PWA.
- Empty states always tell the user the **next action** (P-2), e.g. "No open opportunities. Add your first lead."

### 4.3 PDF/document branding
Proposals, quotations, invoices, receipts, payslips and review packs use: Inter, BIZ Purple header band, logo, footer
`BIZmaster Solutions | More Scale. Less Complexity.`, page numbers, document number, version and validity where relevant.

---

## 5. Cross-cutting foundations

### 5.1 System-of-Record map (blueprint p.06) — implement exactly

| ID | Information | System of record (module) | Owner role | Enforced rule |
|---|---|---|---|---|
| SOR-1 | Leads, contacts, opportunities, deals | CRM | Sales owner | Each company/client links to its Drive client folder |
| SOR-2 | Tasks, reminders, approvals, goals | Command Centre (Tasks) | Task owner | Replaces Keep / Google Tasks (import from Google Tasks provided) |
| SOR-3 | Projects, milestones, delivery status | Operations (Projects) | Project manager | **Created automatically on Deal Won** |
| SOR-4 | Invoices, payments, ledger, tax records | Finance (+ Accounting adapter) | Finance | Never maintained by hand in a sheet — no manual "spreadsheet" upload path for invoices |
| SOR-5 | Recurring expenses & renewals register | Renewals / Finance-recurring | Admin / Ops | Reminders at **90 / 60 / 30 / 7** days |
| SOR-6 | Employee master, leave, attendance | HR | HR | Restricted access |
| SOR-7 | Payroll & statutory deductions | Payroll (HR + Finance) | Finance + HR | Payroll run must be marked "validated with accountant" before first live run |
| SOR-8 | Contracts, proposals, SOPs, brand files | Google Drive (Documents) | Document owner | Linked from CRM / projects — app stores links + metadata, not duplicate files |
| SOR-9 | Email & calendar | Google Workspace | Each user | Synced to CRM activities |
| SOR-10 | Company assets & warranties | Assets register | Admin | Assigned user + expiry date required |

Render this map as a page (`/settings/system-map`) generated from config, so it is always accurate.
**Rule of thumb UI hint:** whenever a user types into a free-text field something that matches an existing record
(company name, invoice no.), suggest linking instead ("Link to existing record?").

### 5.2 Universal fields on actionable records (P-2)
`id, ownerId, nextAction (text ≤ 200), nextActionDueAt, status, priority (low/normal/high/urgent),
createdById, createdAt, updatedAt, version, deletedAt, businessUnitId (optional), tags[]`.

### 5.3 Business units (ADDED)
BIZmaster operates units: **BIZ Tech Hub**, **BIZ Creative Forge**, **BIZ Strategic Growth Center**, **BIZ Advisor**,
**BIZ Investor & Venture Hub**, **BIZ Academy & Forum**, plus the **BIZny** product line (AI agents). Opportunities,
deals, projects, invoices and expenses carry an optional `businessUnitId` so every dashboard can filter by unit.

### 5.4 Working-day calendar
`/src/lib/workdays.ts`: business hours, weekend config, **Sri Lankan public, bank & Poya holidays** table (admin
maintained, yearly CSV import). Used for: "contact within 1 working day", "follow-up within 3 working days",
SLA timers, leave day counts, due dates that fall on holidays (shift to previous working day for payments,
next working day for tasks — configurable).

### 5.5 Numbering
Configurable prefixes with yearly reset: `LEAD-2026-0001`, `OPP-`, `QUO-2026-0001-v2`, `DEAL-`, `PRJ-`,
`INV-2026-0001`, `CN-` (credit note), `RCPT-`, `EXP-`, `REN-`, `AST-`, `EMP-`, `VEN-`, `TKT-`. Gap-free for invoices
and credit notes (transactional sequence table).

### 5.6 Approvals engine (used by every module)
- `ApprovalRequest { type, subjectType, subjectId, amount?, requestedById, approverRole/approverId, status
  (pending/approved/rejected/withdrawn/expired), reason, decidedById, decidedAt, comment }`.
- **Approval rules table** (Settings): type + condition (amount ranges, new vendor, category) → approver.
- Seeded rules from blueprint p.10:
  - Small recurring costs within budget → **Finance**.
  - New vendor, or one-off above threshold → **Owner**.
  - Salary changes and contracts → **Owner only**.
  - Pricing and discount exceptions → **Owner** (from p.14 "keep human approval").
  - Payments and refunds → human approver per rules; never automatic.
- Approver on leave → auto-route to configured **delegate**; if none, escalate to Owner. Pending > 2 working days → reminder; > 5 → escalate.
- Approvals appear on the CEO dashboard "Pending approvals" tile.
- Approving money/salary/contract types requires **2FA step-up** (re-enter TOTP if last verification > 15 min).

### 5.7 Notifications
In-app bell + notification centre; email; optional WhatsApp; web push. User preferences per type. Daily
**07:30 digest** (Asia/Colombo) per user: today's tasks, overdue, meetings, approvals waiting. Quiet hours respected
except for `urgent`.

### 5.8 Audit trail
Every create/update/delete/approve/login/permission change/export/download of sensitive data writes `AuditLog
{ actorId, action, entityType, entityId, diff (before/after, sensitive fields masked), ip, userAgent, at }`.
Immutable (no update/delete API; DB role without UPDATE on that table). Viewable by Owner/Admin; HR/Payroll audit
visible to Owner only.

### 5.9 Global search & command palette
`Ctrl/⌘ + K`: search across companies, contacts, deals, projects, invoices, renewals, assets, documents (respecting
permissions). Quick actions: "New lead", "New task", "Log call", "Record expense".

### 5.10 Activity timeline
Every client/company page has one chronological timeline merging: activities, emails (Gmail sync), meetings,
proposals, deal changes, invoices/payments (if permitted), project milestones, support tickets, renewals, documents.

---

## 6. Data model (Prisma) — minimum entities

Build these models (add join tables/enums as needed). Fields listed are the required business fields; add the
universal fields from 5.2 to every actionable model.

**Identity & governance:** `User, Role, Permission, RoleAssignment, Session, TwoFactorSecret, BackupCode,
Delegation (from, to, start, end), AccessReview, AccessReviewItem, AuditLog, Setting, ApprovalRule,
ApprovalRequest, Holiday, NumberSequence, BusinessUnit`.

**Command centre:** `Task (type: daily/weekly/monthly/strategic/delegated, recurrenceRule, parentId, checklist,
relatedEntityType/Id, isPrivate)`, `Reminder`, `Goal (period: month/quarter/year, metricKey, target, actual,
ownerId, parentGoalId)`, `Decision (title, context, options, decision, rationale, status: pending/decided/
deferred, decidedBy, decidedAt, reviewDate)`, `KpiSnapshot (key, period, value)`.

**CRM:** `Company (name, industry, website, phone, email, address, source, driveFolderId, isClient)`,
`Contact (companyId, name, position, phone, email, whatsapp, isDecisionMaker, consentStatus)`,
`Lead (companyName, contactName, position, phone, email, industry, source, status, ownerId, firstContactedAt,
duplicateOfId)`, `Opportunity (companyId, primaryContactId, title, requirement, potentialValue, currency,
expectedCloseDate, stage, probability, ownerId, needKnown, budgetKnown, decisionMakerKnown, timelineKnown,
lostReasonId, lostNotes, businessUnitId)`, `Activity (type: call/meeting/visit/email/whatsapp/note,
date, outcome, notes, nextAction, nextFollowUpAt, opportunityId?, companyId, calendarEventId)`,
`Proposal (opportunityId, version, amount, currency, sentAt, validUntil, status: draft/internal_review/sent/
viewed/accepted/rejected/expired/superseded, decisionMakerContactId, discountPct, lineItems[], driveFileId)`,
`Deal (opportunityId, outcome: won/lost, finalValue, products/services lines, paymentTerms, contractDriveFileId,
wonAt)`, `LostReason (label, active)`, `LeadSource (label)`.

**Operations:** `Client (companyId, status: onboarding/active/at_risk/churned, accountManagerId, healthScore)`,
`Project (clientId, dealId, templateId, name, stage: planning/execution/go_live/support/renewal/closed,
startDate, targetDate, pmId, scopeSignedOffAt, internalQaPassedAt, clientAcceptedAt)`, `ProjectTemplate`,
`Milestone (projectId, name, dueDate, billable, amount, status, approvedByClientAt)`, `ProjectTask`,
`OnboardingChecklistItem`, `HandoverPack (projectId, docsDriveFileId, trainingNotesDriveFileId, supportContacts,
credentialReferences[], renewalDate, completedAt)`, `SupportTicket (clientId, projectId, priority, slaDueAt,
status, assigneeId)`, `HealthCheck (clientId, type: golive_plus_30/quarterly, score, notes, upsellNotes,
churnRisk)`, `LessonLearned (projectId, text, sopIdUpdated?)`.

**Finance:** `Invoice (clientId, dealId?, projectId?, milestoneId?, renewalId?, number, issueDate, dueDate,
currency, fxRate, subtotal, taxLines[], total, status: draft/approved/sent/partly_paid/paid/overdue/void/
written_off, sentAt, remindersSent)`, `InvoiceLine`, `Payment (invoiceId, amount, currency, fxRate, method:
bank/cash/card/cheque/online, reference, receivedAt, recordedById, reconciledAt)`, `CreditNote`, `Refund`,
`Expense (date, categoryId, vendorId, amount, currency, paymentMethod, responsibleUserId, receiptDriveFileId,
approvalStatus, paidAt, type: one_off/monthly_recurring/annual_recurring/payroll, budgetLineId)`,
`RecurringExpense (template: vendor, category, amount, cycle, nextDueDate, autoGenerate)`,
`ExpenseCategory`, `Budget, BudgetLine`, `BankAccount`, `BankTransaction (imported CSV for reconciliation)`,
`MonthClose (period, checklist items, closedById, closedAt)`, `TaxRate`, `CashFlowForecastEntry`.

**Renewals:** `RenewalItem (kind: domain/hosting/software_saas/contract/licence/warranty/email/ai_service/
other, name, provider/vendorId, plan, accountOwnerUserId, credentialHolderUserId, vaultReference,
ownership: company/client_billable, clientId?, cost, currency, billingCycle: monthly/quarterly/annual/multi_year,
seats?, startDate, renewalDate, autoRenew, reminderOffsets int[], status: active/reviewing/approved/payment_
prepared/paid/cancelled/lapsed, registeredToCompanyAccount bool, twoFactorHolderUserId, lastAuditAt)`,
`RenewalEvent (renewalId, cycleDueDate, stage, decision, paidAt, receiptDriveFileId, expenseId)`.

**HR / Assets / Vendors:** `Employee (userId?, empNo, fullName, nic (encrypted), dob (encrypted), address,
phone, emergencyContact, jobTitle, department, managerId, employmentType, joinDate, probationEndDate,
exitDate, status: candidate/onboarding/active/notice/exited)`, `EmployeeDocument`, `Compensation (encrypted
amounts, effectiveFrom, approvedById)`, `LeaveType (annual/casual/medical/no_pay/…, yearly entitlement)`,
`LeaveBalance`, `LeaveRequest (half-day support)`, `Attendance`, `PayrollRun (period, status: draft/review/
approved/paid/locked, validatedWithAccountant)`, `Payslip (gross, allowances, deductions, epfEmployee,
epfEmployer, etf, apit, net)`, `PerformanceReview`, `Training`, `Recruitment (role, status, candidates)`,
`OnboardingTask`, `OffboardingTask`, `Asset (tag, type, model, serial, purchaseDate, purchaseCost, vendorId,
assignedToEmployeeId, warrantyExpiry, condition, status: in_stock/assigned/repair/returned/disposed)`,
`AssetAssignment (history)`, `Vendor (name, serviceProvided, contactPersons, paymentTerms, contractDriveFileId,
contractExpiry, rating, isNew)`.

**Documents:** `DocumentLink (driveFileId, title, category (1–12), ownerId, version, linkedEntityType/Id,
namingCompliant bool)`, `FolderOwner (driveFolderId, ownerId)`, `Sop (title, ownerId, version, driveFileId,
reviewDueAt, linkedProcessKey)`.

**Automation & adoption:** `DomainEvent (outbox)`, `AutomationRule (trigger, conditions JSON, actions JSON,
enabled, isSystem)`, `AutomationRun (ruleId, eventId, status, error, actionsTaken)`, `Escalation`,
`Notification`, `NotificationPreference`, `RolloutPhase`, `AdoptionChecklistItem`, `Risk (title, symptoms,
mitigation, ownerId, status)`, `DataSubjectRequest`, `ConsentRecord`, `BackupLog`, `RestoreTest`.

---

## 7. Module requirements and scenarios

Format: requirement IDs, then **scenarios** in Given / When / Then. Every scenario becomes at least one automated
test. ADDED = not in blueprint, added to close a gap.

### 7.1 Command Centre — Management & CEO Control (Ch.02)

**Requirements**
- MGT-01 Tasks of types daily, weekly, monthly, strategic, delegated; recurring tasks (RRULE); subtasks; checklists; link to any record.
- MGT-02 Reminders: follow-ups, meetings, payments, renewals, deadlines — reminders are generated by modules and also creatable manually.
- MGT-03 Goals: monthly, quarterly, annual; metric-linked goals auto-update `actual` from KPI snapshots (revenue, sales, customer, product targets); manual goals allowed.
- MGT-04 Decisions register: pending approvals + important management decisions (approve vendor, hire staff, pricing decision) with context, options, rationale, decision date, review date. (ADDED: rationale + review date.)
- MGT-05 KPIs: sales, finance, operations, customers, people (definitions in Section 10).
- MGT-06 **CEO dashboard** (owner's home page) with three views: **Today** (overdue tasks, today's meetings, urgent approvals, payments due today), **This week** (follow-ups, proposals, project deadlines, staff actions), **This month** (revenue, expenses, outstanding invoices, renewals, KPIs).
- MGT-07 Dashboard top tiles exactly as blueprint preview: **Overdue tasks · Meetings today · Pending approvals · Renewals ≤ 30 days**; **Pipeline by stage** bar chart (Lead, Qualified, Meeting, Proposal, Negot., Won, Lost — Won in green, Lost in muted); **"Needs your attention"** list (item, coloured priority dot, relative due: Today / Tomorrow / 3 days / Wk 2). Must load in < 2 s (success measure: owner sees today's priorities in **5 minutes or less**).
- MGT-08 Delegation: owner delegates task → assignee notified; owner keeps a "Delegated by me" view with status.
- MGT-09 Google Keep / Google Tasks migration: import Google Tasks via API; Keep notes via Google Takeout JSON upload → each becomes a draft task requiring owner + next action + due date before activation (P-2, P-6).
- MGT-10 Private tasks (owner-only) for strategic items.
- MGT-11 (ADDED) "My Day" page for every user (not just owner) — their own Today/This week.

**Scenarios**
- MGT-S1: Given a task without due date, When the user saves it as open, Then save fails with "Every open item needs an owner, next action and due date."
- MGT-S2: Given a task due yesterday not done, When the owner opens the dashboard, Then it counts in Overdue tasks and appears in Needs your attention with a red dot.
- MGT-S3: Given a task overdue > 7 days, When the nightly job runs, Then it escalates to the owner's manager (or Owner) and is counted in system-health KPI "Overdue tasks older than 7 days".
- MGT-S4: Given a recurring weekly task completed, When completed, Then the next occurrence is generated with the same owner.
- MGT-S5: Given the task owner is deactivated (exit), When offboarding runs, Then all their open tasks must be reassigned before exit can complete.
- MGT-S6: Given a goal "Q1 revenue LKR 10M" linked to `finance.revenue_collected`, When payments are recorded, Then goal progress updates and shows on/off-track vs time elapsed.
- MGT-S7: Given a decision "pending" with review date passed, Then a reminder task is created for the owner.
- MGT-S8: Given a Sales user, When they open `/command`, Then they see their own My Day, not the CEO dashboard (P-5).
- MGT-S9: Given a due date on a Poya holiday, Then the UI flags it and suggests the next working day.

### 7.2 CRM, Sales & Follow-Up (Ch.03)

**Stages (canonical):** `NEW_LEAD → CONTACTED → QUALIFIED → MEETING_VISIT → REQUIREMENT → PROPOSAL_QUOTATION → NEGOTIATION → WON | LOST`.

**Stage exit criteria — enforced server-side (CRM-EXIT-*)**
| Moving out of / into | Required before the move is allowed |
|---|---|
| → CONTACTED | A **two-way conversation logged** (Activity with outcome ≠ "no answer"/"no reply") |
| → QUALIFIED | **Need, budget, decision-maker, timeline known** (4 booleans true + text for each) |
| → MEETING_VISIT | A meeting/visit activity scheduled or held (date set) |
| → REQUIREMENT | Requirement text captured (≥ 30 chars) + potential value + expected close date |
| → PROPOSAL_QUOTATION | A proposal with **version, amount and validity recorded**, status Sent |
| → WON | **Contract + payment terms captured** (contract file linked, payment terms selected), final value, products/services lines |
| → LOST | **Lost reason recorded** (from LostReason list) + notes |
| Any open stage | owner + next action + due date (P-2) |

Skipping stages is allowed only forward and only if the skipped stages' exit criteria are already met (e.g., inbound
qualified lead with a meeting booked). Moving backward is allowed and logged.

**Record requirements (blueprint table)**
- CRM-01 Lead/Company: company, contact person, position, phone, email, industry, source — all required except email OR phone (one required).
- CRM-02 Opportunity: requirement, potential value, expected close date, assigned sales owner.
- CRM-03 Activity: call/meeting date, outcome, notes, **next action, next follow-up date**.
- CRM-04 Proposal: version, amount, date sent, validity, status, decision-maker.
- CRM-05 Deal: Won/Lost, final value, products/services, payment terms, contract.
- CRM-06 Kanban pipeline board (drag between stages runs the exit-criteria check and opens a modal for missing data), list view, filters by owner/unit/source/value.
- CRM-07 **Speed standard:** respond to every new lead within **1 working day**; follow up any sent proposal within **3 working days**. Timers visible on cards (green/amber/red).
- CRM-08 Proposal builder: line items from a **Service catalog** (ADDED: AI Website Chatbot, AI WhatsApp Chatbot, ERP/POS/CRM, AI Agents, E-Commerce, Web & Mobile Apps, Branding & Digital Marketing, etc.), discounts, taxes, terms, validity, branded PDF, saved to Drive `Sales/` + client folder using the naming convention, versioning (v1.0, v1.1, v2.0) — new version supersedes old.
- CRM-09 Discount above configured % (default 10%) → **owner approval** before the proposal can be sent.
- CRM-10 Lead capture inbound (ADDED): website contact-form webhook, WhatsApp bot webhook, CSV import, manual. Each new lead auto-assigned by rules (round-robin / by source / by unit).
- CRM-11 Duplicate detection (ADDED) on email, phone (normalised +94), company name similarity; merge tool keeps history.
- CRM-12 Gmail and Calendar sync: emails with a contact's address attach to the timeline; calendar meetings with contacts become Activities.
- CRM-13 Lost-reason analytics and a **nurture/re-engage** date for lost deals (ADDED).
- CRM-14 Existing-client upsell/renewal opportunities flagged with `type: new_business / upsell / renewal`.

**Scenarios**
- CRM-S1: New lead from website form at Fri 16:00 → auto-assigned owner + task "First contact" due next working day 16:00 (Mon if Sat/Sun non-working; skip holidays).
- CRM-S2: No first activity by deadline → reminder to owner at deadline; +4 working hours escalate to Sales lead/Owner; counts against KPI "New leads contacted within 1 working day".
- CRM-S3: Attempt to drag card to QUALIFIED without budget known → blocked, modal asks for missing items.
- CRM-S4: Proposal v1 sent; v2 created → v1 status Superseded; only v2 counts in pipeline value.
- CRM-S5: Proposal sent, no response in 3 working days → follow-up task; +2 more working days → escalate; overdue → notify owner (Ch.09 flow).
- CRM-S6: Proposal validity date passes without decision → status Expired, task to owner "Renew or close".
- CRM-S7: Mark WON without contract file → blocked. With contract + payment terms → Deal Won event (see 7.3).
- CRM-S8: Mark LOST → lost reason required; opportunity closed; optional re-engage date creates a future task.
- CRM-S9: A lost deal later revives → "Reopen" creates a new opportunity linked to the old one (history kept, won/lost stats not rewritten).
- CRM-S10: Lead email matches an existing contact → system flags duplicate and offers merge/link instead of creating.
- CRM-S11: Lead from an existing client → links to existing company, opportunity type Upsell.
- CRM-S12: Sales owner leaves company → all open leads/opportunities must be reassigned (offboarding blocker).
- CRM-S13: Opportunity in foreign currency (USD client) → stored in USD with LKR equivalent at the day's configured rate for pipeline totals.
- CRM-S14: Finance user opens an opportunity → read-only (cannot edit CRM opportunities — Ch.07 rule).
- CRM-S15: Every open opportunity missing owner/next action/due date shows in the system-health report (target 100% complete).

### 7.3 Client Lifecycle & Operations (Ch.04)

**Lifecycle:** Deal won → Onboard → Deliver → Support → Renew.

**Requirements**
- OPS-01 **On Deal Won (automatic, single transaction + events):**
  1. Company `isClient = true`, Client record created (status Onboarding, account manager = deal owner unless rule says otherwise).
  2. Drive client folder created under `05 Clients/<Client>` (+ subfolders: Contracts, Approvals, Service history) if not exists; contract moved/linked.
  3. Onboarding project created from the template matching the deal's services (default template if none).
  4. **Invoice draft(s)** created from payment terms (e.g., 50% advance now, 50% on go-live → second invoice draft linked to the Go-live milestone).
  5. Renewal items created for recurring services in the deal (hosting, domain, SaaS, AMC) with `ownership = client_billable`.
  6. Internal notifications to PM, Finance, Owner; welcome email **draft** queued for account manager review (not auto-sent).
- OPS-02 Onboarding checklist: Welcome, Requirements, Access/setup (credential references only), kickoff meeting.
- OPS-03 Project delivery stages with **definition of done** (blocked transitions):
  | Stage | Typical tasks | Definition of done (required to leave stage) |
  |---|---|---|
  | Planning | scope, requirements, timeline, team, responsibilities | **Scope signed off by client** (date + signer + file) |
  | Execution | build/configure, internal testing, client feedback, revisions | **Internal QA passed; feedback logged** |
  | Go-live | final approval, deployment, training, handover | **Client acceptance recorded** |
  | Support | support window, issue tracking, review, improvement | **Issues closed or scheduled** |
  | Renewal | usage/value review, renewal proposal, invoice, payment | **Renewal decision recorded** |
- OPS-04 Milestones with due dates, billable flag, amount, client approval. Late milestone → reminder → escalate if late → status update → management visibility (Ch.09 flow).
- OPS-05 **Handover pack** stored in client folder: credentials (references only — C-6), documentation, training notes, support contacts, renewal date. Go-live cannot complete without it.
- OPS-06 **Client health check:** short review at **go-live + 30 days**, then **quarterly**; score 1–5 on value, satisfaction, usage, payment behaviour; feeds upsell and churn insight (creates upsell opportunity or at-risk flag).
- OPS-07 **Feedback loop:** project closure requires at least one Lesson Learned; lessons can be linked to an SOP or template update task.
- OPS-08 Support tickets (ADDED): priority-based SLA (urgent 4 working h / high 1 working day / normal 3 / low 5 — configurable), assignment, status, client-visible reference number; email-to-ticket optional.
- OPS-09 Project templates per service (website, ERP, chatbot, branding campaign…) with predefined tasks and milestones.
- OPS-10 Workload view: tasks per person per week.
- OPS-11 Lifecycle view `/lifecycle/[clientId]` showing the client across the **13 stages** of the final operating model: Lead, Contact, Meeting, Requirement, Proposal, Negotiation, Won, Invoice, Payment, Onboard, Deliver, Support, Renew — with dates and the current stage; Renew loops back to a new sales cycle.

**Scenarios**
- OPS-S1: Deal won with 50/50 terms → client, project, folder, two invoice drafts (one tied to go-live milestone) exist; no invoice is sent automatically (human approves & sends).
- OPS-S2: Deal won for an existing client → no duplicate client/folder; new project only.
- OPS-S3: Try moving Planning → Execution without scope sign-off → blocked.
- OPS-S4: Go-live attempted without handover pack → blocked with list of missing items.
- OPS-S5: Client acceptance recorded → milestone invoice draft becomes "ready for approval" and Finance is notified; health check scheduled at +30 days.
- OPS-S6: Health check score ≤ 2 → client status At risk, task to account manager + owner notified.
- OPS-S7: Health check notes "wants mobile app" → one-click create upsell opportunity.
- OPS-S8: Milestone overdue → reminder to PM; +3 working days → escalate to Owner; shows on CEO "This week".
- OPS-S9: Deal later cancelled before delivery → project Cancelled, unpaid invoice drafts voided (with approval), renewals cancelled; audit kept.
- OPS-S10: Support ticket breaches SLA → escalate to PM then Owner; counted in customer dashboard.
- OPS-S11: Project closed → lessons learned required; SOP owner gets "review SOP" task if linked.

### 7.4 Finance, Billing & Expense Control (Ch.05)

**Requirements**
- FIN-01 Revenue: sales, invoices, recurring revenue (retainers, AMC, hosting resale), collections, customer balances, aging (0–30, 31–60, 61–90, 90+).
- FIN-02 **Invoice-to-cash cycle:** Deal won → Invoice → Send → Reminder → Payment → Reconcile. Invoice states draft → approved → sent → partly_paid/paid/overdue → (void/written_off with approval).
- FIN-03 Invoices: line items, taxes (configurable), discounts, multi-currency with FX rate on issue date, payment instructions, branded PDF, email via Gmail with PDF attached, saved to Drive `02 Finance/Invoices/YYYY/`. Gap-free numbering. Sent invoices are immutable — corrections via **credit note**.
- FIN-04 Payment reminders: before due (−3 days), on due date, +7, +14, +30 → collection task to account owner; +30 escalates to Owner. Messages are templates; first reminder auto-send allowed only if Settings enables it, otherwise reminders are tasks.
- FIN-05 Payments: full, partial, over-payment (creates customer credit), multiple invoices per payment, cheque with "realised" date, bank reference. Payment recording requires Finance role; **never automated** (P-4).
- FIN-06 Refunds and write-offs → approval required (owner).
- FIN-07 Expense types and behaviour:
  | Type | Examples | System behaviour |
  |---|---|---|
  | Monthly recurring | rent, internet, software, cloud, subscriptions, accounting | Recurring record + due-date reminder + payment status |
  | Annual recurring | domains, hosting, licences, insurance, contracts | Renewal date + advance reminders + receipt after payment (lives in Renewals; linked expense on payment) |
  | One-off | equipment, travel, repairs, campaigns, professional services | Expense record + category + receipt + approval |
  | Payroll | salaries, statutory obligations, approved staff payments | Payroll schedule + payment record; local compliance |
- FIN-08 **Every expense must have:** Date + Category + Vendor + Amount + Payment method + Responsible person + Receipt/document + Approval status. Missing receipt allowed only as status "Receipt pending" with a 3-working-day task; blocks month close.
- FIN-09 Approval limits per 5.6 (configurable thresholds).
- FIN-10 Cash flow: upcoming payments (recurring, renewals, payroll, approved expenses), expected receipts (invoices by due date × collection probability), current cash position (bank balances entered/imported), 13-week forecast chart.
- FIN-11 **Monthly close checklist:** all receipts attached; bank and payments reconciled; outstanding invoices chased; P&L and cash-flow reviewed with owner. Close is a workflow: system auto-checks the first three, owner confirms the fourth; closed period becomes locked (edits need owner reopen + audit).
- FIN-12 Bank reconciliation: import bank CSV (Sri Lankan bank formats configurable column mapping), auto-match by amount/reference/date, manual match, unmatched list.
- FIN-13 Simple management P&L (revenue by category/unit − expenses by category), gross/net position. Statutory books remain in the accounting system (export/adapter).
- FIN-14 Accounting adapter: export invoices, payments, expenses, payroll journals as CSV/XLSX in a documented format; Zoho Books adapter interface (`AccountingAdapter.pushInvoice/pushPayment/pushExpense`).
- FIN-15 Budgets per category/month; "within budget" check used by approval rules.

**Scenarios**
- FIN-S1: Invoice draft from deal → Finance approves → sends → status Sent, PDF in Drive, timeline updated.
- FIN-S2: Due date passes unpaid → Overdue; reminder schedule runs; collection task to account owner; +30 days owner escalation.
- FIN-S3: Partial payment LKR 60k of 100k → Partly paid, balance 40k, reminders continue for balance.
- FIN-S4: Overpayment → invoice Paid + customer credit balance; can apply to next invoice.
- FIN-S5: Cheque recorded but bounced → payment reversed, invoice back to Overdue, task to Finance, audit.
- FIN-S6: Need to change a sent invoice amount → edit blocked; create credit note + new invoice.
- FIN-S7: Expense LKR 120,000 from a new vendor → approval routed to Owner; cannot be marked paid before approval.
- FIN-S8: Small recurring software cost within budget → Finance can approve.
- FIN-S9: Recurring rent due on the 5th → expense generated on the 1st (configurable lead time) → payment reminder → receipt capture → mark paid.
- FIN-S10: Month close attempted with 2 expenses missing receipts → close blocked, list shown.
- FIN-S11: Edit attempt on a closed period → blocked unless owner reopens (reason required, audited).
- FIN-S12: USD invoice paid in LKR at a different rate → FX gain/loss line recorded.
- FIN-S13: Sales user tries to open `/finance` → 403; on their deal page sees only payment status badge (C-5).
- FIN-S14: KPI "Expenses with receipt and approval" computes 100% target per month.

### 7.5 Renewals, Subscriptions & Payments (Ch.06)

**Requirements**
- REN-01 Register tracks per kind:
  | Item | Track | Reminder offsets (days before) |
  |---|---|---|
  | Domain | name, provider, renewal date, cost, account owner | 90 / 60 / 30 / 7 |
  | Hosting | provider, plan, renewal date, cost, service owner | 90 / 60 / 30 / 7 |
  | Software / SaaS | product, plan, billing cycle, cost, seats, owner | 30 / 7 (or billing-cycle reminder for monthly) |
  | Contracts | start, expiry, renewal terms, vendor/client | 90 / 60 / 30 |
  | Licences / Assets | licence, warranty or support expiry | 60 / 30 / 7 |
- REN-02 **Renewal workflow stages** with tasks at each:
  **90 days:** review need & price → **60:** confirm budget → **30:** prepare payment → **7:** urgent reminder → **Due:** pay / escalate → **✓ After payment:** mark paid, upload receipt, set next renewal (auto-computed from billing cycle).
- REN-03 **Protect critical assets:** fields + warnings for: registered under a **company-owned account (never personal)** — warning badge if false; auto-renew enabled where safe **and reminders kept as backup** (reminders still fire when autoRenew = true); **who holds login / 2FA** recorded for every provider (credentialHolder, twoFactorHolder, vaultReference).
- REN-04 **Quarterly subscription audit** workflow: list every active subscription → for each: still used? seats used vs paid? cost vs value delivered (1–5)? owner confirmed? → outcomes: keep / reduce seats / cancel. Generates tasks.
- REN-05 Scope covers BIZmaster domains, **Agent BIZny domains**, website hosting, email, CRM, AI services, design/software subscriptions, contracts, other recurring commitments. Category filter for each.
- REN-06 (ADDED) **Client-billable renewals** (hosting/domains BIZmaster manages for clients): at 60 days generate renewal **proposal/invoice draft** to client; client must pay before BIZmaster pays the provider; at 7 days unpaid → escalate (risk of client site going down).
- REN-07 Renewal paid → linked Expense created (category from kind) with receipt; for client-billable, linked to client invoice.
- REN-08 Calendar view + list views "Due ≤ 30 / 60 / 90 days", "Unpaid", "No owner", "Personal account".
- REN-09 First-30-days quick win: a **"Create the renewals register (domains first)"** wizard — bulk add domains (paste list) with WHOIS-style manual fields.

**Scenarios**
- REN-S1: Domain due 2027-03-01 → tasks/reminders fire on 90/60/30/7 days (adjusted to working days), each to the owner; 7-day reminder is `urgent`.
- REN-S2: Due date reached and not paid → escalate to Owner, status `due`; day +1 → `lapsed-risk` red banner on CEO dashboard.
- REN-S3: Auto-renew on → reminders still fire (backup); at 7 days task "Confirm card/balance for auto-renew".
- REN-S4: Paid → receipt upload required → status Paid → next renewal date = renewalDate + cycle; new reminder cycle scheduled.
- REN-S5: Decision "not needed" at 90-day review → requires reason → status Cancelled; cancellation task (turn off auto-renew at provider) created.
- REN-S6: Price increased → new cost recorded at 60-day budget step; if over budget → approval request.
- REN-S7: Renewal with no owner → appears in "No owner" view and system-health; cannot be saved as active without owner (P-2).
- REN-S8: Domain registered to a personal account → red warning + task "Transfer to company account".
- REN-S9: Owner of renewal leaves company → offboarding requires reassignment of renewals and credential/2FA holder.
- REN-S10: Quarterly audit runs on first working day of Jan/Apr/Jul/Oct → audit task to Admin/Ops with the checklist.
- REN-S11: Client-billable hosting: client invoice unpaid at 7 days → escalation to account manager + owner; decision required (pay on behalf / suspend).
- REN-S12: KPI "Renewals paid before due date" = 100% target; any paid-late counts against it.

### 7.6 HR, Assets & Vendor Management (Ch.07)

**Requirements — People**
- HR-01 Employee master record; employment documents (Drive `03 HR/Employee files/<EmpNo_Name>`, restricted sharing); salary/payroll; attendance & leave; performance & training.
- HR-02 **Employee lifecycle:** Recruit → Onboard → Assign role/assets → Attendance & leave → Payroll → Review → Train → Exit.
- HR-03 Recruitment (ADDED, light): open roles, candidates, stages (applied/interview/offer/hired/rejected), offer approval (owner).
- HR-04 **Onboarding checklist:** contract and ID documents filed; company email and role-based access; equipment assigned and recorded; SOP reading and first-week plan. (ADDED: 2FA enabled, password-manager invite, probation review date.)
- HR-05 Leave: types, entitlements, balances, half-day, approval by manager (HR override), team calendar, holidays excluded from counts, overlapping-request check.
- HR-06 Attendance: manual/CSV import from device; late/absent flags (simple).
- HR-07 **Payroll:** monthly run → draft from compensation + allowances + no-pay leave deductions → statutory calcs from config tables (EPF employee/employer, ETF, APIT — rates configurable, flagged "validate with accountant") → HR review → **Owner approval** → Finance records payment → payslips (PDF, emailed, password-protected with NIC last digits — ADDED) → period locked. Export bank transfer file + EPF/ETF schedules (CSV).
- HR-08 **Salary changes → owner approval only**; effective-dated; history kept; never automated.
- HR-09 Performance reviews (cycle, rating, goals) and training records (course, date, cost, certificate).
- HR-10 **Offboarding checklist:** **same-day access removal (mail, CRM, Drive)**; equipment returned and condition noted; tasks and client ownership reassigned; final settlement and exit documents. Exit cannot be completed until all items done. Access removal in-app = immediate session revocation; Google Workspace suspension via Admin SDK (if scope granted) else task to admin with deadline same day.

**Requirements — Assets**
- AST-01 Laptop/phone/equipment register: assigned user, purchase cost/date, vendor, **warranty expiry** (feeds Renewals 60/30/7), condition, return status, assignment history, QR label printing (ADDED).
- AST-02 Asset assignment on onboarding; return on offboarding with condition notes; lost/damaged flow with approval.

**Requirements — Vendors**
- VEN-01 Vendor profile: service provided, contract (Drive), cost & payment terms, renewal/expiry, contacts. New vendor → owner approval (Ch.05 rule). (ADDED: rating 1–5 after each engagement; linked expenses total YTD.)

**Scenarios**
- HR-S1: New hire created → onboarding checklist tasks generated with owners and due dates (before day 1 / day 1 / week 1).
- HR-S2: Day 1 without 2FA → login forces 2FA setup before any page.
- HR-S3: Leave request overlapping an existing approved leave → rejected with message; over balance → only as no-pay with warning.
- HR-S4: Payroll run with a salary change not owner-approved → change not applied; run shows warning.
- HR-S5: Payroll approved → Finance sees "Payroll payment due" in cash flow and on due date a payment task.
- HR-S6: Employee exit date set → offboarding checklist starts; at exit date 17:30 access auto-revoked in app; Google suspension task due same day.
- HR-S7: Exiting employee owns 5 deals, 12 tasks, 3 renewals, 1 laptop → exit blocked until reassigned/returned; final settlement blocked until asset returned or written off with approval.
- HR-S8: Sales user tries to view payroll or another employee's salary → denied (field-level, even via API/export) (Ch.07 rule).
- HR-S9: Asset warranty expires in 30 days → renewal reminder to Admin.
- HR-S10: HR user views an employee → NIC/DOB masked until "reveal" (logged in audit).

### 7.7 Document Management & SOPs (Ch.08)

**Requirements**
- DOC-01 Google Drive shared drive structure created by the app (idempotent "Provision Drive" button):
  `01 Company & Legal` (Registration, Legal, Policies, Board/management docs) · `02 Finance` (Invoices, Expenses, Bank, Tax, Reports) · `03 HR` (Employee files, Contracts, Payroll records, Policies) · `04 Sales` (Proposals, Quotations, Sales material, Templates) · `05 Clients` (Master documents, Contracts, Approvals, Service history) · `06 Projects` (Plans, Requirements, Deliverables, Handover) · `07 Marketing` (Brand assets, Campaigns, Content, Creative) · `08 BIZny` (Product docs, AI agent materials, Demos, Operations) · `09 Vendors & Suppliers` (Records, Contracts, Invoices, Renewals) · `10 Contracts` (Client/supplier contracts, NDAs, Service agreements) · `11 Assets` (Equipment, Warranty, Assignments) · `12 SOPs & Management` (SOPs, Management reports, Strategy, Meeting records).
- DOC-02 **Naming convention** `YYYY-MM-DD_Client_DocType_v1.0` (e.g. `2026-12-05_ClientA_Proposal_v2.1`, `2026-12-10_VendorX_Contract_Signed`). All files the app generates follow it; uploads through the app are auto-renamed (preview shown); a nightly scan flags non-compliant names in managed folders. **Never "final_final2"** — names containing `final` without a version are rejected.
- DOC-03 **Document hygiene:** one owner per folder; version in the name; **shared with groups, not individuals** (app uses Google Groups per role: `sales@`, `finance@`, `hr@`, `ops@`, `management@`; scan flags individual shares); **quarterly clean-up and access review** task.
- DOC-04 Document rule (P-1): CRM stores structured client info; accounting stores financial records; Drive stores actual files. The app stores only `DocumentLink` metadata + Drive IDs.
- DOC-05 SOP library: SOP title, owner, version, review due date (yearly default), linked process; "first three SOPs" seeded as templates: *Lead handling*, *Renewal handling*, *Month-end close* (ADDED choice). SOP reading acknowledgement for new hires.
- DOC-06 Document search (title, client, type, date) and "Linked documents" panel on every record.

**Scenarios**
- DOC-S1: Proposal generated for "Client A" v2.1 on 2026-12-05 → saved as `2026-12-05_ClientA_Proposal_v2.1.pdf` in `04 Sales/Proposals` and shortcut in client folder.
- DOC-S2: User uploads `contract final.pdf` → rename dialog proposes compliant name; cannot save without version/status token.
- DOC-S3: Nightly scan finds a file shared with a personal Gmail → flagged to folder owner + Admin.
- DOC-S4: SOP review date passes → task to SOP owner.
- DOC-S5: Drive API unavailable → upload queued and retried; user sees "Syncing to Drive"; no data loss.
- DOC-S6: HR folder access by a non-HR user via app link → denied (app checks permission before generating a Drive link; Drive ACL also restricts).

### 7.8 Automation & Workflow Engine (Ch.09)

Build a generic **rule engine** (trigger → conditions → actions, with delays measured in working days) and ship these
**system rules** (editable thresholds, cannot be deleted, can be disabled by Owner only):

| ID | Trigger | Actions chain (blueprint) | Extra detail |
|---|---|---|---|
| AUT-1 | New lead | Assign sales owner › First-contact task › Follow-up reminder › Track outcome | Assignment rules; 1-working-day SLA |
| AUT-2 | Meeting completed | Capture notes › Next action › Set due date › Update opportunity | Meeting end time + 1 h → prompt organiser to log outcome; not logged in 1 working day → reminder |
| AUT-3 | Proposal sent | Schedule follow-up › Escalate if no response › Notify owner when overdue | 3 working days / +2 / overdue |
| AUT-4 | Deal won | Create customer/onboarding › Invoice workflow › Project › Internal notifications | OPS-01 steps |
| AUT-5 | Invoice due | Finance reminder › Collection task › Overdue escalation | FIN-04 schedule |
| AUT-6 | Recurring expense due | Generate/schedule expense › Payment reminder › Receipt capture › Mark paid (**human**) | |
| AUT-7 | Renewal approaching | 90/60/30/7-day reminders › Budget review › Payment (**human**) › Receipt › Next renewal date | REN-02 |
| AUT-8 | Project milestone due | Task reminder › Escalate if late › Status update › Management visibility | |
| AUT-9 (ADDED) | Task overdue > 7 days | Escalate to manager/Owner | System-health KPI |
| AUT-10 (ADDED) | Approval pending > 2 / 5 working days | Reminder / escalate | |
| AUT-11 (ADDED) | Health check due (go-live +30, quarterly) | Task to account manager | |
| AUT-12 (ADDED) | Employee exit date set | Offboarding checklist | |
| AUT-13 (ADDED) | Quarter start | Subscription audit, access review, Drive clean-up, management review prep | |
| AUT-14 (ADDED) | Month end | Month-close checklist, monthly review pack | |
| AUT-15 (ADDED) | Proposal validity expired | Status Expired + task | |
| AUT-16 (ADDED) | Backup restore test due (every 6 months) | Task to admins | |

**Safe to automate:** reminders and task creation; status updates and notifications; recurring records and templates;
escalation when overdue.
**Keep human approval (hard-blocked in the engine's action whitelist):** payments and refunds; salary changes;
contractual commitments; pricing and discount exceptions.

**Engine requirements**
- AUT-E1 Idempotent (each event processed once per rule; dedupe key). Retries with backoff; dead-letter list visible to Admin.
- AUT-E2 Dry-run / **test mode** for every rule (Risks: "test each workflow") — shows what would happen on a sample record without side effects.
- AUT-E3 Run log per rule with actions taken; per-record "Automation history" tab.
- AUT-E4 Escalation chain config: owner → manager → Owner/CEO.
- AUT-E5 Kill switch per rule and global (Owner).
- AUT-E6 The action whitelist is code-level; a unit test asserts no rule can call `recordPayment`, `approve*`, `changeSalary`, `acceptContract`, `applyDiscountException`, `issueRefund`.

### 7.9 Dashboards, KPIs & Management Reports (Ch.10)

One dashboard per domain, filterable by period, business unit and owner (respecting permissions). Every KPI tile
links to the underlying list (drill-down).

| Dashboard | Metrics (exact) |
|---|---|
| Sales | New leads, contacted, qualified, meetings, proposals, pipeline value (weighted + unweighted), win rate, closed revenue |
| Finance | Revenue, expenses, gross/net position, outstanding invoices (aging), upcoming payments, recurring commitments |
| Operations | Active projects, completed projects, overdue tasks, milestone status, delivery cycle (won → go-live days) |
| Customers | New customers, active customers, support issues, renewals, churn/lost customers, upsell opportunities |
| HR | Headcount, leave, payroll status, training, performance reviews, open roles |
| Renewals | Upcoming renewals, due within 30/60/90 days, unpaid renewals, renewal value |

**KPI formulas (put in `/src/server/kpi/definitions.ts`, documented in `docs/KPIS.md`)**
- Win rate = Won ÷ (Won + Lost) closed in period (count and value versions).
- Pipeline value = Σ open opportunity potentialValue (LKR); weighted = Σ value × stage probability (configurable defaults: Lead 5, Contacted 10, Qualified 20, Meeting 30, Requirement 40, Proposal 55, Negotiation 75).
- Delivery cycle = median days Deal.wonAt → Project.clientAcceptedAt.
- Churn = clients whose last active service/renewal ended in period and not renewed ÷ active clients at period start.
- Gross position = revenue − direct costs (expense categories flagged direct); net = revenue − all expenses incl. payroll.

**Management cadence (generated review packs, PDF + on-screen)**
| Cadence | Duration | Content generated |
|---|---|---|
| Daily · 10 min | tasks, meetings, urgent payments, overdue follow-ups | CEO "Today" view |
| Weekly · 45 min | pipeline, projects, collections, upcoming renewals, team priorities | Weekly review page; Monday 08:00 email |
| Monthly · 2 hrs | revenue vs expenses, P&L review, KPIs, payroll, recurring costs, customer review | Monthly review pack PDF after month close |
| Quarterly · half day | strategy, targets, pricing, product portfolio, staff performance, major contracts | Quarterly pack + goal reset prompt |

**System-health KPIs (Ch.10, reviewed monthly) — page `/adoption/health`**
| KPI | Goal | Measured as |
|---|---|---|
| Open opportunities with owner + next action + due date | 100% | count complete ÷ open |
| New leads contacted within 1 working day | ≥ 90% | lead.createdAt → first two-way activity |
| Renewals paid before due date | 100% | renewal events paid ≤ due |
| Expenses with receipt and approval | 100% | per month |
| Overdue tasks older than 7 days | trending to 0 | count + 12-week sparkline |
Targets are editable ("calibrate after the first 90 days").

**Scenarios**
- DSH-S1: Sales user opens Finance dashboard → 403. Owner sees all.
- DSH-S2: Admin/Ops user with *limited* finance sees only recurring expenses & renewals widgets.
- DSH-S3: KPI tile click → filtered list matching the number exactly (test: count equality).
- DSH-S4: Monthly pack can only be generated for a closed month (or marked "provisional").

### 7.10 Roles, Permissions & Governance (Ch.11) — see Section 11 for the full matrix.

### 7.11 Setup & Adoption centre (Ch. ★, 12, 13, 14) — ADDED as product features

- ADP-01 **Maturity path** widget: levels 1 Memory-based → 2 Tool-based → 3 Process-based → 4 Automated → 5 Insight-driven. Level computed from facts: L3 when pipeline stages + required fields + owners configured; L4 when ≥ 6 system automations enabled and running 30 days; L5 when one full quarter of clean data (system-health ≥ targets) + monthly packs generated. Target: **level 4 within ~6 months**. Warn if the user enables dashboards before processes ("skipping levels" risk).
- ADP-02 **First 30 days checklist** (interactive, owner + assignees):
  - Week 1: appoint a system owner; list every tool and where data lives (tool inventory form); create the renewals register (domains first); enable 2FA on all accounts.
  - Week 2: define pipeline stages and required fields; set up Drive structure and naming rules; agree roles and access matrix; choose accounting/payroll approach with accountant.
  - Week 3: configure CRM and import a clean lead list; build the CEO dashboard v1; move tasks from Keep/Google Tasks; write first three SOPs.
  - Week 4: train the team; go live on CRM + tasks; run the first weekly review from the dashboard; collect feedback and fix pain points; plan Finance phase.
- ADP-03 **Decide now / Start this week / Review at day 90** cards (Ch.14): name the system owner; confirm accounting/payroll approach; approve the 16-week plan · renewals register; 2FA on all accounts; pipeline stages and fields · system-health KPIs; team adoption feedback; adjust roadmap and targets.
- ADP-04 **16-week rollout tracker** (Gantt) seeded with the blueprint plan (Section 15 table), each phase with deliverables as checklist items.
- ADP-05 **Risk register** seeded with the six risks: Low adoption, Tool sprawl, Dirty data, Over-automation, Access creep, Key-person risk — each with symptoms, mitigation, owner, status, review date.
- ADP-06 **Tool inventory / tool-sprawl control:** every external tool must have owner + reason + data stored + system-of-record category; new tool requests go through owner approval.
- ADP-07 **Adoption feedback** form (in-app, anonymous option) and usage analytics per user (logins, records created, tasks closed) to detect "team keeps using chats".
- ADP-08 **90-day success measures** panel: 0 missed renewals or deadlines · 100% open deals with next action · 1 place to find any document or record · ≤ 5 min for the owner to see today's priorities.

### 7.12 Data import & migration (ADDED, supports P-6)
- IMP-01 CSV/XLSX import for leads, companies, contacts, clients, renewals, assets, vendors, employees, open invoices.
- IMP-02 Steps: upload → column mapping → validation (required fields, formats, +94 phone normalisation, dates) → **duplicate detection** → owner assignment (bulk) → preview with errors → commit → import report (downloadable). Rollback of an import batch within 24 h.
- IMP-03 Google Tasks API importer; Keep (Takeout JSON) importer → draft tasks.
- IMP-04 Imported records tagged `importBatchId`.

### 7.13 Integrations summary
Google SSO, Gmail (send + read for timeline), Calendar (2-way), Drive (provision, upload, link, ACL scan), Admin SDK
(optional: suspend user), Google Groups; Accounting adapter (export / Zoho Books); WhatsApp Cloud API (optional
notifications + lead webhook); website lead webhook (HMAC-signed). All tokens encrypted at rest; integration health
page with last-sync status.

---

## 8. Client portal (ADDED — optional, build last, behind feature flag)
Clients log in (magic link) to: view and approve proposals, sign off scope, record acceptance, view invoices & pay
status, raise support tickets, download handover docs. Every approval captured here satisfies the matching definition
of done (scope sign-off, client acceptance) with timestamp + IP in audit.

---

## 9. Reports & exports
- Every list view: CSV/XLSX export (respecting field-level permissions; exports are audited).
- Standard reports: aging report, collections report, expense by category/vendor, renewals calendar, pipeline report, win/loss by reason, project status report, leave report, payroll summary (restricted), asset register, vendor spend.

---

## 10. KPI and dashboard data rules
- KPIs computed by scheduled job nightly into `KpiSnapshot` + live queries for "today" tiles.
- All dashboard queries go through the same policy layer as lists.
- Illustrative data must never appear in production; the seed's demo data lives only in `demo` environment.

---

## 11. Roles, permissions & security (Ch.11)

### 11.1 Access matrix — exactly as blueprint (F = Full, L = Limited / assigned only, – = No access)

| Role | Mgmt | CRM | Finance | HR / Payroll | Projects | Docs |
|---|---|---|---|---|---|---|
| Owner / CEO | F | F | F | F | F | F |
| Admin / Operations | L | L | L | – | F | F |
| Sales | – | F | – | – | L | L |
| Finance | L | L | F | L | – | L |
| HR | – | – | – | F | – | L |
| Project team | – | – | – | – | L | L |

### 11.2 Meaning of "Limited / assigned only" per cell (implement as record-scope policies)
- **Admin/Ops → Mgmt:** own tasks + tasks delegated to/by them + team tasks; can create reminders; no private owner tasks, no goals/decisions marked confidential.
- **Admin/Ops → CRM:** read companies/contacts/clients and won deals (for onboarding); no edit of opportunities; no pipeline value reports.
- **Admin/Ops → Finance:** recurring expenses, renewals payments preparation, vendor bills entry (draft); no revenue, P&L, payroll.
- **Sales → Projects / Docs:** projects of clients where they are deal owner (read + comment); Docs: `04 Sales`, client folders of their accounts.
- **Finance → Mgmt:** finance-related tasks/approvals assigned to them. **Finance → CRM:** read-only companies, contacts, deals (won) for billing (cannot edit opportunities). **Finance → HR/Payroll:** payroll runs (amounts) and payment, statutory exports; no performance reviews, no personal documents except bank details. **Finance → Docs:** `02 Finance`, `09 Vendors`, `10 Contracts`.
- **HR → Docs:** `03 HR`, `12 SOPs`. **Project team → Projects:** projects they are members of; **Docs:** those projects' folders + `12 SOPs`.
- Every user always sees their **own** tasks, own leave, own payslips, own assets (self-service), regardless of module access.
- Matrix and scopes are editable in `/admin/roles` (Owner only), with a visual matrix editor identical to the blueprint table (full / half / empty circle icons). Changes audited.

### 11.3 Governance essentials
Standardised naming conventions, required fields, role-based access, approval rules, document version control,
backups, periodic access reviews, clear ownership for every recurring process (every AutomationRule, RecurringExpense,
RenewalItem, Sop has an owner; ownerless items reported).

### 11.4 Security & data protection
- **Access:** 2FA (TOTP) for everyone, enforced at login, backup codes; individual logins — **no shared accounts** (one email = one user; detect simultaneous logins from distant IPs → alert); **password manager** for company accounts (app stores only vault references); session timeout 8 h, idle 60 min; login rate-limiting and lockout after 5 failures (15 min); step-up 2FA for money/salary/role actions.
- **Resilience:** scheduled encrypted backups of DB nightly (pg_dump → off-site storage, 30 daily / 12 monthly retention); Drive is backed by Google; **test a restore twice a year** (RestoreTest record + AUT-16); **two admins so no single point of failure** — system blocks demoting/deactivating the last-but-one Owner/Admin and shows a banner if fewer than 2 active admins.
- **Compliance:** **quarterly access review** workflow (generate list of users × roles × special grants → Owner confirms/revokes each → completion recorded); **audit trail on sensitive records** (5.8); review customer/staff data handling against **Sri Lanka Personal Data Protection Act No. 9 of 2022**: consent records for marketing contact, privacy notice link, data subject requests (access, correction, erasure) workflow with deadlines, retention policy per entity (configurable; e.g. lost leads anonymised after 24 months), data export for a subject, breach-incident log.
- Field-level encryption (AES-256-GCM, key from env/KMS) for NIC, DOB, bank details, salary amounts.
- OWASP ASVS L2 baseline: CSRF protection, strict CSP, secure cookies, input validation with Zod, parameterised queries (Prisma), file-upload type/size checks, SSRF-safe webhooks (HMAC), dependency scanning in CI, secrets only in env.
- Footer note on compliance screens: *"Legal and statutory points are general guidance. Confirm requirements with your legal and accounting advisors."*

### 11.5 Security scenarios
- SEC-S1: User without 2FA logs in → forced setup, no other route accessible.
- SEC-S2: Owner tries to deactivate the second-to-last admin → blocked.
- SEC-S3: Role changed from Finance to Sales → next request already uses new permissions (no stale cache > 60 s); audit entry.
- SEC-S4: API call to `/api/hr/employees/:id` by Sales → 403 and audit "denied" entry.
- SEC-S5: Export of payroll CSV → requires step-up 2FA; audited.
- SEC-S6: Quarterly access review not completed in 10 working days → escalate to Owner.
- SEC-S7: Data subject erasure request for a lost lead → personal fields anonymised, aggregates kept, audit shows request ID.

---

## 12. Non-functional requirements
- Performance: P95 page TTFB < 500 ms on lists ≤ 10k rows; CEO dashboard < 2 s; pagination + server-side filtering everywhere.
- Availability target 99.5%; graceful degradation when Google APIs fail (queue + retry + banner).
- Accessibility WCAG 2.2 AA; full keyboard navigation; visible focus ring in `--ring`.
- i18n-ready (English default; strings in `messages/en.json`; Sinhala/Tamil can be added later — ADDED).
- Formatting: dates `DD MMM YYYY`, currency `LKR 1,250,000.00`, phone `+94 7X XXX XXXX`.
- Mobile: all "My Day", task, activity logging, expense with receipt photo capture, leave request and approval flows work one-handed on phone (PWA, camera upload).

---

## 13. Seed data
`prisma/seed.ts` creates (demo env only for sample business data):
- Roles + access matrix (11.1/11.2), approval rules (5.6), automation system rules (7.8), lost reasons, lead sources, expense categories, leave types, Sri Lankan holiday table for the current year (placeholder list flagged "verify"), business units (5.3), service catalog (CRM-08), Drive folder map (DOC-01), project templates (website, ERP, chatbot, branding), SOP templates (3), risks (ADP-05), rollout phases (Section 15), first-30-days checklist (ADP-02).
- Demo: 2 owners/admins, 2 sales, 1 finance, 1 HR, 3 project team; 30 leads across stages; 8 clients; 5 projects; 20 invoices in different states; 25 renewals (domains incl. Agent BIZny, hosting, SaaS, contracts, warranties); 15 assets; 10 vendors; 9 employees; one closed and one open month. The CEO dashboard should reproduce the blueprint preview pattern (e.g., 3 overdue tasks, 2 meetings today, 4 pending approvals, 5 renewals ≤ 30 days).

---

## 14. Testing requirements
- Unit tests for: working-day calculator (weekends, holidays, Fri-evening lead), naming convention generator/validator, numbering, money/FX, payroll calcs (with configurable rates), stage exit criteria, approval routing, automation whitelist (AUT-E6), KPI formulas.
- Integration tests (test DB) for every scenario ID in Section 7 and 11.5 (`describe('CRM-S5 …')`).
- E2E (Playwright) golden path: **Lead → Contact → Qualify → Meeting → Requirement → Proposal → Negotiation → Won → Invoice → Payment → Onboard → Deliver → Support → Renew → new opportunity** (the 13-stage operating model) with role switching (Sales, Finance, PM, Owner).
- E2E for: offboarding with blockers; renewal 90→paid cycle (time-travel via fake clock); month close; access matrix (each role hitting each module route → expected 200/403 table-driven test generated from 11.1).
- Google APIs mocked in tests via an adapter interface; a separate `npm run test:google` smoke test against a sandbox Workspace.
- CI fails under 80% coverage of `/src/server`.

---

## 15. Build milestones (aligned to the blueprint's 16-week plan)

Blueprint phases & schedule (seed into the rollout tracker too):
| Phase | Weeks | Focus | Deliverables |
|---|---|---|---|
| 1 Blueprint | W1–W3 | Data structure & processes | Fields, statuses, owners, naming rules, approval rules, SOP map |
| 6 Renewals (pulled forward, quick win) | W2–W6 | Domains, hosting, software, contracts | Renewal database, reminders, payment workflows, receipts |
| 2 Core setup | W3–W7 | CRM + management + tasks | Leads, pipeline, activities, CEO dashboard, task/reminder framework |
| 3 Finance | W6–W10 | Billing, expenses, payments | Invoices, collections, recurring expenses, payment calendar, finance dashboards |
| 4 Operations | W8–W12 | Projects & client lifecycle | Onboarding, project templates, delivery stages, after-sales |
| 7 Automation | W9–W15 | Triggers, alerts, escalation | Triggers, alerts, recurring records, escalations, integrations |
| 5 HR & assets | W11–W14 | People & company property | Employee master, leave/payroll workflows, asset & warranty records |
| 8 Reporting | W13–W16 | KPI dashboards & review pack | KPI dashboards, monthly review pack, quarterly management review |

**Important (blueprint):** finalise system design before large-scale data migration — clean master data and clear
ownership matter more than software.

**Claude Code milestones** (each ends with: migrations, seed, tests green, TRACEABILITY updated, short demo notes in
`docs/CHANGELOG.md`, then stop for review):

- **M1 Foundation** — scaffold, design tokens, app shell (sidebar per module, theme toggle, command palette shell), auth + Google SSO + mandatory 2FA, RBAC/policy layer + access matrix (11), audit log, settings, working-day calendar, numbering, notifications core, approvals engine, domain events + pg-boss worker skeleton, System-of-Record page. *Tests: SEC-S1..S5, access-matrix table test, workdays.*
- **M2 Renewals quick win** — REN-01..09, renewal wizard, reminders 90/60/30/7, after-payment flow (linked expense draft), quarterly audit, protect-critical-assets warnings. *Tests: REN-S1..S12.*
- **M3 Command Centre + CRM** — tasks/reminders/goals/decisions, CEO dashboard v1 (tiles, pipeline chart, needs-attention), My Day, CRM full pipeline with exit criteria, speed standard timers, proposals + PDF + Drive naming, Gmail/Calendar sync, lead webhook, duplicates, Google Tasks/Keep import. *Tests: MGT-S*, CRM-S*.*
- **M4 Finance** — invoices, payments, credit notes, reminders, expenses + approvals, recurring expenses, budgets, bank reconciliation, cash flow, month close, accounting export. *Tests: FIN-S*.*
- **M5 Operations** — Deal-won automation (OPS-01), onboarding, templates, delivery stages with DoD, milestones, handover pack, health checks, support tickets, lessons learned, lifecycle view. *Tests: OPS-S*.*
- **M6 Automation engine UI** — rule builder, test mode, run logs, escalation config, all AUT-1..16, kill switch, whitelist test. *Tests: AUT-E1..E6.*
- **M7 HR, Assets, Vendors** — employee master, onboarding/offboarding, leave, attendance, payroll with owner approval + payslips, performance, training, recruitment, assets, vendors. *Tests: HR-S*.*
- **M8 Documents** — Drive provisioning, naming enforcement, ACL scans, SOP library, hygiene jobs. *Tests: DOC-S*.*
- **M9 Dashboards & reviews** — six domain dashboards, KPI definitions, review packs (daily/weekly/monthly/quarterly), system-health page, reports & exports. *Tests: DSH-S*.*
- **M10 Adoption, security hardening & launch** — maturity path, first-30-days, rollout tracker, risk register, tool inventory, success measures, PDPA workflows, backups + restore-test, access review workflow, import wizard polish, performance & accessibility pass, client portal (flagged), deployment docs (`docs/RUNBOOK.md`: deploy, backup, restore, rotate keys, add holidays, onboard user, offboard user).

---

## 16. Traceability matrix (seed for docs/TRACEABILITY.md)

| Blueprint item | Requirement IDs |
|---|---|
| Executive summary — 7 control areas (Mgmt, CRM, Finance, Ops, HR&Assets, Documents, Automation) | MGT-*, CRM-*, FIN-*, OPS-*, HR-*/AST-*/VEN-*, DOC-*, AUT-* |
| Core principle | P-2, ADP-08, empty states (4.2) |
| Six design principles | P-1..P-6 |
| Maturity path (levels 1–5, level 4 in 6 months) | ADP-01 |
| Architecture & technology layers | 3.1, C-3, 7.13 |
| System of record map (10 rows) + rule of thumb | SOR-1..10, 5.1 |
| CEO control areas + daily/weekly/monthly view + dashboard preview | MGT-01..11 |
| Lead lifecycle (8 stages), exit criteria, speed standard, record fields, next-action rule | CRM-01..14, CRM-EXIT |
| Client lifecycle, delivery checklist + DoD, handover pack, health check, feedback loop | OPS-01..11 |
| Revenue/expenses/cash flow, expense types, invoice-to-cash, expense fields, approval limits, monthly close | FIN-01..15, 5.6 |
| Renewal items/reminders, workflow 90→paid, protect critical assets, quarterly audit, scope | REN-01..09 |
| People/assets/vendors, employee lifecycle, role-based restriction, onboarding/offboarding, EPF/ETF/tax note | HR-01..10, AST-01..02, VEN-01 |
| 12-folder structure, naming convention, hygiene, document rule | DOC-01..06 |
| 8 automation flows, safe-to-automate vs human approval | AUT-1..16, AUT-E1..E6, P-4 |
| 6 dashboards, management cadence, system-health KPIs | 7.9, ADP-08 |
| Access matrix, governance essentials, security (access/resilience/compliance), PDPA | 11.1–11.5 |
| 16-week roadmap + migration warning | Section 15, ADP-04, IMP-* |
| Risks & mitigations, first 30 days, 90-day success measures | ADP-02, ADP-05..08 |
| Final operating model (13 stages), strategic stack, decide now/start/review | OPS-11, C-3, ADP-03 |

---

## 17. Coding rules for Claude Code
1. TypeScript strict; no `any` without a justified comment. Zod at every boundary.
2. Business logic only in `/src/server/services`; every service function starts with a policy check.
3. Money: `Prisma.Decimal` + helper `money.ts`; never JS floats. Store currency + fxRate on every monetary record.
4. Dates: store UTC; use `date-fns-tz` with `Asia/Colombo`; all "working day" maths via `workdays.ts`.
5. Every mutation: audit log + domain event in the same DB transaction (outbox).
6. Required-field rules (P-2) enforced in DB constraints where possible (check constraints) **and** service layer.
7. No secrets in code or seed; `.env.example` lists every variable with comments.
8. UI uses only design tokens from Section 4 — no hard-coded hex values in components (lint rule).
9. Each feature ships with loading, empty, error and no-permission states.
10. Write migrations, never edit applied ones. Seed is idempotent.
11. Conventional commits (`feat(crm): CRM-07 speed standard timers`). One milestone = one branch + PR description listing requirement IDs done.
12. When a requirement is ambiguous, choose the option that best protects P-1..P-6, record it in `DECISIONS.md`, and continue — do not stop to ask unless it is a money/legal/irreversible decision.
13. Before ending each milestone, run: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e` and paste the summary.

---

## 18. Definition of done for the whole product
- Every requirement ID in Section 16 is `done` in TRACEABILITY.md with at least one passing test.
- The golden-path E2E (13 stages) passes for all roles.
- The access-matrix test proves every role/module combination of Section 11.1.
- The owner can log in, see today's priorities on one screen in under 5 minutes, and nothing in the business needs to be remembered personally: **the system remembers the process — what happened, who owns the next action, when it is due, what must be paid, what must be renewed, what must be delivered and what needs management attention.**





## Login: http://localhost:3000
Password for all demo accounts: _QS26FSVNFs5AdtwFzewTEUhmADsyD3a

Role	Email
Owner	owner@demo.bizmaster.local
Admin	admin@demo.bizmaster.local
Sales	sales1@demo.bizmaster.local, sales2@demo.bizmaster.local
Finance	finance@demo.bizmaster.local
HR	hr@demo.bizmaster.local
Project team	pm1@demo.bizmaster.local, pm2@demo.bizmaster.local, pm3@demo.bizmaster.local