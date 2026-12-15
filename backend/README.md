# Y Backend

NestJS API backed by Neon PostgreSQL through Prisma ORM 7.

## Local setup

1. From the repository root, run `pnpm install`.
2. Copy `.env.example` to `.env` in this directory and set `DATABASE_URL` to the pooled connection string for the Y-Development project's default branch and the `neondb` database. Keep the real value in `backend/.env`; do not commit it.
3. From the repository root, run `pnpm --filter @y/backend db:generate` to generate the Prisma client. This does not connect to the database or change its schema.
4. Run `pnpm --filter @y/backend start:dev`.

The API listens on port 3001 by default. `GET http://localhost:3001/health` runs `SELECT 1` against Neon and returns `{ "status": "ok", "database": "connected" }` when the database is reachable. It returns an HTTP error if the query fails.

`prisma/schema.prisma` contains the Mnema document cache models. Production starts with `prisma migrate deploy` before NestJS listens, so reviewed additive migrations are applied through Render's normal deployment.

## Mnema document sync

The sync is internal and disabled unless Render has `MNEMA_SYNC_ON_START=true` and a unique `MNEMA_SYNC_RUN_ID` (up to 120 characters). The run ID is claimed in Neon before any Mnema reads. Reusing that ID on a later restart is a no-op, including after a failed run; an intentional retry must use a new ID. Turn the flag off after the desired run. No public sync route is provided.

The pipeline discovers MCP tools and their JSON Schemas at runtime. It stops before document listing if the returned schemas cannot build a project-scoped request or if the Y project cannot be verified. Individual document/version failures are recorded in `MnemaSyncFailure`, and complete Markdown is only upserted after `get_doc` returns a schema-valid content field.

Focused offline checks are available with `pnpm --filter @y/backend test:mnema`; they use mocked MCP responses and do not contact Mnema.
