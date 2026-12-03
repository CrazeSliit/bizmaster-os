# CLAUDE.md — BIZmaster OS

The internal business operating system for **BIZmaster Solutions** (Sri Lanka). _More Scale. Less Complexity._
`BUILD_PROMPT.md` is the single source of truth; read the section for the milestone you are on before writing code.

## Milestone in progress

**M1–M10 built, awaiting review** (on `main`). Every route in `src/config/modules.ts` is a real
screen. Open: the Google Workspace integrations (Drive sync, Gmail, Calendar — DOC-S3 depends on them) and the
`in-progress` rows in docs/TRACEABILITY.md (code cites the ID, no test name does yet). Decisions: docs/DECISIONS.md E-32..E-50.

## Stack

| Concern    | Choice                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Framework  | Next.js 15 (App Router, Server Components, Server Actions), React 19, TypeScript `strict`                                           |
| Database   | PostgreSQL 16 + Prisma 6 — money as `Decimal(14,2)`, never floats                                                                   |
| Auth (M1)  | Auth.js v5 — Google Workspace SSO + email/password fallback, mandatory TOTP 2FA, Argon2id                                           |
| UI         | Tailwind CSS v4 + shadcn-style components (`src/components/ui`), lucide-react, Inter (self-hosted via `@fontsource-variable/inter`) |
| Validation | Zod, shared client/server in `src/lib/validation`                                                                                   |
| Jobs (M1)  | pg-boss in `src/jobs`, cron in Asia/Colombo                                                                                         |
| Cache      | In process (`src/server/cache`) + Postgres LISTEN/NOTIFY for invalidation and live updates — no Redis (E-51)                        |
| Tests      | Vitest (unit/integration), Playwright (E2E, desktop + 360 px mobile)                                                                |
| Deploy     | Docker Compose (`postgres`, `app`; `worker` from M1), `make deploy`                                                                 |

## Folder layout (Section 3.2)

```
src/app/(app)/(<module>)/…   routes, one route group per module; layout = AppShell
src/app/api/                 route handlers (/api/health)
src/components/ui            shadcn-style primitives (button, badge)
src/components/shared        icon map, accent map, page header, empty state, module shell page
src/components/shell         app shell, sidebar, theme provider/toggle
src/config/modules.ts        module registry: nav, routes, milestones, requirement IDs, empty states
src/config/brand.ts          core principle, tagline, time zone, base currency
src/server/services          business logic — the ONLY place rules live
src/server/policies          RBAC + record-scope + field-level policies
src/server/automation        rule engine, triggers, action whitelist
src/server/integrations      google/, accounting/, whatsapp/ adapters
src/server/audit             immutable audit logger
src/server/kpi               KPI definitions
src/jobs                     pg-boss workers + schedules
src/lib                      utils, contrast; later workdays, money, numbering, naming, validation
src/emails, src/pdf          React Email + @react-pdf templates
prisma/                      schema.prisma, migrations, seed.ts
tests/unit, tests/integration, tests/e2e
docs/                        TRACEABILITY, DECISIONS, CHANGELOG, SOPs/
```

## Commands

```bash
pnpm install            # Node ≥ 22.12 (pg-boss 12), pnpm 10
cp .env.example .env    # then fill AUTH_SECRET and FIELD_ENCRYPTION_KEY
pnpm db:local           # Postgres 16 without Docker (embedded, data in .pgdata) — or: pnpm db:up (Docker)
pnpm db:migrate         # prisma migrate dev
pnpm db:seed            # roles + matrix, approval rules, business units, holidays (SEED_DEMO=true adds the demo team)
pnpm user:create --email you@bizmastersolutions.lk --name "Your Name" --role owner   # first Owner (invite-only sign-in)
pnpm dev                # http://localhost:3000
pnpm worker             # outbox dispatcher + pg-boss schedules (Asia/Colombo)
pnpm lint               # ESLint (incl. no-hex-colour rule for components)
pnpm typecheck          # tsc --noEmit
pnpm test               # Vitest unit + integration (integration starts a throwaway embedded Postgres)
pnpm test:coverage      # 80 % threshold on src/server + src/lib; branches ratchet up from 69 (E-94) — raise, never lower
pnpm build:e2e          # production build into .next-e2e (does not clash with pnpm dev)
pnpm test:e2e           # Playwright: throwaway DB + test users + next start (needs build:e2e)
PW_CHANNEL=chrome pnpm test:e2e   # use installed Chrome instead of bundled Chromium
pnpm build && pnpm start
pnpm pdf:trace          # after a build: a PDF renders from only the files that ship (E-72)
make deploy             # docker compose --profile app up -d --build (postgres, migrate, app, worker)
```

Before ending a milestone run: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e` and paste the summary.

## How M1 is wired (read before adding a module)

- Request → `requireAppRoute()` (layout: 2FA gate SEC-S1 + route access → 403) → page `requirePage("app", routeKey)`.
- Server actions → `runAction(formData, fn, { routeKey })` (src/server/actions/run.ts): typed errors → form state; inline
  2FA step-up via a `stepUpCode` field; never `redirect()` inside `fn` (it would be caught) — redirect after it returns.
- Services take an `Actor` first and start with a policy check (`requireArea` / `requireOwner` / `requireHuman` /
  `requireStepUp` in src/server/policies/access.ts). Denials are audited.
- Mutations: `prisma.$transaction` → change → `writeAudit(tx, …)` → `emitEvent(tx, …)`; optimistic locking with
  `updateMany({ where: { id, version } })` → `ConflictError`. Handlers in src/server/events/handlers.ts.
- New module area? Add it to `AREAS` in src/server/policies/matrix.ts (with defaults), set `area` on the module in
  src/config/modules.ts. The access-matrix tests (unit + E2E) pick it up automatically.
- CRM reads and edits: add the scope of src/server/policies/crm-scope.ts (`opportunityScope(actor)` …) — a salesperson works
  with their own records only (E-73), and tests/integration/own-work.test.ts checks every path.
- Working days: `loadCalendar()` + src/lib/workdays.ts. Numbers: `allocateNumber(tx, "INV")` inside the creating tx.
- Approvals: `requestApproval(actor, { type, subjectType, subjectId, … })`; react to `approval.approved` events.
- Tests: integration helpers in tests/integration/helpers.ts (`resetDb`, `userWithActor`, `actorFor`).

## Coding rules (Section 17)

1. TypeScript strict; no `any` without a justified comment. Zod at every boundary.
2. Business logic only in `src/server/services`; every service function starts with a policy check.
3. Money: `Prisma.Decimal` + `src/lib/money.ts`; never JS floats. Store currency + fxRate on every monetary record.
4. Dates: store UTC; `date-fns-tz` with `Asia/Colombo`; all working-day maths via `src/lib/workdays.ts`.
5. Every mutation: audit log + domain event in the same DB transaction (outbox).
6. Required-field rules (P-2) in DB check constraints where possible **and** in the service layer.
7. No secrets in code or seed; `.env.example` lists every variable with comments.
8. UI uses only design tokens (Section 4) — no hard-coded hex in components. **Enforced by ESLint** (`no-restricted-syntax`).
9. Each feature ships loading, empty, error and no-permission states.
10. Write migrations, never edit applied ones. Seed is idempotent.
11. Conventional commits (`feat(crm): CRM-07 speed standard timers`). One milestone = one branch + PR listing requirement IDs.
12. Ambiguity: choose the option that best protects P-1..P-6, record it in `docs/DECISIONS.md`, continue — stop only for money/legal/irreversible decisions.
13. Reference requirement IDs in code comments at the enforcement point and in test names.

Never stub, fake or leave `TODO` in shipped features. Out of scope for the milestone = not built yet.
Every business rule is enforced server-side. The automation engine can never pay, approve, change salary, accept a contract, grant a discount exception or refund (P-4).

## Design system (Section 4)

- Tokens live in `src/app/globals.css` (`:root` + `.dark`) and are exposed as Tailwind utilities via `@theme inline`:
  `bg-primary`, `hover:bg-primary-hover`, `text-muted-foreground`, `bg-accent-soft`, `bg-highlight-soft`,
  `border-l-module-crm`, `text-status-danger`, `text-hero-muted` …
- BIZ Purple `#5d0e8b`; Inter; radius `1rem` (`rounded-lg`); buttons `rounded-xl`; flat cards (`bg-card border`).
- Module accents only as 4 px left borders and icon tints (`ACCENT_CLASSES`), never text colour.
- Page headers use `.hero-band` (dark gradient + purple glow) via `<PageHeader>`.
- Empty states always name the next action (`<EmptyState>`).
- `tests/unit/contrast.test.ts` reads the real tokens and checks WCAG AA for every text pair in both themes.
- Logos: `public/brand/logo-white.png` (on purple/dark), `logo-purple.png` (on light), `logo-mark-white.png` (collapsed sidebar), `nw_logo.png` (original).

## Adding a screen

1. Add/extend the route in `src/config/modules.ts` (milestone, requirement IDs, empty state).
2. Create `src/app/(app)/(<module>)/<path>/page.tsx`. `tests/unit/modules.test.ts` fails if a route has no page or a page has no route.
3. Replace the `<ModuleShellPage>` with the real screen when its milestone is built.

## How M2–M10 are wired

- Approval outcomes reach their subject through `src/server/events/subject-decisions.ts` (one handler per subject type,
  applied by the outbox on `approval.approved` / `approval.rejected`) — tests must `dispatchPendingEvents()`.
- Automations: rules in `src/server/automation/registry.ts`; handlers wrap with `forRule(key, fn)`, jobs with `runJob`.
  The action whitelist (`automation/actions.ts`) can never pay, approve, change salary or sign (P-4; unit-tested).
- KPIs: one registry (`src/server/kpi/definitions.ts`) used by dashboards, goals and review packs. A drillable KPI also
  needs a row in `src/server/kpi/drill.ts`; `tests/integration/insight.test.ts` fails unless the drill rows add up to
  the KPI for every key (DSH-S3).
- Generated documents: `storeGeneratedFile` + `fileGeneratedDocument` (DOC-01 folder + client shortcut, queued for Drive).
  File bytes live in the S3 bucket when `S3_BUCKET` is set (E-71), else in Postgres (`StoredFileContent`, E-58); always through
  `saveUpload` / `storeGeneratedFile` / `readStoredFile` — never write files to local disk at runtime, and never read
  `public/` or `node_modules/` by path (PDF fonts/artwork are embedded: `pnpm pdf:assets`). The app runs on Netlify.
- Module rules live in typed settings (`src/server/services/settings.ts`); /settings edits them through one whitelisted
  action, the automation switch / rollout date / health targets on their own pages.
- docs/TRACEABILITY.md columns are regenerated by `pnpm docs:trace` from requirement-ID references in src/ and
  tests/ — name the IDs in tests (rule 13) or the row stays `in-progress`.

## Command Centre tabs (E-60..E-69)

- `src/lib/command.ts` holds the pure rules and `ReportTable`; one service per tab in `src/server/services/command-centre`
  returns data plus `…Tables()`. Screen, `/api/dashboards/admin/{tab}`, CSV and PDF all render those tables.
- Every service starts with `requireTab(actor, tab)` (src/server/policies/command.ts); sales tabs scope people with
  `salesPeople(scope, filters)` so a team lead never leaves their own teams.
- A new tab: add it to `COMMAND_TABS` and `TAB_LABELS`, `scopeFor`, `tabReport`, `TABS` in the page, and the access tests.

## Caching (E-51, E-52)

- Read through `cached(KEY.x, POLICY.x, loader)`; add keys, tags and TTLs only in `src/server/cache/keys.ts`. Private
  values carry the user id in key **and** tag; check access before reading a shared value (`kpiValue` is company-wide).
- Never cache sessions, permissions/actors, secrets, HR/payroll figures, or lists/details a user must see change at once.
- Writes need nothing extra when they go through a service: `writeAudit` raises the `data` tag, `emitEvent` wakes the
  dispatcher, `notify`/`markRead` update the bell. New config-like cached data → call `signalConfigChanged(tx, tags)`
  inside the mutation's transaction.
- Tests: `resetDb()` clears the cache; `CHANGE_BUS=off` in integration runs (tests/integration/cache.test.ts opens its
  own buses). A write that bypasses the services is not seen by cached reads — that is the point.
