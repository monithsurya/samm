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
| `POST /github/repositories/:repositoryId/code-analysis` | Queues deterministic code analysis for an already-ingested repository snapshot (latest completed snapshot by default, or an optional `commitSha` query/body value). Accepts optional `Idempotency-Key` header; deduplicates active runs and unchanged snapshot runs. |
| `GET /github/code-analysis-jobs/:jobId` | Reports code-analysis run status, phase, file/entity/relationship progress counters, parser versions, promotion flag, and sanitized diagnostics/failure category. |
| `GET /github/repositories/:repositoryId/code-analysis/summary` | Returns snapshot summary counts, language breakdown, entity types, and relationship resolution counts for the promoted snapshot (or optional `commitSha`). |
| `GET /github/repositories/:repositoryId/code-entities` | Lists entities (`limit` 1–500, opaque snapshot `cursor`) with optional `commitSha`, `entityType`, `language`, `path`, and `q` filters. Never returns decrypted source. |
| `GET /github/repositories/:repositoryId/code-relationships` | Lists relationships (`limit` 1–500, opaque snapshot `cursor`) with optional `commitSha`, `relationshipType`, `resolutionState`, `sourceEntityId`, `targetEntityId`, and `path` filters. |
| `GET /github/repositories/:repositoryId/code-graph` | Returns a bounded subgraph (`nodes` and `edges`) with optional `commitSha`, `rootEntityId`, `path`, `depth` (1–3, default 1), and `limit` (1–500, default 200). |
| `GET /github/repositories/:repositoryId/code-analysis/endpoints` | Lists extracted API endpoints (NestJS, Express, Fastify, Next.js App Router, OpenAPI) and handler links (`limit` 1–500, opaque `cursor`, optional `commitSha`, `framework`, `method`). |
| `GET /github/repositories/:repositoryId/code-analysis/models` | Lists extracted database models/enums (Prisma, SQL) and API schema types (GraphQL) with fields and model relations (`limit` 1–500, opaque `cursor`, optional `commitSha`, `kind`). |

GitHub IDs are returned as strings to preserve their numeric precision. API failures are returned as sanitized categories; tokens and private keys are not persisted or logged. A successful empty repository response is recorded as a complete zero-repository snapshot; authorization and missing-installation errors remain failures and do not erase the prior snapshot.

The bearer token is service-level operator protection, not Y user authentication or per-workspace authorization. Do not call these routes from the frontend. Restrict its use to a trusted operator tool until Y has application authentication and workspace authorization.

Configure the GitHub App with repository `Metadata: read-only` and `Contents: read-only` permissions, no write permissions, no OAuth user authorization, no setup URL, no callback URL, and webhooks inactive. Grant the updated permissions to the existing installation. Installation discovery and repository sync remain operator-triggered. No callback or webhook URL is used.

### Source ingestion workflow

Use the numeric GitHub `repositoryId` returned by `GET /github/installations/:installationId/repositories` or the repository status route. First ensure `GITHUB_SOURCE_ENCRYPTION_KEY` is configured and the GitHub App installation has `Contents: read-only`. Then send `POST /github/repositories/<repositoryId>/ingestions` with the same bearer authorization used by Phase 1. The worker only processes jobs explicitly created through this endpoint; it never queues all synchronized repositories on startup. Poll `GET /github/ingestion-jobs/<jobId>` until it reaches `completed` or `failed`.

Calling the same start route later triggers an incremental sync; omit `Idempotency-Key` or use a fresh key for each new request. An unchanged commit completes without fetching its tree. When a commit changes, Y creates a new file snapshot, compares Git blob SHAs with repository-scoped stored blobs, downloads only blobs that are not already available, and records files missing from the previous successful snapshot as deleted. Failed runs do not replace the active successful snapshot. Jobs retain their own inventory for history.

Tree discovery first requests a recursive Git tree. If GitHub marks it truncated, Y walks subtrees with bounded concurrency. Work is bounded to 200,000 tree entries, 20,000 tree objects, 25,000 eligible files, 256 MiB of declared eligible file content, 1 MiB per file, and three concurrent blob reads. GitHub rate-limit responses use `Retry-After`/reset guidance and durable job retries with capped exponential backoff. Jobs hold database leases and resume from their persisted phase after worker restarts; only one ingestion worker lease is active at a time.

Only allowlisted text/source, safe configuration, schema, manifest, lockfile, and documentation extensions are considered. Binary files, symlinks, submodules, oversized files, generated/build/cache/vendor paths, and sensitive paths such as `.env*`, credentials, key and certificate files are skipped. Candidate text is UTF-8 validated and screened for common provider tokens, private keys, credential assignments, and high-entropy credential values before it can be stored. Detected content is discarded and only a sanitized skip category is retained. This scanner is heuristic; keep GitHub secret scanning enabled and treat the admin endpoints as privileged source access.

Safe file content is encrypted at rest using AES-256-GCM with the repository ID and Git blob SHA as authenticated associated data. Neon stores the ciphertext, IV, authentication tag, encryption key version, SHA-256 content hash, and sanitized file metadata. Plaintext is returned only by the protected individual-file route. Do not rotate or replace the encryption key without a migration plan; loss of the key makes already stored source content unreadable.

## Code intelligence & technical knowledge graph (Phase 3)

Phase 3 performs deterministic, non-LLM static analysis of already-ingested repository snapshots stored in Neon and persists a commit-aware knowledge graph (`CodeAnalysisRun`, `GitHubCodeAnalysisPromotion`, `CodeFileAnalysis`, `CodeEntity`, `CodeRelationship`, and `CodeAnalysisWorkerLock`).

- **No GitHub network calls or code execution**: Analysis reads exclusively from encrypted `GitHubSourceBlob` records via `GitHubIngestionService.readIngestedFileForAnalysis`, which decrypts in memory, verifies SHA-256 integrity, rechecks secret filtering, and never persists or returns source text, comments, or secret values.
- **Parser & WASM runtime pins**:
  - **TypeScript / JavaScript / TSX / JSX**: Uses the `typescript` (`^6.0.2`, lock-resolved `6.0.3`) Compiler API in a case-sensitive virtual filesystem (`noEmit`, `noLib`, `allowJs`, `checkJs: false`), respecting `tsconfig.json` (`extends`, `baseUrl`, `paths`), NodeNext extension mapping, `package.json` `exports`/`imports`/`main`, CommonJS `require`, dynamic `import()`, heritage (`EXTENDS`/`IMPLEMENTS`), and NestJS/Express/Fastify/Next.js App Router endpoints. When a repository exceeds `1,500` TS/JS files or `24 MiB` of TS/JS source, analysis falls back safely to syntactic AST parsing per file and marks `reducedSemanticCoverage: true` (`extractor_limit`).
  - **Multi-language structural parsing**: Uses `web-tree-sitter@0.26.11` with prebuilt grammars from `@2h2d/tree-sitter-wasms@0.2.1` loaded from packaged assets (no runtime network downloads) for Python, Java, Go, Rust, C, C++, and C#.
  - **Deterministic schema, manifest, and config extractors**: Extracts Prisma models/fields/relations, SQL `CREATE TABLE`/`ALTER TABLE` foreign keys, OpenAPI (YAML/JSON) endpoints, GraphQL schemas/fields, `package.json`, `pnpm-lock.yaml`, `requirements.txt`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `pom.xml`, `build.gradle`/`build.gradle.kts`, `.csproj`, `Dockerfile`, `docker-compose*.yml`, `.github/workflows/*.yml`, `render.yaml`, and environment variable **names only**.
- **Commit-aware resolution & snapshot isolation**: Reuses cached `FileParseFacts` by `(repositoryId, blobSha, parserVersion, extractorVersion)` and always re-resolves cross-file imports, re-export chains (cycle-guarded), calls, inheritance, and schema relations against the current commit. Ambiguous, external, and unresolved references are preserved accurately (`RESOLVED`, `EXTERNAL`, `UNRESOLVED`, `AMBIGUOUS`) instead of guessing from bare names.
- **Durable jobs & promotion**: `GitHubCodeAnalysisWorker` holds a 90-second DB lease (`CodeAnalysisWorkerLock`), resumes interrupted runs by phase (`prepare_files`, `parse_files`, `resolve_relationships`, `finalize`), isolates per-file parse failures, and updates `GitHubCodeAnalysisPromotion` only on `COMPLETED` or `PARTIAL` runs. Failed runs preserve the last promoted graph.
- **Deployment & environment**: Applied automatically via `prisma migrate deploy` in `start:prod` (`20261216130000_github_code_intelligence`). No new Render environment variables are required beyond the existing `DATABASE_URL`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `Y_GITHUB_ADMIN_TOKEN`, and `GITHUB_SOURCE_ENCRYPTION_KEY`. Offline unit tests are listed under `pnpm --filter @y/backend test:github`.

## Unified organizational dependency graph (Phase 4)

Phase 4 projects persisted Mnema organizational knowledge (`MnemaProject`, `MnemaFolder`, `MnemaDocument`, `MnemaDocumentVersion`) and persisted GitHub Phase 1/3 technical intelligence (`GitHubRepository`, `GitHubCodeAnalysisPromotion`, `CodeAnalysisRun`, `CodeEntity`, `CodeRelationship`) into a unified, scope-isolated graph stored in Neon PostgreSQL (`GraphNode`, `GraphEdge`, `GraphSourceSync`, `GraphSyncJob`, `GraphSyncWorkerLock`).

- **Partial source availability**: Each source syncs independently. Missing or rate-limited GitHub Phase 3 runs or absent Mnema runs are recorded as `PENDING`, `UNAVAILABLE`, or `FAILED` in `GraphSourceSync` without fabricating nodes or deleting previously confirmed graph records.
- **Deterministic, evidence-backed cross-domain resolution**: Connects Mnema projects/documents with GitHub repositories, files, API endpoints, database models, and symbols using explicit repository links, `sourceReference`, document metadata, HTTP route signatures, and backticked paths/identifiers, recording structured evidence, confidence (`0.0`–`1.0`), and resolution status (`RESOLVED`, `CANDIDATE`, `AMBIGUOUS`, `UNRESOLVED`).
- **Protected endpoints** (all require `Authorization: Bearer <Y_GITHUB_ADMIN_TOKEN>` via `GitHubAdminGuard` and never return encrypted blobs, raw markdown secrets, or credentials):

| Method and path | Purpose |
| --- | --- |
| `POST /graph/sync` | Queues unified graph synchronization (`GITHUB`, `MNEMA`, or both; optional `repositoryId`, `scopeId`, `force`, `Idempotency-Key`). |
| `POST /graph/sync/github` | Queues graph synchronization for GitHub sources only (plus cross-domain re-resolution). |
| `POST /graph/sync/mnema` | Queues graph synchronization for Mnema sources only (plus cross-domain re-resolution). |
| `GET /graph/sync/:jobId` | Reports graph sync job progress, stale/deleted reconciliation counts, and cross-domain resolution counts. |
| `GET /graph/summary` | Returns graph node/edge totals, breakdowns by source/type/category/resolution status, `complete`/`partial` indicators, and per-source sync health. |
| `GET /graph/nodes` | Paginated node search (`q`, `canonicalKey`, `nodeType`, `source`, `repositoryId`, `status`, `limit`, `cursor`). |
| `GET /graph/nodes/:nodeId` | Returns a single node and its incoming/outgoing active relationship counts. |
| `GET /graph/nodes/:nodeId/relationships` | Paginated incoming/outgoing/both relationships for a node with evidence and confidence. |
| `GET /graph/nodes/:nodeId/neighborhood` | Bounded BFS neighborhood traversal (`depth` 1–3, `limit` 1–500). |
| `GET /graph/edges` | Paginated edge search (`relationshipType`, `edgeCategory`, `source`, `resolutionStatus`, `minConfidence`, `repositoryId`, `limit`, `cursor`). |
| `GET /graph/path` | Bounded shortest-path lookup (`fromNodeId`, `toNodeId`, `maxDepth` 1–5, `limit` 1–200). |

- **Deployment & tests**: Applied automatically via `prisma migrate deploy` in `start:prod` (`20261216140000_unified_dependency_graph`). Offline fixture-based unit tests are listed under `pnpm --filter @y/backend test:graph`.

## Deterministic impact analysis engine (Phase 5)

Phase 5 calculates deterministic, policy-driven change impacts over the persisted Phase 4 graph (`ImpactAnalysisRun`, `ImpactFinding`) without calling GitHub, Mnema, or LLMs, and without mutating graph records.

- **Policy & traversal**: Uses bounded breadth-first search (`maxDepth` default `3`, hard cap `5`; `maxNodes` default `200`, hard cap `500`) governed by versioned rules (`impact-policy-v1`) that specify propagation direction, semantic classification (`DIRECT_DEPENDENCY`, `INDIRECT_DEPENDENCY`, `BREAKING_DEPENDENCY`, `CASCADE_CONTAINMENT`, `DOCUMENTATION_IMPACT`, `SPECIFICATION_ALIGNMENT`, `CANDIDATE_IMPACT`, `AMBIGUOUS_REVIEW`), and cycle/sibling guards.
- **Confidence & coverage**: Path confidence uses the conservative minimum edge confidence along the path. If GitHub or Mnema graph sources are unavailable, pending, failed, or stale, or traversal hits limits, the persisted run is marked `PARTIAL` with explicit `sourceCoverage` limitations.
- **Protected endpoints** (all require `Authorization: Bearer <Y_GITHUB_ADMIN_TOKEN>` via `GitHubAdminGuard`):

| Method and path | Purpose |
| --- | --- |
| `POST /impact/analyze` | Runs deterministic impact analysis for `{ nodeId, changeType: "MODIFY" \| "REMOVE", maxDepth?, maxNodes?, includeStale?, includeCandidateEdges? }` and persists the run and findings. |
| `GET /impact/policy` | Returns the versioned `impact-policy-v1` propagation rules and confidence composition rule. |
| `GET /impact/analyses/:analysisId` | Retrieves a persisted impact analysis run, summary counts, and source coverage. |
| `GET /impact/analyses/:analysisId/findings` | Paginated findings (`isDirect`, `classification`, `triageBand`, `requiresManualReview`, `limit` 1–500, `cursor`) with relationship paths, alternate paths, and supporting evidence. |

- **Deployment & tests**: Applied automatically via `prisma migrate deploy` in `start:prod` (`20261216150000_impact_analysis_engine`). Offline fixture-based unit tests are listed under `pnpm --filter @y/backend test:impact`.

## LLM reasoning & consequence explanation (Phase 6)

Phase 6 adds an evidence-grounded LLM interpretation layer (`ImpactExplanation`) on top of completed Phase 5 deterministic impact runs without modifying Phase 5 findings or policy calculations.

- **Provider & model**: Uses Groq Cloud Chat Completions (`https://api.groq.com/openai/v1/chat/completions`) via a provider-independent `LlmReasoningProvider` interface, defaulting to `openai/gpt-oss-120b` with `reasoning_effort: "medium"`, strict JSON Schema structured outputs (`impact-explanation-v1`), and `y-impact-explanation-v1` system rules.
- **Safety & validation**: Sends only allowlisted, bounded Phase 5 finding summaries and paths (never raw source files, documents, credentials, or private chain-of-thought), treats graph text as untrusted data, validates responses with Ajv, and rejects any fabricated `findingId` or `affectedNodeId`. Empty-finding analyses return a deterministic explanation without calling Groq.
- **Environment variables**:
  - `GROQ_API_KEY`: required to generate LLM explanations for non-empty analyses (if omitted, the backend still starts normally and returns `503 llm_provider_not_configured` when generation is requested).
  - `GROQ_MODEL`: defaults to `openai/gpt-oss-120b`.
  - `GROQ_API_BASE_URL`: defaults to `https://api.groq.com/openai/v1`.
  - `GROQ_TIMEOUT_MS`: defaults to `30000`.
  - `GROQ_REASONING_EFFORT`: defaults to `medium` (`low` | `medium` | `high`).
- **Protected endpoints** (all require `Authorization: Bearer <Y_GITHUB_ADMIN_TOKEN>` via `GitHubAdminGuard`):

| Method and path | Purpose |
| --- | --- |
| `POST /impact/analyses/:analysisId/explanation` | Generates (or returns cached) structured explanation (`{ "forceRegenerate": false }`) and persists it in `ImpactExplanation`. |
| `GET /impact/analyses/:analysisId/explanation` | Retrieves the latest persisted explanation without triggering regeneration. |

- **Deployment & tests**: Applied automatically via `prisma migrate deploy` in `start:prod` (`20261216160000_impact_explanation`). Offline mocked-provider unit tests are listed under `pnpm --filter @y/backend test:explanation`.

## Scenario planning & multi-change simulation (Phase 7)

Phase 7 introduces deterministic multi-change scenario planning (`Scenario`, `ScenarioChange`, `ScenarioAnalysis`, `ScenarioImpactFinding`) on top of the Phase 4 graph and Phase 5 deterministic impact engine.

- **Deterministic simulation & comparison**: Evaluates each proposed `MODIFY`, `REMOVE`, `DEPRECATE`, or `DISABLE` change against existing `GraphNode` records via `ImpactService` + `ImpactPersistence` without modifying source entities or inventing relationships, deduplicates affected nodes, identifies shared vs exclusive impacts, preserves per-finding confidence/uncertainty/stale flags, optionally references existing Phase 6 `ImpactExplanation` IDs (never invoking Groq), and persists immutable historical analysis snapshots (`onDelete: Restrict` against `Scenario`). `POST /scenarios/compare` compares two or more completed analyses and detects `SNAPSHOT_MISMATCH` and `INCOMPLETE_SOURCES`.
- **Protected endpoints** (all require `Authorization: Bearer <Y_GITHUB_ADMIN_TOKEN>` via `GitHubAdminGuard`):

| Method and path | Purpose |
| --- | --- |
| `POST /scenarios` | Creates a hypothetical scenario referencing existing `GraphNode` IDs. |
| `GET /scenarios` | Paginated listing and search (`status`, `q`, `cursor`, `limit`). |
| `POST /scenarios/compare` | Compares 2–10 completed `ScenarioAnalysis` snapshots (shared, exclusive, pairwise Jaccard overlap, snapshot comparability). |
| `GET /scenarios/:scenarioId` | Retrieves a scenario definition, proposed changes, and recent analyses. |
| `PATCH /scenarios/:scenarioId` | Updates a scenario definition/changes without mutating completed historical analyses. |
| `DELETE /scenarios/:scenarioId` | Deletes a draft/unused scenario (blocked with `409 scenario_has_immutable_analyses` once analyses exist). |
| `POST /scenarios/:scenarioId/analyze` | Executes deterministic multi-change simulation and persists an immutable `ScenarioAnalysis`. |
| `GET /scenarios/:scenarioId/analyses/:analysisId` | Retrieves a persisted scenario analysis and aggregated findings without re-running analysis. |
| `GET /scenarios/:scenarioId/analyses` | Paginated history of immutable scenario analyses. |

- **Deployment & tests**: Forward-only Prisma migration `20261216170000_scenario_planning` (`prisma migrate deploy` in `start:prod`). Offline fixture-based unit tests are listed under `pnpm --filter @y/backend test:scenarios` (not executed locally).
