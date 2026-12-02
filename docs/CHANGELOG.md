# Changelog

## Send proposals and invoices to the client (2026-12-02)

DECISIONS.md E-93. **Send to the client** on a proposal, on each issued invoice of a project, and on Finance's invoice
page. The client's email and WhatsApp number are filled in from the contact.

- **Send by email** attaches the PDF. It needs a mail server: set `SMTP_URL` in `.env` (for Google Workspace,
  `smtps://you%40bizmastersolutions.lk:APP-PASSWORD@smtp.gmail.com:465`) and `MAIL_FROM`.
- **Send on WhatsApp** opens WhatsApp with the message and a private link to the PDF (works for 30 days); press send.
- Sending a draft proposal marks it Sent. Revisions now read "New proposal N — small change / big change".
- No database change.

## Projects, Delivery, and planned invoice dates (2026-12-02)

DECISIONS.md E-89, E-90, E-91, E-92.

- In CRM, **Opportunities are now called Projects**. In Operations, **Projects are now called Delivery**. Only the
  names change; links, numbers (OPP-, PRJ-) and history stay the same.
- **Companies** is no longer in the sidebar. Open a company from its project, an invoice or search (Ctrl/⌘ + K).
- A proposal's revisions now read **New proposal 1, 2, …** instead of v1.0 / v1.1 (E-92).
- On a won project's Invoices card, set an invoice's **Issue date** (e.g. the final 50% on the day the work ends). On
  that day it can be issued and you get a task; the due date moves with it.

## No second 2FA code; clearer instalments (2026-12-02)

DECISIONS.md E-87, E-88.

- The **"Confirm it's you" code is no longer asked** before approving, paying, exporting or changing roles. Signing in
  still needs the authenticator code.
- The deal's **Invoices** card shows the deal value and payment terms, and each invoice's part (e.g. 50% advance). The
  go-live instalment can be issued once the client accepts go-live.

## Invoices on the deal page, payment slips and sidebar badges (2026-12-02)

DECISIONS.md E-84, E-85, E-86.

- **Mark won** now makes the client, project and invoices straight away (no need to wait for the worker). A won deal
  without invoices shows **Create the invoices now**.
- Every invoice has **Print / save PDF** (drafts print as a "Draft invoice" preview). On an issued invoice, upload the
  client's **payment slip** (photo or PDF); Finance is told and sees it on the invoice.
- When Finance records a payment, the commission entries appear at once too.
- The written **requirement is optional**. Qualified still needs the value and close date, and Mark won fills them in
  from the deal.
- **Sidebar badges**: each module shows how many unread notifications are waiting in it.
- Other background jobs (reminders, escalations, schedules) still need `pnpm worker` running. No database change.

## Mark won without a contract (2026-12-02)

DECISIONS.md E-82. **Mark won** no longer requires the signed contract. Payment terms, the final value and the services
sold are still required. Attach the contract (PDF or Drive link) when you have it. No database change.

**Mark won is filled in from the proposal** (E-83): the products, the final value (before tax) and the currency come from
the accepted proposal, or the latest one sent. Change anything the client agreed differently.

When something is still missing, Mark won (and the Stage card) now lists each item with where it is filled in and a
**Fill it in** button that opens that section and puts the cursor in the field, instead of one long "Not yet: …" line.

## From Mark won to commission (2026-12-02)

DECISIONS.md E-80, E-81. After **Mark won**, the opportunity page lists the deal's invoices. The salesperson presses
**Issue and email to the client** (authenticator code needed): the invoice gets its number and goes to the client, and
Finance is told, with a task to confirm the money. When Finance records the payment of the **advance**, and later the
**full payment**, commission entries are made for approval:

- Salesperson: Commission %. Management team: Management OR %, shared equally. Operation team: Operation commission %,
  shared equally. All of the part paid, before tax. Partner commission comes from each partner's terms, as before.
- **Set up (Owner):** Settings > Commission and pay approval (the new field is Operation commission on sales). 0 = none.
- Entries wait for Finance (and the CEO above the limit). Incentives are still entered by hand.
- New automation rule AUT-17 (Admin > Automations): run `pnpm db:seed` once so it shows there. No database change.

## A shorter CRM board (2026-12-02)

DECISIONS.md E-79. The pipeline board at **CRM** has four columns: New lead, Qualified, Proposal / quotation and Negotiation.
Contacted, Meeting / visit and Requirement are gone. Moving a lead to **Qualified** now also asks for the requirement,
potential value and expected close date; a meeting is no longer required. Leads already in the old stages appear in New
lead (Contacted) or Qualified (Meeting / visit, Requirement). No database change.

## Pipeline steps (2026-12-02)

DECISIONS.md E-78. **Command Centre > Pipeline** now shows the owner's structure: Lead → Qualified lead → Sale confirmed →
Advance payment → Full payment, with **Follow-up** (proposal or quotation sent, waiting for the customer) beside Qualified
lead and **Payment follow-up** (deal won, nothing paid, an invoice past its due date) beside Sale confirmed. Click a step
to filter the list. The ten stages are still listed underneath, and each belongs to one step. No database change.

## Where sales go, on the Finance tab (2026-12-02)

DECISIONS.md E-77. **Command Centre > Finance** now opens with the owner's structure: the month's sales → Company /
Sales / Expenses, and the Sales share → Salesperson, Management (OR), Operation and Partner commission. Each box shows
what actually happened and, once the split is set, the plan and how much is left or over. A new **Management team**
table sits between Sales and Operation; its commission column is "OR commission".

- **Set up (Owner):** Settings > Where sales go (Finance split): Company, Sales and Expenses %, then the four team %.
  Each group adds up to 100. Settings > Commission and pay approval: Management OR commission on sales %.
- A plan or a suggestion pays nothing; pay entries and partner payouts are approved as before.
- CSV and PDF exports start with the two split tables. No database change.

## Management team on the HR tab (2026-12-02)

DECISIONS.md E-76. **Command Centre > HR** now lists a **Management team** first, then Sales, Back office and Admin. An
employee goes there when their department is Management (or Executive, Directors, Board, Leadership); those people were
in the Admin team before. CSV and PDF exports carry the new table. No database change.

## Sales ranking (2026-12-01)

DECISIONS.md E-75. **Command Centre > Sales ranking** (`/ranking`), open to everyone: salespeople by successes, with their sales
value, for this month, quarter, year or all time. A success is a won deal whose advance the client has paid. No client
names or deals are shown. No database change. Tests: `tests/integration/ranking.test.ts` (6).

## Old files and readable download errors (2026-12-01)

DECISIONS.md E-74. A file saved before 29 November 12:58 could not be opened on Netlify ("500"): it is on the disk of the
computer that made it. **To restore:** on that computer, `pnpm files:restore` (shows what it would do), then
`pnpm files:restore --apply`. Until then the download says why it can't open, and any unexpected error is logged.

**Fixed:** a salesperson's Sales dashboard had lost Leads contacted, Qualified and Meetings (E-73). No database change.

## Salespeople see only their own work (2026-12-01)

DECISIONS.md E-73. When a salesperson signs in, the CRM shows their own leads, opportunities, proposals, activities, companies
and contacts, and nobody else's. The same holds for edits, PDFs, files, documents and the Sales dashboard.

- The lead of a sales team also sees their team (Admin > Users > Sales teams). The Owner sees everything, as before.
- A lead a salesperson adds is theirs. Website and WhatsApp leads are still shared out in turn.
- To hand work over, the Owner changes the opportunity's owner; the new owner then sees it and the old one doesn't.
- No database change. Tests: `tests/integration/own-work.test.ts` (9), with several sessions open at once.

## PDFs on Netlify (2026-12-01)

DECISIONS.md E-72. **Fixed:** Generate PDF answered "500 Internal Server Error" on Netlify. Two files the PDF library loads
were not shipped with the function; every PDF was affected (proposals, invoices, payslips, review packs, exports). The S3
client added earlier today had the same gap and is now bundled, and loaded only when a bucket is set up.

- New check: `pnpm build && pnpm pdf:trace` (in CI) renders a PDF from only the files that ship. No database change.

## Files in an S3 bucket (2026-12-01)

DECISIONS.md E-71. New files (sent proposals, invoices, credit notes, receipts, contracts, uploaded documents) are saved in
a private S3 bucket; the database keeps the record. Who may open a file, and the audit of it, is unchanged.

**Set up:** create a private bucket (Block Public Access on, versioning on) and an access key that may only `s3:PutObject`
and `s3:GetObject` on `arn:aws:s3:::<bucket>/*`. Set `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`
on the host (and `S3_ENDPOINT` for a service other than AWS), then redeploy. Until then files stay in Postgres, as now.

- Files saved earlier stay where they are and still open. Keep the variables set: files in the bucket can't be read without.
- Draft proposals, payslips, review packs and exports are still made on request and not stored.
- No database change. New dependency: `@aws-sdk/client-s3`.
- Printing: a touchscreen laptop now gets the print dialog too, not a download (E-70).
- Tests: `tests/integration/file-bucket.test.ts`, with the real AWS client against a stand-in bucket.

## Print dialog for generated PDFs (2026-12-01)

DECISIONS.md E-70. **Generate PDF** on a draft proposal, **PDF** on every Command Centre tab, and the PDF link on payslips
and review packs now open the browser's print dialog, to print or to "Save as PDF" under the document's own name.

- A draft proposal also shows **Download** once generated, for the original file. Ctrl-click a payslip or review-pack link
  to view the PDF in a tab.
- Phones, tablets and browsers that can't print a PDF from a page save the file, as before.
- Unchanged: CSV exports, stored files (the invoice PDF, receipts, documents) and "Generate PDF and send" on invoices.
- CSP: `frame-src 'self' blob:` (no other directive changes). No database change.
- Tests: `tests/unit/print-pdf.test.ts`. Checked in Chrome 158 on a production build: the dialog opens with the proposal,
  the proposal, review pack and Clients export print the right document and name, a refusal is shown, a phone downloads.

## Command Centre: Partners, partner pay and Today for Admin (2026-11-30)

Guide v1.1, pages 16A, 16F, 16G, 16H and 21; DECISIONS.md E-69.

- **Partners** (Owner, Admin/Ops, Finance): sales, orders, delivery against the SLA, earned, paid and payable per partner;
  terms (Owner), orders (Operations), adjustments, held lines and payouts (Finance, two people, and the CEO above the limit).
- Commission is earned as the client's cash arrives and taken back when a cheque bounces or a deal is cancelled.
- **Finance** has the partner team; **Operation** a partner column; **Sales** a partner filter; the CEO's Today shows what is
  owed to partners; **Today** is a tab for Admin/Ops, without revenue.

**Set up (Owner):** Partners > Add a partner, then their terms. Nothing is preset, and without terms no order can be given.

**Not included:** partner API connections, provisioning errors and the partner portal. A client refund is a manual adjustment.

**Deploy:** `pnpm exec prisma db push` first (five new tables; `StaffPayment.employeeId` becomes optional, `partnerId` is new).

## Command Centre: Finance tab (2026-11-30)

Guide v1.1, page 16H; DECISIONS.md E-67. **Finance** (Owner and Finance) shows salary, commission, incentive, bonus and
promotion per person and month, for the sales team and everyone else, with a suggested commission and pay entries:
add, approve (Finance, and the CEO for a bonus or above the limit), reject or withdraw, correct, record as paid.

**Set up (Owner):** Settings > Commission and pay approval. Both start at 0: no suggestion, and every entry needs the CEO.

**Not included:** the partner team (E-65). Recording an entry as paid moves no money and books no expense.

**Fixed:** a table header could print alone at the foot of a PDF page; the browser tests expected the removed migrations.

**Deploy:** `pnpm exec prisma db push` first (one new table and two enums; no existing table changes).

## Command Centre v2 (2026-11-30)

Guide v1.1, pages 16A–16I; DECISIONS.md E-60..E-65. `/command` now has tabs, shown by role:

- **Pipeline** — ten stages with count and value, worked out from what has happened; side exits; reassign a lead.
- **Business / Sales** — Performance (funnel by team and member, prospect mix, operation stage) and Sales (monthly,
  cumulative, by product, with a Monthly | Cumulative switch).
- **Operation** — projects in four states with alerts. **Clients** — stage, services, balance, next payment.
- **HR** — three teams with leave and attendance, every view audited. **Renewals** — by window (90 / 60 / 30 / 7).
- **Expenses** — by approval status, plus the recurring schedules.
- Today (Owner) also shows revenue this month, receivables and the open pipeline.

Every tab has a JSON endpoint (`GET /api/dashboards/admin/{tab}?period=`) and exports to CSV and PDF with a 2FA
step-up and an audit entry. Sales teams are managed on Admin › Users (Owner).

**Fixed:** a corrected copy of an advance or interim invoice became "final"; negative percentages in a CSV export
were written as text.

**Not in this release:** the Partners and Finance (pay) tabs (E-65), and replacing the CRM's eight stored stages (E-64).

**Deploy steps, in this order** — the new code can't read the database before the first one:

1. `pnpm exec prisma db push` with the hosted `DATABASE_URL` (additive: new columns, one table, two enums).
2. `pnpm upgrade:command-centre` to see what it would change, then again with `--apply`.
3. Deploy. Locally: `pnpm exec prisma generate`, then restart `pnpm dev`.

## Proposals: Generate PDF without sending (2026-11-29)

DECISIONS.md E-59. A draft proposal now has **Generate PDF** (downloads the PDF; nothing is saved, emailed or
changed — it stays Draft) and **Mark as sent** (after you have sent it yourself: files the PDF in Documents, sets
Sent, schedules the follow-up). Proposals are no longer emailed by the system. An over-threshold discount still needs
the Owner's approval before either button appears or works (CRM-09). Invoices are unchanged.

If the PDF can't be made, the reason is shown under the button (not saved by the browser as `pdf.txt`), and an
unexpected failure is logged on the server as `proposal PDF failed` with the proposal id and the error.

- Tests: `tests/integration/crm.test.ts` (+1). Checked on a production build (`next start`, no writable disk): the
  download is a valid PDF and the draft stays Draft; Mark as sent files it and the filed copy downloads from Postgres.

## PDFs and files on serverless hosts (2026-11-29)

DECISIONS.md E-58. On Netlify, "Generate PDF and send" answered "Something went wrong".

- **PDF fonts and artwork are embedded in the bundle** (`src/pdf/assets.generated.ts`, `pnpm pdf:assets`) instead of
  being read from `public/` and `node_modules/` at runtime, which a serverless function doesn't have.
- **File bytes are stored in Postgres** (new model `StoredFileContent`) instead of on local disk, which a serverless
  function can't write or keep. Uploads and generated PDFs both use it; files saved to `FILE_STORAGE_DIR` before
  this change still download.
- `pnpm build` runs `prisma generate` first: Netlify restores a cached `node_modules`, whose Prisma client was built
  for the old schema ("'content' does not exist in type StoredFileCreateInput").
- **Deploy step:** apply the schema change to the hosted database (`pnpm prisma db push` with its `DATABASE_URL`).
- Tests: `tests/unit/pdf-assets.test.ts` (2), `tests/integration/files.test.ts` (3).

## Branded documents (2026-11-29)

DECISIONS.md E-56. Every generated PDF — invoices, credit notes, proposals, payslips, review packs — now carries the
BIZmaster letterhead (`public/Picture2.png`), the watermark (`public/Picture1.png`), a large purple title, purple-header
tables, the Biz-units footer and page numbers. Proposals use the approved bill layout. Verified by rendering every
document type (including a three-page invoice) and the PDF-producing integration suites.

**Also fixed:** a connection-pool deadlock under concurrent number allocation (E-55) — read through the transaction,
never the shared client, inside a transaction.

## Several sources and business units on a lead (2026-11-28)

DECISIONS.md E-54.

- The New lead form ticks any number of **sources** and **business units**; the opportunity form any number of units.
  The first ticked (top of the list) is the main one: auto-assignment, leads by source and revenue by unit use only it.
- New columns `Lead.extraSourceIds`, `Opportunity.extraUnitIds` (`text[]`, default empty). Unknown or inactive
  sources / units are rejected.
- The leads table lists every source; the opportunity page shows its business units.
- Sales dashboard unit filter: counts match any ticked unit, money stays with the main unit. **Fixed** a crash of that
  filter (the lead count used a relation that does not exist).
- Tests: `tests/integration/crm-multi.test.ts` (5). Full run: Vitest 856/856, Playwright 173 passed (2 skipped by
  design).

## Faster pages on a distant database (2026-11-28)

DECISIONS.md E-53. Measured against the Neon database (~310 ms per round trip from the dev machine):

| Page (cold cache)  | Before | After                   |
| ------------------ | ------ | ----------------------- |
| `/command`         | 22.2 s | 2.7 s (1.1 s warm)      |
| `/adoption`        | 22.1 s | 1.1 s                   |
| Finance dashboard  | 7.9 s  | 1.1 s (0.8 s warm)      |
| `/adoption/health` | 4.7 s  | 1.1 s (0.5 s warm)      |
| Auth, every page   | 1.35 s | one round trip (~0.3 s) |

- Prisma `relationJoins`: every `include` chain is one joined query.
- Independent reads run together (CEO dashboard, attention list, KPI loops, system health, maturity, dashboard tiles
  and widgets, P&L); `together(db, …)` keeps transactions sequential.
- Session, user, roles and permissions in one query; the `lastSeenAt` touch no longer blocks the request.
- `/adoption` shows the CEO page's last real load time instead of recomputing the whole dashboard.
- No change signals are published when no process can listen (pooled URL without `DATABASE_DIRECT_URL`).
- `pnpm dev:turbo` added to try Turbopack for faster dev compiles.
- Full run: Vitest 851/851, Playwright 173 passed (2 skipped by design).

## Cache-first reads and event-driven updates (2026-11-28)

DECISIONS.md E-51, E-52. No new service: an in-process cache plus Postgres LISTEN/NOTIFY.

- **New** `src/server/cache/` — `memory.ts` (TTL, stale-while-revalidate, single-flight, stale-on-error, tag
  invalidation that in-flight loads can't undo), `keys.ts` (every key, tag and TTL with the reasoning), `bus.ts`
  (LISTEN/NOTIFY with reconnect, resync and pooled-URL detection), `signals.ts` (what services call on change).
- **Cached**: settings and the working calendar (101 / 69 call sites, 2 queries each), company-wide KPI values on the
  dashboards, CEO page and system health, and each user's unread count (every page and the bell).
- **Invalidation**: every successful audited write raises the `data` tag; settings, holidays and notifications signal
  their own tags — in this process at once, in the others on commit.
- **No more polling**: the bell stream pushes on change (was a count every 15 s per open tab), the outbox dispatcher
  wakes on commit (was every 2 s, now a 30 s backstop), pg-boss jobs use NOTIFY with a 60 s fallback poll.
- The app layout no longer queries the theme separately (it comes with the actor's user row).
- `/api/health` reports the bus state and cache counters. New optional env: `DATABASE_DIRECT_URL`, `CHANGE_BUS`.
- Tests: `tests/unit/cache.test.ts` (20), `tests/unit/notification-stream.test.ts` (12),
  `tests/integration/cache.test.ts` (11, real LISTEN/NOTIFY).

## M2–M10 — every module (2026-11-28)

On `main`. Requirement status per ID: docs/TRACEABILITY.md (`pnpm docs:trace`);
engineering decisions E-32..E-50 in docs/DECISIONS.md.

**What was built**

- **M2 Renewals + task core** — renewal register and wizard (domains first), 90/60/30/7-day reminders, reviewing →
  approved → payment prepared → paid (Finance, human only), linked expense draft, receipts, quarterly audit,
  critical-asset warnings (company account, login / 2FA holder, vault reference — C-6). Tasks with reminders,
  recurrence, checklists and Google Takeout import as drafts.
- **M3 Command Centre + CRM** — CEO dashboard and My Day, goals that follow their KPI, decision log with review dates;
  leads (speed standard, round-robin or by-source assignment, HMAC website webhook), companies, contacts, opportunities
  through the 8 stages with exit criteria, activities, proposals with revisions, discount approval and DOC-02 PDFs.
- **M4 Finance** — pricing, invoices (gap-free numbers, approval with step-up, PDFs, reminders), payments and
  allocations (cross-currency, bounced cheques, refunds via the Owner), expenses and recurring costs, bank statement
  import, cash-flow forecast, management P&L, month close with period lock, accounting export.
- **M5 Operations** — deal won → client, project from template, folders and invoice drafts; projects and milestones,
  clients and lifecycle, support tickets with working-hour SLAs, health checks.
- **M6 Automation** — rule registry with a global kill switch; whitelisted actions only (never pay, approve, change
  salary, sign — P-4); run log.
- **M7 People, assets, vendors** — employees with encrypted sensitive fields, salary changes via the Owner, leave,
  attendance import, payroll with EPF/ETF and in-app payslips, recruitment, offboarding (leads, deals, tasks, renewals
  and their logins reassigned before exit; access revoked at 17:30); assets with warranties as renewals and write-offs
  via the Owner with step-up; vendors.
- **M8 Documents** — the 12-folder structure, DOC-02 naming with suggestions, nightly naming scan, SOPs with review
  dates; generated documents filed in their folder with a client-folder shortcut (queued for Drive).
- **M9 Dashboards and reviews** — six domain dashboards behind their module's access, every KPI drilling into the
  records that add up to it, daily / weekly / monthly / quarterly review packs (monthly final only after month close).
- **M10 Adoption** — maturity level computed from the data, first-30-days checklist with detection, 16-week rollout
  tracker, risk register with review tasks, tool inventory with Owner approval, feedback (anonymous allowed), usage per
  person, 90-day measures, system health against editable targets, restore tests.
- **Settings** — module rules (speed standards, assignment, invoicing, collection, reminders, EPF/ETF, payroll,
  SLAs) editable on /settings.
- **Deploy** — `files` volume for stored documents (app + worker), `FILE_STORAGE_DIR`, PDF fonts traced into the
  standalone image.

**Not built yet**

- Google Workspace integrations (Drive sync, Gmail, Calendar): folders and files stay queued and are shown as such.
  DOC-S3 (sharing scan) depends on it.

**Verification (2026-11-28)**

- `pnpm lint` ✓ · `pnpm typecheck` ✓
- `pnpm test` — 29 files, 808 tests passed (unit 565 + integration, real Postgres)
- `pnpm build:e2e && PW_CHANNEL=chrome pnpm test:e2e` — 173 passed, 2 skipped by design (desktop + 360 px mobile;
  every route × every role answers as the access matrix says)
- docs/TRACEABILITY.md: 79 requirement rows done, 55 in progress (cited in code, not yet named in a test), 2 todo;
  every acceptance scenario is named in a passing test except DOC-S3 (needs Drive)

## M1 — Foundation (2026-11-27)

Branch `m1-foundation`. Requirement IDs: 5.1, 5.4, 5.5, 5.6, 5.7, 5.8, 11.1, SEC-S1..S5 (done); P-1, P-2, P-4, P-5,
3.3, 4.2, 5.2, 5.3, 5.9, 7.13, 11.2, 11.3, 11.4, §13 (M1 part done — see docs/TRACEABILITY.md).

**Try it (demo notes)**

1. `pnpm db:local` (or `pnpm db:up`), then `pnpm db:migrate && pnpm db:seed`.
2. `BOOTSTRAP_PASSWORD='a temporary passphrase' pnpm user:create --email you@bizmastersolutions.lk --name "You" --role owner`.
3. `pnpm dev` and `pnpm worker`. Sign in → you must set up the authenticator (QR) before anything opens (SEC-S1) →
   save the 10 backup codes → change the temporary password.
4. /admin/users — invite a second admin (the "only 1 admin" banner disappears; SEC-S2 blocks dropping below two).
5. /admin/roles — the blueprint matrix with ●/◐/○; click a cell, save, confirm with your code (step-up). Sign in as
   that role: the sidebar and every route follow the change immediately (SEC-S3).
6. /settings — working week, holidays (2026 placeholders flagged "Verify", CSV import), numbering, approval rules.
7. /admin/audit — every sign-in, change and denial; "Export CSV" needs a fresh code and is itself audited (SEC-S5).

**What was built**

- Auth: Auth.js v5 (Google Workspace SSO restricted to the domain + email/password fallback), invite-only, Argon2id,
  lockout after 5 failures for 15 min, per-network rate limit, server-side sessions (8 h / 60 min idle, revocable),
  mandatory TOTP with backup codes and 15-minute step-up, concurrent-login alert, temporary-password flow.
- Policy layer: access matrix (11.1 + ADDED areas, E-15), route access with HTTP 403 + audit "denied", self-service
  routes (E-16), Owner-only matrix editor; permissions read per request.
- Immutable audit log (DB trigger), sensitive-field masking, Owner-only HR entries, step-up CSV export.
- Settings (typed, validated, optimistic locking), working-day calendar + Sri Lankan holidays, gap-free numbering.
- Approvals engine: rules table (seeded from 5.6, LKR 50,000 threshold D-01), least-loaded routing, delegation,
  no self-approval, Owner-only types, step-up for money/salary/contracts, reminder after 2 / escalation after 5 working
  days, DB check constraint for owner · next action · due date (P-2).
- Domain events outbox + dispatcher (SKIP LOCKED, back-off, dead-letter, replay) + pg-boss worker (Colombo cron).
- Notifications: in-app centre + live bell (SSE), email via SMTP, per-type preferences, quiet hours, 07:30 digest.
- Screens: login, 2FA set-up/verify, change password, account, notifications, approvals, settings, system-of-record
  map, admin overview/users/roles/audit, 403 page, Ctrl+K command palette, per-user theme.
- Deploy: Docker Compose `postgres → migrate → app + worker`; embedded Postgres for local dev and tests (E-24).

**Verification**

- `pnpm lint` ✓ · `pnpm typecheck` ✓ · `prettier --check` ✓
- `pnpm test:coverage`: 14 files, **595 tests passed**; coverage 95.1 % statements / 85.0 % branches / 97.7 % functions
  (threshold 80 %). Integration tests run on a throwaway PostgreSQL 16 with the real migrations.
- `pnpm test:e2e` (Chrome, desktop + 360 px mobile): **153 passed**, 2 skipped by design (shared-state tests run on
  desktop only). Includes the role × route 200/403 table for all six roles.
- Worker smoke run: 4 schedules registered in Asia/Colombo; outbox event dispatched to a notification.

**Known limits (by design, later milestones)**

- Email is SMTP only (Gmail API in M3); WhatsApp / web push optional later (E-19).
- "Approver on leave" uses delegations until leave records exist (M7, E-20).
- Record-level scopes of 11.2 are enforced per module as each module is built.
- CSP still allows inline scripts; nonce-based CSP in M10 (E-25).

## Section 0 — Kick-off (2026-11-27)

Scaffold only; no business features yet.

**What you can see**

- `pnpm dev` → overview page with the core principle, all 14 modules and the M1–M10 build sequence.
- Every route from Section 2 (49 screens) opens inside the app shell with its purpose, next action, milestone and requirement IDs.
- Light/dark theme toggle ("Switch to Dark / Light"), collapsible sidebar, mobile drawer at 360 px.
- `GET /api/health` liveness probe.

**Foundations in place**

- Next.js 15.5 + React 19 + TypeScript strict, Tailwind v4 with the Section 4.1 tokens mapped to utilities.
- Brand assets from the supplied logos: white, purple and mark variants; app icons.
- ESLint rule that blocks hard-coded hex colours in components (rule 17.8).
- Vitest (90 unit tests: token contrast in both themes, module registry ↔ pages, sidebar logic).
- Playwright (106 E2E checks: every route on desktop and mobile, theme toggle, navigation, health).
- Prisma 6 wired to PostgreSQL 16 (no models yet), Docker Compose, Dockerfile (standalone), Makefile, CI workflow, Husky pre-commit.
- `CLAUDE.md`, `docs/TRACEABILITY.md` (163 requirement rows), `docs/DECISIONS.md` (open decisions D-01..D-05, conflicts C-1..C-6, engineering E-01..E-14).

**Not yet run here**

- `prisma generate/migrate` — Prisma engine downloads were blocked in the build sandbox; run `pnpm db:up && pnpm exec prisma validate` locally.
