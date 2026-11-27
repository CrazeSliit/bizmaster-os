.PHONY: dev db-up check build deploy

dev:        ## Start Postgres and the dev server
	pnpm db:up && pnpm dev

db-up:      ## Start Postgres only
	pnpm db:up

check:      ## Lint, typecheck and unit tests
	pnpm check

build:      ## Production build
	pnpm build

deploy:     ## Build and start the app + Postgres containers
	docker compose --profile app up -d --build
