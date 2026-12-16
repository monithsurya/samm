import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { GitHubAdminGuard } from './github.admin.guard.ts';
import { serializeFileParseFacts } from './github.code-analysis.json.ts';
import { CodeParserRegistry } from './github.code-analysis.parsers.ts';
import type { CodeAnalysisPersistence } from './github.code-analysis.persistence.ts';
import { GitHubCodeAnalysisService } from './github.code-analysis.service.ts';
import { TypeScriptParserAdapter } from './github.code-analysis.typescript.ts';
import { GitHubController } from './github.controller.ts';
import { GitHubIntegrationError } from './github.errors.ts';
import type { GitHubIngestionPersistence } from './github.ingestion.persistence.ts';
import type { GitHubIngestionService } from './github.ingestion.service.ts';
import type { GitHubConfiguration } from './github.config.ts';
import type { GitHubDiscoveryService } from './github.discovery.service.ts';

function serviceFor(deps: {
  ingestionPersistence?: Record<string, unknown>;
  ingestionService?: Record<string, unknown>;
  persistence?: Record<string, unknown>;
  parserRegistry?: CodeParserRegistry;
}): GitHubCodeAnalysisService {
  return new GitHubCodeAnalysisService(
    (deps.ingestionPersistence ?? {}) as unknown as GitHubIngestionPersistence,
    (deps.ingestionService ?? {}) as unknown as GitHubIngestionService,
    (deps.persistence ?? {}) as unknown as CodeAnalysisPersistence,
    deps.parserRegistry ?? new CodeParserRegistry(),
  );
}

describe('GitHub code analysis service, secret protection, and guarded controller APIs', () => {
  it('reuses cached FileParseFacts by blob SHA + versions without decrypting and re-resolves current-commit relationships', async () => {
    const previousKey = process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
    process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = Buffer.alloc(32, 7).toString('base64');
    try {
      const adapter = new TypeScriptParserAdapter();
      const cachedFacts = adapter.parseSyntactic(
        'src/unchanged.ts',
        `import { greet } from './target.js'; export function run() { return greet(); }`,
      );
      const targetFacts = adapter.parseSyntactic(
        'src/target.ts',
        `export function greet() { return 'ok'; }`,
      );

      let currentPhase = 'parse_files';
      const decryptedPaths: string[] = [];
      let clearedBeforeResolve = false;
      const persistedEntities: string[] = [];
      const persistedRelationships: Array<{ type: string; state: string }> = [];
      let finalized = false;

      const service = serviceFor({
        ingestionService: {
          readIngestedFileForAnalysis: async (_jobId: string, path: string) => {
            decryptedPaths.push(path);
            if (path === 'src/target.ts') {
              return { content: `export function greet() { return 'ok'; }`, contentHashSha256: 'a'.repeat(64) };
            }
            if (path === 'src/secret.ts') return null;
            return null;
          },
        },
        persistence: {
          getRunForWorker: async () => ({
            id: 'run-1',
            repositoryId: 'repo-1',
            ingestionJobId: 'ing-1',
            commitSha: '1111111',
            currentPhase,
            attemptCount: 1,
          }),
          heartbeat: async () => true,
          pendingFilesPage: async (_runId: string, cursor: string | undefined) => {
            if (cursor) return [];
            return [
              {
                id: 'f-unchanged',
                path: 'src/unchanged.ts',
                blobSha: 'blob-unchanged',
                sourceSize: 80n,
                language: 'typescript',
                parserVersion: new CodeParserRegistry().parserVersion('typescript'),
                extractorVersion: '1',
              },
              {
                id: 'f-secret',
                path: 'src/secret.ts',
                blobSha: 'blob-secret',
                sourceSize: 40n,
                language: 'typescript',
                parserVersion: new CodeParserRegistry().parserVersion('typescript'),
                extractorVersion: '1',
              },
            ];
          },
          findCachedParsedFiles: async () => new Map([
            [
              `blob-unchanged\0${new CodeParserRegistry().parserVersion('typescript')}\01`,
              {
                id: 'old-file-id',
                blobSha: 'blob-unchanged',
                parserVersion: new CodeParserRegistry().parserVersion('typescript'),
                extractorVersion: '1',
                parseFacts: cachedFacts,
                diagnostics: cachedFacts.diagnostics,
              },
            ],
          ]),
          markFileResult: async () => undefined,
          typeScriptFilesSummary: async () => ({
            files: [
              { id: 'f-unchanged', path: 'src/unchanged.ts', blobSha: 'blob-unchanged', sourceSize: 80n, parserStatus: 'PARSED' },
              { id: 'f-target', path: 'src/target.ts', blobSha: 'blob-target', sourceSize: 40n, parserStatus: 'PENDING' },
            ],
            totalBytes: 120,
          }),
          snapshotConfigFiles: async () => [],
          pendingFiles: async () => [],
          transitionToResolvePhase: async () => { currentPhase = 'resolve_relationships'; },
          clearRunGraph: async () => { clearedBeforeResolve = true; },
          listParsedFileFactsPage: async (_runId: string, cursor: string | undefined) => {
            if (cursor) return [];
            return [
              { path: 'src/unchanged.ts', parseFacts: serializeFileParseFacts(cachedFacts) },
              { path: 'src/target.ts', parseFacts: serializeFileParseFacts(targetFacts) },
            ];
          },
          listAllFileStatusesPage: async () => [],
          insertEntities: async (_r: string, _repo: string, _c: string, _w: string, entities: Array<{ name: string }>) => {
            persistedEntities.push(...entities.map((e) => e.name));
          },
          insertRelationships: async (
            _r: string, _repo: string, _c: string, _w: string,
            relationships: Array<{ relationshipType: string; resolutionState: string }>,
          ) => {
            persistedRelationships.push(...relationships.map((r) => ({ type: r.relationshipType, state: r.resolutionState })));
          },
          setPhase: async (_r: string, _w: string, phase: string) => { currentPhase = phase; },
          finalizeRun: async () => { finalized = true; },
        },
      });

      await service.processRun('run-1', 'worker-1');
      assert.equal(clearedBeforeResolve, true);
      assert.equal(finalized, true);
      assert.ok(persistedEntities.includes('greet'));
      assert.ok(persistedRelationships.some((r) => r.type === 'CALLS' && r.state === 'RESOLVED'));
      assert.equal(decryptedPaths.includes('src/secret.ts'), false);
    } finally {
      if (previousKey === undefined) delete process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
      else process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = previousKey;
    }
  });

  it('skips files flagged by readIngestedFileForAnalysis secret checks and isolates per-file parse failures', async () => {
    const previousKey = process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
    process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = Buffer.alloc(32, 8).toString('base64');
    try {
      const fileOutcomes: Array<{ id: string; status: string; reason?: string | null }> = [];
      let batchServed = false;
      let currentPhase = 'parse_files';

      const service = serviceFor({
        ingestionService: {
          readIngestedFileForAnalysis: async (_jobId: string, path: string) => {
            if (path === 'config/leaked.json') return null;
            if (path === 'prisma/bad.prisma') throw new Error('corrupt_blob');
            return { content: '{"name":"svc"}', contentHashSha256: 'b'.repeat(64) };
          },
        },
        persistence: {
          getRunForWorker: async () => ({
            id: 'run-2',
            repositoryId: 'repo-1',
            ingestionJobId: 'ing-1',
            commitSha: '2222222',
            currentPhase,
            attemptCount: 1,
          }),
          heartbeat: async () => true,
          pendingFilesPage: async () => [],
          typeScriptFilesSummary: async () => ({ files: [], totalBytes: 0 }),
          pendingFiles: async () => {
            if (batchServed) return [];
            batchServed = true;
            return [
              { id: 'f1', path: 'config/leaked.json', blobSha: 'b1', sourceSize: 10n, language: 'json', parserVersion: 'structured-1', extractorVersion: '1' },
              { id: 'f2', path: 'prisma/bad.prisma', blobSha: 'b2', sourceSize: 10n, language: 'prisma', parserVersion: 'structured-1', extractorVersion: '1' },
              { id: 'f3', path: 'package.json', blobSha: 'b3', sourceSize: 10n, language: 'json', parserVersion: 'structured-1', extractorVersion: '1' },
            ];
          },
          markFileResult: async (_r: string, _w: string, fileId: string, result: { parserStatus: string; skipReason?: string | null }) => {
            fileOutcomes.push({ id: fileId, status: result.parserStatus, reason: result.skipReason });
          },
          transitionToResolvePhase: async () => { currentPhase = 'finalize'; },
          finalizeRun: async () => undefined,
        },
      });

      await service.processRun('run-2', 'worker-1');
      assert.deepEqual(
        fileOutcomes.sort((a, b) => a.id.localeCompare(b.id)),
        [
          { id: 'f1', status: 'SKIPPED', reason: 'secret_detected' },
          { id: 'f2', status: 'FAILED', reason: undefined },
          { id: 'f3', status: 'PARSED', reason: undefined },
        ],
      );
    } finally {
      if (previousKey === undefined) delete process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
      else process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = previousKey;
    }
  });

  it('protects all code-analysis endpoints with GitHubAdminGuard, validates parameters, and never returns source text', async () => {
    const guards: unknown = Reflect.getMetadata(GUARDS_METADATA, GitHubController);
    assert.ok(Array.isArray(guards) && guards.includes(GitHubAdminGuard));

    const previousKey = process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
    process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = Buffer.alloc(32, 5).toString('base64');
    try {
      const service = serviceFor({
        ingestionPersistence: {
          analysisSnapshot: async () => ({
            repositoryId: 'repo-1',
            ingestionJobId: 'ing-1',
            commitSha: 'abcdef1234',
            baseCommitSha: null,
            defaultBranch: 'main',
          }),
        },
        persistence: {
          enqueueRun: async () => ({
            created: true,
            run: {
              id: 'run-99',
              ingestionJobId: 'ing-1',
              commitSha: 'abcdef1234',
              baseCommitSha: null,
              pipelineVersion: 'phase3-v1',
              status: 'QUEUED',
              currentPhase: 'prepare_files',
              totalFiles: 0,
              processedFiles: 0,
              parsedFiles: 0,
              skippedFiles: 0,
              unsupportedFiles: 0,
              failedFiles: 0,
              entityCount: 0,
              relationshipCount: 0,
              resolvedCount: 0,
              unresolvedCount: 0,
            },
          }),
          listEntities: async () => ({
            snapshot: { externalRepositoryId: 123n, runId: 'run-99', commitSha: 'abcdef1234' },
            entities: [{ id: 'ce_1', entityType: 'FUNCTION', name: 'run', path: 'src/index.ts' }],
            nextCursor: null,
          }),
        },
      });

      const controller = new GitHubController(
        {} as unknown as GitHubConfiguration,
        {} as unknown as GitHubDiscoveryService,
        {} as unknown as GitHubIngestionService,
        service,
      );

      const started = await controller.startCodeAnalysis('123', 'idem-1', 'abcdef1234', undefined);
      assert.equal(started.jobId, 'run-99');
      assert.equal(started.repositoryId, '123');

      const entities = await controller.listCodeEntities('123', undefined, 'FUNCTION', undefined, undefined, undefined, undefined, '50');
      assert.equal(entities.entities.length, 1);
      assert.equal('content' in entities, false);

      assert.throws(
        () => controller.listCodeRelationships('123', undefined, undefined, 'INVALID_STATE'),
        (error: unknown) => error instanceof GitHubIntegrationError && error.category === 'invalid_code_analysis_request',
      );
      assert.throws(
        () => controller.getCodeGraph('123', undefined, undefined, undefined, '9'),
        (error: unknown) => error instanceof GitHubIntegrationError && error.category === 'invalid_code_analysis_request',
      );
      assert.throws(
        () => controller.listCodeAnalysisModels('123', undefined, 'unknown_kind'),
        (error: unknown) => error instanceof GitHubIntegrationError && error.category === 'invalid_code_analysis_request',
      );
    } finally {
      if (previousKey === undefined) delete process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
      else process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = previousKey;
    }
  });
});
