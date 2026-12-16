import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service.ts';
import type { GitHubGraphAdapter } from './graph.github-adapter.ts';
import { GraphIntegrationError } from './graph.errors.ts';
import type { MnemaGraphAdapter } from './graph.mnema-adapter.ts';
import { GraphSyncPersistence } from './graph.sync.persistence.ts';
import { GraphSyncService } from './graph.sync.service.ts';

describe('Graph synchronization engine, idempotency, partial availability, and conservative reconciliation', () => {
  it('enqueues idempotent jobs and deduplicates active jobs with advisory locking', async () => {
    const priorJob = {
      id: 'gsj-1',
      scopeId: 'default',
      status: 'QUEUED',
      currentPhase: 'prepare',
      requestedSources: ['GITHUB', 'MNEMA'],
      createdAt: new Date(0),
    };
    const queries: string[] = [];
    let createCalls = 0;

    const tx = {
      $executeRaw: async (strings: TemplateStringsArray) => {
        queries.push(strings.join('?'));
        return 1;
      },
      gitHubRepository: {
        findUnique: async () => ({ id: 'repo-internal' }),
      },
      graphSyncJob: {
        findUnique: async (args: { where: { scopeId_idempotencyKey: { idempotencyKey: string } } }) =>
          args.where.scopeId_idempotencyKey.idempotencyKey === 'idem-1' ? priorJob : null,
        findFirst: async () => priorJob,
        create: async () => {
          createCalls += 1;
          throw new Error('unexpected create');
        },
      },
    };
    const prisma = {
      $transaction: async (op: (transaction: typeof tx) => Promise<unknown>) => op(tx),
    } as unknown as PrismaService;

    const persistence = new GraphSyncPersistence(prisma);
    const service = new GraphSyncService(
      persistence,
      {} as unknown as GitHubGraphAdapter,
      {} as unknown as MnemaGraphAdapter,
    );

    const first = await service.startSync({ idempotencyKey: 'idem-1' });
    assert.equal(first.created, false);
    assert.equal(first.jobId, 'gsj-1');
    assert.equal(createCalls, 0);
    assert.ok(queries[0]?.includes('pg_advisory_xact_lock'));

    const active = await service.startSync({ idempotencyKey: 'idem-2' });
    assert.equal(active.created, false);
    assert.equal(active.jobId, 'gsj-1');
  });

  it('skips unchanged revisions incrementally and preserves records on UNAVAILABLE/preserve vs DELETED/complete', async () => {
    const nodeUpdates: Array<{ status: string }> = [];
    const syncUpserts: Array<{ status: string }> = [];
    let rawSqlExecutes = 0;

    const makePrisma = (existingRevision: string | null, existingStatus: string) => ({
      $executeRaw: async () => {
        rawSqlExecutes += 1;
        return 1;
      },
      $transaction: async (op: (tx: unknown) => Promise<unknown>) => op({
        graphSyncWorkerLock: { updateMany: async () => ({ count: 1 }) },
        graphSyncJob: { updateMany: async () => ({ count: 1 }) },
      }),
      graphSourceSync: {
        findUnique: async () => existingRevision
          ? { id: 'sync-1', status: existingStatus, sourceRevision: existingRevision }
          : null,
        update: async () => undefined,
        upsert: async (args: { create: { status: string } }) => {
          syncUpserts.push({ status: args.create.status });
        },
      },
      graphNode: {
        findMany: async () => [
          { id: 'gn-present', canonicalKey: 'mnema:project:p1' },
          { id: 'gn-removed', canonicalKey: 'mnema:document:p1:old-doc' },
        ],
        updateMany: async (args: { data: { status: string } }) => {
          nodeUpdates.push({ status: args.data.status });
          return { count: 1 };
        },
      },
      graphEdge: {
        findMany: async () => [],
        updateMany: async () => ({ count: 0 }),
      },
    }) as unknown as PrismaService;

    const skipped = await new GraphSyncPersistence(makePrisma('rev-1', 'SYNCED')).applySourceScopePlan(
      'job-1',
      'worker-1',
      {
        scopeId: 'default',
        source: 'MNEMA',
        sourceScopeId: 'project:p1',
        repositoryId: null,
        projectId: 'p1',
        healthStatus: 'SYNCED',
        reconciliationMode: 'complete',
        sourceRevision: 'rev-1',
        errorCategory: null,
        errorMessage: null,
        metadata: {},
        nodes: [],
        edges: [],
      },
      false,
    );
    assert.equal(skipped.skippedUnchanged, true);
    assert.equal(rawSqlExecutes, 0);

    await new GraphSyncPersistence(makePrisma(null, 'PENDING')).applySourceScopePlan(
      'job-2',
      'worker-1',
      {
        scopeId: 'default',
        source: 'GITHUB',
        sourceScopeId: 'repo:r1',
        repositoryId: 'r1',
        projectId: null,
        healthStatus: 'UNAVAILABLE',
        reconciliationMode: 'preserve',
        sourceRevision: 'repo-only:1',
        errorCategory: 'rate_limited',
        errorMessage: 'rate limited',
        metadata: {},
        nodes: [],
        edges: [],
      },
      false,
    );
    assert.equal(nodeUpdates.length, 0);
    assert.equal(syncUpserts.at(-1)?.status, 'UNAVAILABLE');

    await new GraphSyncPersistence(makePrisma('rev-old', 'SYNCED')).applySourceScopePlan(
      'job-3',
      'worker-1',
      {
        scopeId: 'default',
        source: 'MNEMA',
        sourceScopeId: 'project:p1',
        repositoryId: null,
        projectId: 'p1',
        healthStatus: 'SYNCED',
        reconciliationMode: 'complete',
        sourceRevision: 'rev-new',
        errorCategory: null,
        errorMessage: null,
        metadata: {},
        nodes: [
          {
            scopeId: 'default',
            nodeType: 'PROJECT',
            source: 'MNEMA',
            sourceEntityId: 'p1',
            externalId: 'p1',
            repositoryId: null,
            projectId: 'p1',
            canonicalKey: 'mnema:project:p1',
            displayName: 'Y',
            description: null,
            metadata: {},
            sourceRevision: 'rev-new',
          },
        ],
        edges: [],
      },
      false,
    );
    assert.ok(nodeUpdates.some((u) => u.status === 'DELETED'));
  });

  it('marks sync PARTIAL when GitHub is unavailable while Mnema succeeds without deleting GitHub records', async () => {
    let finalizedStatus = '';
    const appliedSources: string[] = [];

    const service = new GraphSyncService(
      {
        getJobForWorker: async () => ({
          id: 'job-partial',
          scopeId: 'default',
          requestedSources: ['GITHUB', 'MNEMA'],
          repositoryId: null,
          diagnostics: null,
        }),
        setPhase: async () => undefined,
        applySourceScopePlan: async (_j: string, _w: string, plan: { source: string }) => {
          appliedSources.push(plan.source);
          return { processedNodes: 1, processedEdges: 0, staleNodes: 0, staleEdges: 0, deletedNodes: 0, deletedEdges: 0, skippedUnchanged: false };
        },
        loadCrossDomainInputs: async () => ({ mnemaProjects: [], documentContexts: [], githubNodes: [] }),
        areBothSourcesComplete: async () => false,
        reconcileCrossDomainEdges: async () => ({ processedEdges: 0, staleEdges: 0, deletedEdges: 0 }),
        finalizeJob: async (_j: string, _w: string, summary: { status: string }) => {
          finalizedStatus = summary.status;
        },
      } as unknown as GraphSyncPersistence,
      {
        extractPlans: async () => [
          {
            scopeId: 'default',
            source: 'GITHUB',
            sourceScopeId: 'repo:r1',
            repositoryId: 'r1',
            projectId: null,
            healthStatus: 'UNAVAILABLE',
            reconciliationMode: 'preserve',
            sourceRevision: null,
            errorCategory: 'rate_limited',
            errorMessage: null,
            metadata: {},
            nodes: [],
            edges: [],
          },
        ],
      } as unknown as GitHubGraphAdapter,
      {
        extractPlans: async () => ({
          plans: [
            {
              scopeId: 'default',
              source: 'MNEMA',
              sourceScopeId: 'project:p1',
              repositoryId: null,
              projectId: 'p1',
              healthStatus: 'SYNCED',
              reconciliationMode: 'complete',
              sourceRevision: 'rev-1',
              errorCategory: null,
              errorMessage: null,
              metadata: {},
              nodes: [],
              edges: [],
            },
          ],
          documentContexts: [],
        }),
      } as unknown as MnemaGraphAdapter,
    );

    await service.processJob('job-partial', 'worker-1');
    assert.deepEqual(appliedSources, ['GITHUB', 'MNEMA']);
    assert.equal(finalizedStatus, 'PARTIAL');
  });

  it('rejects unknown repository external IDs cleanly', async () => {
    const prisma = {
      $transaction: async (op: (tx: unknown) => Promise<unknown>) => op({
        $executeRaw: async () => 1,
        gitHubRepository: { findUnique: async () => null },
      }),
    } as unknown as PrismaService;
    const service = new GraphSyncService(
      new GraphSyncPersistence(prisma),
      {} as unknown as GitHubGraphAdapter,
      {} as unknown as MnemaGraphAdapter,
    );
    await assert.rejects(
      service.startSync({ externalRepositoryId: 999999n, idempotencyKey: null }),
      (error: unknown) => error instanceof GraphIntegrationError && error.category === 'graph_repository_not_found',
    );
  });
});
