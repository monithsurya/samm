import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { GitHubAdminGuard } from '../github/github.admin.guard.ts';
import type { PrismaService } from '../prisma/prisma.service.ts';
import { ImpactController } from './impact.controller.ts';
import { ImpactIntegrationError } from './impact.errors.ts';
import { ImpactPersistence } from './impact.persistence.ts';
import { ImpactService } from './impact.service.ts';

describe('Phase 5 impact persistence, source uncertainty, scope isolation, and controller APIs (synthetic fixtures)', () => {
  it('enforces GitHubAdminGuard on ImpactController and validates POST /impact/analyze and findings query DTOs', async () => {
    const guards: unknown = Reflect.getMetadata(GUARDS_METADATA, ImpactController);
    assert.ok(Array.isArray(guards) && guards.includes(GitHubAdminGuard));

    const controller = new ImpactController({
      analyze: async (dto: { nodeId: string; changeType: string; maxDepth: number; maxNodes: number }) => ({
        analysisId: 'imp-1',
        status: 'COMPLETED',
        changeType: dto.changeType,
        rootNode: { nodeId: dto.nodeId },
        limits: { maxDepth: dto.maxDepth, maxNodes: dto.maxNodes, truncated: false },
      }),
      getPolicy: () => ({ rulesetVersion: 'impact-policy-v1', rules: [] }),
      getAnalysis: async (scopeId: string, analysisId: string) => ({ analysisId, scopeId, status: 'COMPLETED' }),
      listFindings: async () => ({ analysisId: 'imp-1', findings: [], nextCursor: null }),
    } as unknown as ImpactService);

    const created = await controller.analyze({
      nodeId: 'gn_123',
      changeType: 'MODIFY',
      maxDepth: 3,
      maxNodes: 200,
    });
    assert.equal(created.analysisId, 'imp-1');

    assert.throws(
      () => controller.analyze({ nodeId: 'gn_123', changeType: 'DELETE_ALL' }),
      (error: unknown) => error instanceof ImpactIntegrationError && error.category === 'invalid_impact_request',
    );
    assert.throws(
      () => controller.analyze({ nodeId: 'gn_123', changeType: 'MODIFY', maxDepth: 6 }),
      (error: unknown) => error instanceof ImpactIntegrationError && error.category === 'invalid_impact_request',
    );
    assert.throws(
      () => controller.analyze({ nodeId: 'gn_123', changeType: 'MODIFY', maxNodes: 501 }),
      (error: unknown) => error instanceof ImpactIntegrationError && error.category === 'invalid_impact_request',
    );
    assert.throws(
      () => controller.listFindings('imp-1', 'bad scope!'),
      (error: unknown) => error instanceof ImpactIntegrationError && error.category === 'invalid_impact_request',
    );
  });

  it('rejects missing root nodes and enforces scopeId isolation across analysis retrieval and findings cursors', async () => {
    const capturedQueries: Array<Record<string, unknown>> = [];
    const prisma = {
      graphNode: {
        findFirst: async (args: { where: Record<string, unknown> }) => {
          capturedQueries.push(args.where);
          return null;
        },
      },
      impactAnalysisRun: {
        findUnique: async (args: { where: { id_scopeId: { id: string; scopeId: string } } }) => {
          if (args.where.id_scopeId.scopeId !== 'scope-a') return null;
          return {
            id: args.where.id_scopeId.id,
            scopeId: 'scope-a',
            status: 'COMPLETED',
            totalFindings: 1,
          };
        },
      },
    } as unknown as PrismaService;

    const persistence = new ImpactPersistence(prisma);
    await assert.rejects(
      persistence.findRootNode('scope-a', 'missing-node'),
      (error: unknown) => error instanceof ImpactIntegrationError && error.category === 'impact_node_not_found',
    );
    assert.equal(capturedQueries[0]?.['scopeId'], 'scope-a');

    await assert.rejects(
      persistence.getAnalysis('scope-b', 'imp-1'),
      (error: unknown) => error instanceof ImpactIntegrationError && error.category === 'impact_analysis_not_found',
    );

    const foreignCursor = Buffer.from('imp-other\01', 'utf8').toString('base64url');
    await assert.rejects(
      persistence.listFindings({
        scopeId: 'scope-a',
        analysisId: 'imp-1',
        cursor: foreignCursor,
        limit: 50,
      }),
      (error: unknown) => error instanceof ImpactIntegrationError && error.category === 'impact_scope_conflict',
    );
  });

  it('marks analysis PARTIAL and discloses unavailable source coverage when Mnema is unavailable', async () => {
    let persistedStatus = '';
    let persistedFindingsCount = 0;

    const prisma = {
      graphNode: {
        findFirst: async () => ({
          id: 'gn-root',
          scopeId: 'default',
          nodeType: 'DATABASE_MODEL',
          source: 'GITHUB',
          repositoryId: 'repo-1',
          projectId: null,
          canonicalKey: 'github:code:repo-1:m1',
          displayName: 'User',
          sourceRevision: 'sha-1',
          status: 'ACTIVE',
          lastSeenAt: new Date(0),
        }),
        findMany: async () => [],
        count: async () => 1,
      },
      graphEdge: {
        findMany: async () => [],
        count: async () => 0,
      },
      graphSourceSync: {
        findMany: async () => [
          {
            source: 'GITHUB',
            sourceScopeId: 'repo:repo-1',
            repositoryId: 'repo-1',
            projectId: null,
            status: 'SYNCED',
            lastSuccessfulSyncAt: new Date(0),
            sourceRevision: 'sha-1',
            errorCategory: null,
          },
          {
            source: 'MNEMA',
            sourceScopeId: 'global',
            repositoryId: null,
            projectId: null,
            status: 'UNAVAILABLE',
            lastSuccessfulSyncAt: null,
            sourceRevision: null,
            errorCategory: 'mnema_projects_unavailable',
          },
        ],
      },
      impactAnalysisRun: {
        create: async () => ({
          id: 'imp-run-1',
          scopeId: 'default',
          status: 'RUNNING',
        }),
      },
      $transaction: async (op: (tx: unknown) => Promise<unknown>) =>
        op({
          impactFinding: {
            createMany: async (args: { data: unknown[] }) => {
              persistedFindingsCount += args.data.length;
            },
          },
          impactAnalysisRun: {
            update: async (args: { data: Record<string, unknown> }) => {
              persistedStatus = String(args.data['status']);
              return {
                id: 'imp-run-1',
                scopeId: 'default',
                rootNodeId: 'gn-root',
                rootNodeCanonicalKey: 'github:code:repo-1:m1',
                rootNodeType: 'DATABASE_MODEL',
                rootNodeDisplayName: 'User',
                rootNodeStatus: 'ACTIVE',
                changeType: 'MODIFY',
                rulesetVersion: 'impact-policy-v1',
                status: persistedStatus,
                maxDepth: 3,
                maxNodes: 200,
                directAffectedCount: 0,
                indirectAffectedCount: 0,
                totalFindings: 0,
                manualReviewCount: 0,
                ambiguousCount: 0,
                staleCount: 0,
                truncated: false,
                graphSnapshotInfo: {},
                sourceCoverage: args.data['sourceCoverage'],
                summary: args.data['summary'],
                errorCategory: null,
                createdAt: new Date(0),
                completedAt: new Date(1),
              };
            },
          },
        }),
    } as unknown as PrismaService;

    const service = new ImpactService(new ImpactPersistence(prisma));
    const response = await service.analyze({
      scopeId: 'default',
      nodeId: 'gn-root',
      changeType: 'MODIFY',
      maxDepth: 3,
      maxNodes: 200,
      includeStale: true,
      includeCandidateEdges: true,
    });

    assert.equal(persistedStatus, 'PARTIAL');
    assert.equal(response.status, 'PARTIAL');
    assert.equal(persistedFindingsCount, 0);
    const coverage = response.sourceCoverage as { complete: boolean; mnemaStatus: string; limitations: string[] };
    assert.equal(coverage.complete, false);
    assert.equal(coverage.mnemaStatus, 'UNAVAILABLE');
    assert.ok(coverage.limitations.some((line) => line.includes('Mnema')));
  });

  it('persists FAILED status and blocks findings retrieval when analysis execution fails midway', async () => {
    let failedStatus = '';
    const prisma = {
      graphNode: {
        findFirst: async () => ({
          id: 'gn-root',
          scopeId: 'default',
          nodeType: 'FUNCTION',
          source: 'GITHUB',
          repositoryId: 'repo-1',
          projectId: null,
          canonicalKey: 'github:code:repo-1:fn1',
          displayName: 'run',
          sourceRevision: 'sha-1',
          status: 'ACTIVE',
          lastSeenAt: new Date(0),
        }),
        count: async () => 1,
      },
      graphEdge: {
        findMany: async () => {
          throw new Error('simulated_db_failure');
        },
        count: async () => 0,
      },
      graphSourceSync: {
        findMany: async () => [],
      },
      impactAnalysisRun: {
        create: async () => ({ id: 'imp-failed', scopeId: 'default', status: 'RUNNING' }),
        updateMany: async (args: { data: { status: string } }) => {
          failedStatus = args.data.status;
          return { count: 1 };
        },
        findUnique: async () => ({
          id: 'imp-failed',
          scopeId: 'default',
          status: 'FAILED',
          totalFindings: 0,
        }),
      },
    } as unknown as PrismaService;

    const persistence = new ImpactPersistence(prisma);
    const service = new ImpactService(persistence);

    await assert.rejects(
      service.analyze({
        scopeId: 'default',
        nodeId: 'gn-root',
        changeType: 'MODIFY',
        maxDepth: 2,
        maxNodes: 50,
        includeStale: true,
        includeCandidateEdges: true,
      }),
      (error: unknown) => error instanceof ImpactIntegrationError && error.category === 'impact_persistence_error',
    );
    assert.equal(failedStatus, 'FAILED');

    await assert.rejects(
      persistence.listFindings({ scopeId: 'default', analysisId: 'imp-failed', limit: 20 }),
      (error: unknown) => error instanceof ImpactIntegrationError && error.category === 'impact_scope_conflict',
    );
  });
});
