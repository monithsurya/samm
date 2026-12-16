import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service.ts';
import { GitHubIntegrationError } from './github.errors.ts';
import { CodeAnalysisPersistence } from './github.code-analysis.persistence.ts';

describe('GitHub code analysis persistence coordination and snapshot isolation', () => {
  it('deduplicates idempotent and active runs under a repository FOR UPDATE lock', async () => {
    const priorRun = { id: 'run-1', status: 'QUEUED', currentPhase: 'prepare_files' };
    const queries: string[] = [];
    let createCalls = 0;

    const tx = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        queries.push(strings.join('?'));
        return [{ id: 'repo-1' }];
      },
      codeAnalysisRun: {
        findUnique: async (args: { where: { repositoryId_idempotencyKey: { idempotencyKey: string } } }) =>
          args.where.repositoryId_idempotencyKey.idempotencyKey === 'key-1' ? priorRun : null,
        findFirst: async () => priorRun,
        create: async () => {
          createCalls += 1;
          throw new Error('unexpected create');
        },
      },
    };
    const prisma = {
      $transaction: async (op: (transaction: typeof tx) => Promise<unknown>) => op(tx),
    } as unknown as PrismaService;
    const persistence = new CodeAnalysisPersistence(prisma);

    const idempotent = await persistence.enqueueRun({
      repositoryId: 'repo-1',
      ingestionJobId: 'ing-1',
      commitSha: 'aaaaaaa',
      baseCommitSha: null,
      idempotencyKey: 'key-1',
      pipelineVersion: 'phase3-v1',
      parserVersions: { pipeline: 'phase3-v1' },
    });
    assert.equal(idempotent.created, false);
    assert.equal(idempotent.run.id, 'run-1');
    assert.equal(createCalls, 0);
    assert.ok(queries[0]?.includes('FOR UPDATE'));

    const active = await persistence.enqueueRun({
      repositoryId: 'repo-1',
      ingestionJobId: 'ing-1',
      commitSha: 'aaaaaaa',
      baseCommitSha: null,
      idempotencyKey: 'key-2',
      pipelineVersion: 'phase3-v1',
      parserVersions: { pipeline: 'phase3-v1' },
    });
    assert.equal(active.created, false);
    assert.equal(active.run.id, 'run-1');
  });

  it('claims queued or lease-expired runs and rejects stale worker leases', async () => {
    const rawQueries: string[] = [];
    const tx = {
      $executeRaw: async () => 1,
      $queryRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        rawQueries.push(sql);
        if (sql.includes('CodeAnalysisWorkerLock')) return [{ id: 'code-analysis' }];
        return [{ id: 'run-claimed' }];
      },
      codeAnalysisWorkerLock: {
        findUnique: async () => ({ leaseOwner: null, leaseExpiresAt: null }),
        update: async () => undefined,
      },
    };
    const prisma = {
      $transaction: async (op: (transaction: typeof tx) => Promise<unknown>) => op(tx),
      codeAnalysisRun: {
        findFirst: async () => null,
      },
    } as unknown as PrismaService;
    const persistence = new CodeAnalysisPersistence(prisma);

    const claimed = await persistence.claimNextRun('worker-1');
    assert.equal(claimed, 'run-claimed');
    assert.ok(rawQueries.some((sql) => sql.includes('FOR UPDATE SKIP LOCKED') && sql.includes('CodeAnalysisStatus')));

    await assert.rejects(
      persistence.getRunForWorker('run-claimed', 'stale-worker'),
      (error: unknown) => error instanceof GitHubIntegrationError && error.category === 'code_analysis_conflict',
    );
  });

  it('preserves the previous promoted graph when a run fails and promotes only COMPLETED or PARTIAL runs', async () => {
    let promotionUpserts = 0;
    let updatedStatus = '';

    const makePrisma = (parsedFiles: number, failedFiles: number) => {
      const tx = {
        codeAnalysisRun: {
          updateMany: async (args: { data: { status: string } }) => {
            updatedStatus = args.data.status;
            return { count: 1 };
          },
        },
        gitHubCodeAnalysisPromotion: {
          upsert: async () => {
            promotionUpserts += 1;
          },
        },
        codeAnalysisWorkerLock: {
          updateMany: async () => ({ count: 1 }),
        },
      };
      return {
        $transaction: async (op: (transaction: typeof tx) => Promise<unknown>) => op(tx),
        codeAnalysisRun: {
          findFirst: async () => ({ id: 'run-x', repositoryId: 'repo-1', status: 'RUNNING', leaseOwner: 'worker-1' }),
        },
        codeFileAnalysis: {
          count: async (args: { where: { parserStatus: string } }) => {
            if (args.where.parserStatus === 'PARSED') return parsedFiles;
            if (args.where.parserStatus === 'FAILED') return failedFiles;
            return 0;
          },
        },
        codeEntity: { count: async () => parsedFiles * 2 },
        codeRelationship: { count: async () => parsedFiles },
      } as unknown as PrismaService;
    };

    await new CodeAnalysisPersistence(makePrisma(0, 3)).finalizeRun('run-x', 'worker-1');
    assert.equal(updatedStatus, 'FAILED');
    assert.equal(promotionUpserts, 0);

    await new CodeAnalysisPersistence(makePrisma(4, 1)).finalizeRun('run-x', 'worker-1');
    assert.equal(updatedStatus, 'PARTIAL');
    assert.equal(promotionUpserts, 1);
  });

  it('rejects pagination cursors from another run snapshot and scopes queries by repositoryId and runId', async () => {
    const capturedWhere: Array<Record<string, unknown>> = [];
    const prisma = {
      gitHubRepository: {
        findUnique: async () => ({ id: 'repo-1', externalId: 123n, fullName: 'acme/app' }),
      },
      gitHubCodeAnalysisPromotion: {
        findUnique: async () => ({
          run: {
            id: 'run-2',
            ingestionJobId: 'ing-2',
            commitSha: 'bbbbbbb',
            baseCommitSha: null,
            pipelineVersion: 'phase3-v1',
            status: 'COMPLETED',
            completedAt: new Date(0),
            parserVersions: {},
            diagnostics: null,
          },
        }),
      },
      codeEntity: {
        findMany: async (args: { where: Record<string, unknown> }) => {
          capturedWhere.push(args.where);
          return [
            {
              id: 'ce_1',
              entityType: 'FILE',
              name: 'index.ts',
              qualifiedName: 'src/index.ts',
              path: 'src/index.ts',
              startLine: null,
              endLine: null,
              language: 'typescript',
              visibility: null,
              extractorName: 'ts',
              extractorVersion: '1',
              metadata: null,
            },
            {
              id: 'ce_2',
              entityType: 'FUNCTION',
              name: 'main',
              qualifiedName: 'main',
              path: 'src/index.ts',
              startLine: 1,
              endLine: 3,
              language: 'typescript',
              visibility: 'exported',
              extractorName: 'ts',
              extractorVersion: '1',
              metadata: null,
            },
          ];
        },
      },
    } as unknown as PrismaService;
    const persistence = new CodeAnalysisPersistence(prisma);

    const page = await persistence.listEntities(123n, { limit: 1 });
    assert.equal(page.entities.length, 1);
    assert.ok(page.nextCursor);
    assert.equal(capturedWhere[0]?.['runId'], 'run-2');
    assert.equal(capturedWhere[0]?.['repositoryId'], 'repo-1');

    const foreignCursor = Buffer.from('run-1\0ce_1', 'utf8').toString('base64url');
    await assert.rejects(
      persistence.listEntities(123n, { cursor: foreignCursor, limit: 10 }),
      (error: unknown) => error instanceof GitHubIntegrationError && error.category === 'code_analysis_conflict',
    );
  });
});
