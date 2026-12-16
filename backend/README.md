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

## GitHub App repository discovery and source ingestion

The GitHub integration is independent of Mnema. Phase 1 stores GitHub account, installation, and repository metadata. Phase 2 adds explicitly requested repository source ingestion. Prisma applies the additive GitHub migrations through the existing `start:prod` deployment command.

Configure these values in Render:

- `GITHUB_APP_ID`: numeric GitHub App ID.
- `GITHUB_APP_PRIVATE_KEY`: the GitHub App PEM private key. Keep it in Render only; multiline PEM and escaped newline sequences are supported.
- `Y_GITHUB_ADMIN_TOKEN`: a random, high-entropy bearer token of at least 32 bytes. It protects the operator-only GitHub routes.
- `GITHUB_SOURCE_ENCRYPTION_KEY`: a canonical base64-encoded 32-byte key used for AES-256-GCM source encryption. Generate it with `openssl rand -base64 32`, store it as a Render secret, and retain it securely for decrypting existing source blobs. Keep it stable; key rotation requires a planned re-encryption migration.

All `/github/*` routes require `Authorization: Bearer <Y_GITHUB_ADMIN_TOKEN>`.

| Method and path | Purpose |
| --- | --- |
| `GET /github/config` | Reports whether GitHub App credentials are configured; returns no values. |
| `GET /github/installations` | Lists installation/account records and their connection and repository-sync status. |
| `POST /github/installations/discover` | Refreshes the installed GitHub App installation list. |
| `GET /github/installations/:installationId/repositories` | Lists the stored repositories accessible through that installation. |
| `POST /github/installations/:installationId/repositories/sync` | Verifies the installation, paginates all accessible repositories, and atomically upserts account, installation, repository, and relationship metadata. |
| `GET /github/repositories/:repositoryId/status` | Reports repository connection and last discovery status across installations. |
| `POST /github/repositories/:repositoryId/ingestions` | Queues source ingestion for one already synchronized repository. Accepts optional `Idempotency-Key` header. Returns a `jobId`; repeating a key or requesting while a job is active returns the existing job. |
| `GET /github/ingestion-jobs/:jobId` | Reports job status, phase, commit, retry/error category, and file progress counters. |
| `GET /github/repositories/:repositoryId/files?limit=100&cursor=<cursor>` | Lists the active successful file snapshot in path order. `limit` is 1–500; pass the opaque `nextCursor` value to continue. The cursor is tied to that snapshot; if a newer sync becomes active, start pagination again. `includeDeleted=true` includes deletion markers in that snapshot. |
| `GET /github/repositories/:repositoryId/file?path=<url-encoded-path>` | Returns file metadata and decrypted UTF-8 source only when the file passed filtering and secret scanning. Other files return `content: null`. |

GitHub IDs are returned as strings to preserve their numeric precision. API failures are returned as sanitized categories; tokens and private keys are not persisted or logged. A successful empty repository response is recorded as a complete zero-repository snapshot; authorization and missing-installation errors remain failures and do not erase the prior snapshot.

The bearer token is service-level operator protection, not Y user authentication or per-workspace authorization. Do not call these routes from the frontend. Restrict its use to a trusted operator tool until Y has application authentication and workspace authorization.

Configure the GitHub App with repository `Metadata: read-only` and `Contents: read-only` permissions, no write permissions, no OAuth user authorization, no setup URL, no callback URL, and webhooks inactive. Grant the updated permissions to the existing installation. Installation discovery and repository sync remain operator-triggered. No callback or webhook URL is used.

### Source ingestion workflow

Use the numeric GitHub `repositoryId` returned by `GET /github/installations/:installationId/repositories` or the repository status route. First ensure `GITHUB_SOURCE_ENCRYPTION_KEY` is configured and the GitHub App installation has `Contents: read-only`. Then send `POST /github/repositories/<repositoryId>/ingestions` with the same bearer authorization used by Phase 1. The worker only processes jobs explicitly created through this endpoint; it never queues all synchronized repositories on startup. Poll `GET /github/ingestion-jobs/<jobId>` until it reaches `completed` or `failed`.

Calling the same start route later triggers an incremental sync; omit `Idempotency-Key` or use a fresh key for each new request. An unchanged commit completes without fetching its tree. When a commit changes, Y creates a new file snapshot, compares Git blob SHAs with repository-scoped stored blobs, downloads only blobs that are not already available, and records files missing from the previous successful snapshot as deleted. Failed runs do not replace the active successful snapshot. Jobs retain their own inventory for history.

Tree discovery first requests a recursive Git tree. If GitHub marks it truncated, Y walks subtrees with bounded concurrency. Work is bounded to 200,000 tree entries, 20,000 tree objects, 25,000 eligible files, 256 MiB of declared eligible file content, 1 MiB per file, and three concurrent blob reads. GitHub rate-limit responses use `Retry-After`/reset guidance and durable job retries with capped exponential backoff. Jobs hold database leases and resume from their persisted phase after worker restarts; only one ingestion worker lease is active at a time.

Only allowlisted text/source, safe configuration, schema, manifest, lockfile, and documentation extensions are considered. Binary files, symlinks, submodules, oversized files, generated/build/cache/vendor paths, and sensitive paths such as `.env*`, credentials, key and certificate files are skipped. Candidate text is UTF-8 validated and screened for common provider tokens, private keys, credential assignments, and high-entropy credential values before it can be stored. Detected content is discarded and only a sanitized skip category is retained. This scanner is heuristic; keep GitHub secret scanning enabled and treat the admin endpoints as privileged source access.

Safe file content is encrypted at rest using AES-256-GCM with the repository ID and Git blob SHA as authenticated associated data. Neon stores the ciphertext, IV, authentication tag, encryption key version, SHA-256 content hash, and sanitized file metadata. Plaintext is returned only by the protected individual-file route. Do not rotate or replace the encryption key without a migration plan; loss of the key makes already stored source content unreadable. No LLM or code analysis runs in this phase.
