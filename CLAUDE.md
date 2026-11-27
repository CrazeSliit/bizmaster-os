# CLAUDE.md — BIZmaster OS

The internal business operating system for **BIZmaster Solutions** (Sri Lanka). _More Scale. Less Complexity._
`BUILD_PROMPT.md` is the single source of truth; read the section for the milestone you are on before writing code.

## Milestone in progress

**M1 Foundation — done, awaiting review** (branch `m1-foundation`). Next: **M2 Renewals quick win** (see plan at the bottom).

## Stack

| Concern    | Choice                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Framework  | Next.js 15 (App Router, Server Components, Server Actions), React 19, TypeScript `strict`                                           |
| Database   | PostgreSQL 16 + Prisma 6 — money as `Decimal(14,2)`, never floats                                                                   |
| Auth (M1)  | Auth.js v5 — Google Workspace SSO + email/password fallback, mandatory TOTP 2FA, Argon2id                                           |
| UI         | Tailwind CSS v4 + shadcn-style components (`src/components/ui`), lucide-react, Inter (self-hosted via `@fontsource-variable/inter`) |
| Validation | Zod, shared client/server in `src/lib/validation`                                                                                   |
| Jobs (M1)  | pg-boss in `src/jobs`, cron in Asia/Colombo                                                                                         |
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
pnpm test:coverage      # with the 80 % threshold on src/server + src/lib
pnpm build:e2e          # production build into .next-e2e (does not clash with pnpm dev)
pnpm test:e2e           # Playwright: throwaway DB + test users + next start (needs build:e2e)
PW_CHANNEL=chrome pnpm test:e2e   # use installed Chrome instead of bundled Chromium
pnpm build && pnpm start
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

## Plan for M2 — Renewals quick win

REN-01..09 (Section 7.5): RenewalItem + RenewalEvent models, renewal wizard (domains first), reminders at 90 / 60 / 30 / 7
days via the worker, workflow reviewing → approved (approvals engine) → payment prepared → paid (Finance, human only),
after-payment linked expense draft, receipts, quarterly audit, protect-critical-assets warnings (registered to company
account, 2FA holder, vault reference — C-6). Area: `renewals` (E-15). Tests: REN-S1..S12.
