# Changelog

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
