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

## GitHub App repository discovery

The GitHub integration is independent of Mnema and only stores GitHub account, installation, and repository metadata. It does not download source files. Prisma applies the additive `GitHubAccount`, `GitHubInstallation`, `GitHubRepository`, and `GitHubInstallationRepository` migration through the existing `start:prod` deployment command.

Configure these values in Render:

- `GITHUB_APP_ID`: numeric GitHub App ID.
- `GITHUB_APP_PRIVATE_KEY`: the GitHub App PEM private key. Keep it in Render only; multiline PEM and escaped newline sequences are supported.
- `Y_GITHUB_ADMIN_TOKEN`: a random, high-entropy bearer token of at least 32 bytes. It protects the operator-only GitHub routes.

All `/github/*` routes require `Authorization: Bearer <Y_GITHUB_ADMIN_TOKEN>`.

| Method and path | Purpose |
| --- | --- |
| `GET /github/config` | Reports whether GitHub App credentials are configured; returns no values. |
| `GET /github/installations` | Lists installation/account records and their connection and repository-sync status. |
| `POST /github/installations/discover` | Refreshes the installed GitHub App installation list. |
| `GET /github/installations/:installationId/repositories` | Lists the stored repositories accessible through that installation. |
| `POST /github/installations/:installationId/repositories/sync` | Verifies the installation, paginates all accessible repositories, and atomically upserts account, installation, repository, and relationship metadata. |
| `GET /github/repositories/:repositoryId/status` | Reports repository connection and last discovery status across installations. |

GitHub IDs are returned as strings to preserve their numeric precision. API failures are returned as sanitized categories; tokens and private keys are not persisted or logged. A successful empty repository response is recorded as a complete zero-repository snapshot; authorization and missing-installation errors remain failures and do not erase the prior snapshot.

The bearer token is service-level operator protection, not Y user authentication or per-workspace authorization. Do not call these routes from the frontend. Restrict its use to a trusted operator tool until Y has application authentication and workspace authorization.

For Phase 1, register the GitHub App with repository `Metadata: read-only` permission (metadata is also the minimum needed for repository listing), no write permissions, no OAuth user authorization, no setup URL, no callback URL, and webhooks inactive. Install it on each account or organization to connect. Then call the protected installation-discovery route followed by repository sync for the selected installation. No callback or webhook URL is used by this phase; repository discovery is explicitly operator-triggered. Keep `Contents` permission unselected until source ingestion is implemented.
