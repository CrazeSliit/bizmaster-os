# BIZmaster OS

The internal business operating system for **BIZmaster Solutions** — _More Scale. Less Complexity._

> If an important business activity is not recorded in the system, it should not be considered fully managed.

- **Spec:** [`BUILD_PROMPT.md`](BUILD_PROMPT.md) (single source of truth)
- **Working guide for Claude Code:** [`CLAUDE.md`](CLAUDE.md)
- **Traceability / decisions / changes:** [`docs/`](docs)

## Quick start

```bash
pnpm install                 # Node ≥ 22.12, pnpm 10
cp .env.example .env         # fill AUTH_SECRET and FIELD_ENCRYPTION_KEY
pnpm db:local                # PostgreSQL 16 without Docker (or: pnpm db:up with Docker)
pnpm db:migrate && pnpm db:seed
pnpm user:create --email you@bizmastersolutions.lk --name "Your Name" --role owner
pnpm dev                     # http://localhost:3000
pnpm worker                  # background jobs (separate terminal)
```

Sign-in is invite-only and two-factor authentication is mandatory. Set `BOOTSTRAP_PASSWORD` for `user:create` if
Google SSO (`AUTH_GOOGLE_ID/SECRET`) is not configured yet.

Checks: `pnpm lint && pnpm typecheck && pnpm test && pnpm build:e2e && pnpm test:e2e`.

## Driving the build with Claude Code

1. Open Claude Code in this folder.
2. `Continue with Milestone M2 from BUILD_PROMPT.md.`
3. Review, then the next milestone. Never skip a milestone's acceptance tests.
