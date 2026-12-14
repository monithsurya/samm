# Y Backend

NestJS API backed by Neon PostgreSQL through Prisma ORM 7.

## Local setup

1. From the repository root, run `pnpm install`.
2. Copy `.env.example` to `.env` in this directory and set `DATABASE_URL` to the pooled connection string for the Y-Development project's default branch and the `neondb` database. Keep the real value in `backend/.env`; do not commit it.
3. From the repository root, run `pnpm --filter @y/backend db:generate` to generate the Prisma client. This does not connect to the database or change its schema.
4. Run `pnpm --filter @y/backend start:dev`.

The API listens on port 3001 by default. `GET http://localhost:3001/health` runs `SELECT 1` against Neon and returns `{ "status": "ok", "database": "connected" }` when the database is reachable. It returns an HTTP error if the query fails.

`prisma/schema.prisma` currently defines no application models. Do not run migrations until the schema is intentionally designed.
