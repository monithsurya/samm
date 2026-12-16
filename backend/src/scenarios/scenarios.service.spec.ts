import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { GitHubAdminGuard } from '../github/github.admin.guard.ts';
import type { ImpactPersistence } from '../impact/impact.persistence.ts';
import type { ImpactService } from '../impact/impact.service.ts';
import type { PrismaService } from '../prisma/prisma.service.ts';
import { ScenariosComparisonService } from './scenarios.comparison.service.ts';
import { ScenariosController } from './scenarios.controller.ts';
import { ScenariosEngine } from './scenarios.engine.ts';
import { ScenarioIntegrationError } from './scenarios.errors.ts';
import { ScenariosPersistence } from './scenarios.persistence.ts';
import { ScenariosService } from './scenarios.service.ts';

function createInMemoryScenarioPrisma() {
  const nodes = new Map<string, {
    id: string;
    scopeId: string;
    nodeType: string;
    source: string;
    canonicalKey: string;
    displayName: string;
    status: string;
    sourceRevision: string | null;
  }>([
    [
      'gn_db_user',
      {
        id: 'gn_db_user',
        scopeId: 'scope-a',
        nodeType: 'DATABASE_MODEL',
        source: 'GITHUB',
        canonicalKey: 'github:db_model:User',
        displayName: 'User',
        status: 'ACTIVE',
        sourceRevision: 'sha-1',
      },
    ],
    [
      'gn_other_scope',
      {
        id: 'gn_other_scope',
        scopeId: 'scope-b',
        nodeType: 'MODULE',
        source: 'GITHUB',
        canonicalKey: 'github:module:Other',
        displayName: 'Other',
        status: 'ACTIVE',
        sourceRevision: 'sha-2',
      },
    ],
  ]);

  const scenarios = new Map<string, {
    id: string;
    scopeId: string;
    name: string;
    description: string;
    rationale: string | null;
    status: string;
    createdAt: Date;
    updatedAt: Date;
  }>();
  let scenarioChanges: Array<{
    id: string;
    scenarioId: string;
    scopeId: string;
    nodeId: string;
    changeType: string;
    description: string | null;
    orderIndex: number;
  }> = [];
  const analyses = new Map<string, Record<string, unknown>>();
  const analysisFindings = new Map<string, Array<Record<string, unknown>>>();

  let seq = 0;

  const client = {
    graphNode: {
      findMany: async (args: { where: { scopeId: string; id: { in: string[] } } }) =>
        args.where.id.in
          .map((id) => nodes.get(id))
          .filter((n): n is NonNullable<typeof n> => Boolean(n && n.scopeId === args.where.scopeId)),
    },
    scenario: {
      create: async (args: {
        data: {
          scopeId: string;
          name: string;
          description: string;
          rationale: string | null;
          status: string;
          changes: { create: Array<{ scopeId: string; nodeId: string; changeType: string; description: string | null; orderIndex: number }> };
        };
      }) => {
        seq += 1;
        const id = `sc_${seq}`;
        const now = new Date('2026-12-16T01:00:00.000Z');
        const row = {
          id,
          scopeId: args.data.scopeId,
          name: args.data.name,
          description: args.data.description,
          rationale: args.data.rationale,
          status: args.data.status,
          createdAt: now,
          updatedAt: now,
        };
        scenarios.set(id, row);
        const createdChanges = args.data.changes.create.map((c, idx) => ({
          id: `sc_chg_${seq}_${idx}`,
          scenarioId: id,
          scopeId: c.scopeId,
          nodeId: c.nodeId,
          changeType: c.changeType,
          description: c.description,
          orderIndex: c.orderIndex,
        }));
        scenarioChanges.push(...createdChanges);
        return {
          ...row,
          changes: createdChanges.map((c) => ({ ...c, node: nodes.get(c.nodeId)! })),
        };
      },
      findUnique: async (args: { where: { id_scopeId: { id: string; scopeId: string } } }) => {
        const sc = scenarios.get(args.where.id_scopeId.id);
        if (!sc || sc.scopeId !== args.where.id_scopeId.scopeId) return null;
        const changes = scenarioChanges
          .filter((c) => c.scenarioId === sc.id)
          .sort((a, b) => a.orderIndex - b.orderIndex)
          .map((c) => ({ ...c, node: nodes.get(c.nodeId)! }));
        const scAnalyses = [...analyses.values()].filter((a) => a['scenarioId'] === sc.id);
        return { ...sc, changes, analyses: scAnalyses };
      },
      update: async (args: {
        where: { id_scopeId: { id: string; scopeId: string } };
        data: Partial<{ name: string; description: string; rationale: string | null; status: string }>;
      }) => {
        const sc = scenarios.get(args.where.id_scopeId.id);
        if (!sc || sc.scopeId !== args.where.id_scopeId.scopeId) return null;
        Object.assign(sc, args.data, { updatedAt: new Date('2026-12-16T02:00:00.000Z') });
        const changes = scenarioChanges
          .filter((c) => c.scenarioId === sc.id)
          .sort((a, b) => a.orderIndex - b.orderIndex)
          .map((c) => ({ ...c, node: nodes.get(c.nodeId)! }));
        return { ...sc, changes };
      },
      delete: async (args: { where: { id_scopeId: { id: string; scopeId: string } } }) => {
        const sc = scenarios.get(args.where.id_scopeId.id);
        if (!sc || sc.scopeId !== args.where.id_scopeId.scopeId) return null;
        scenarios.delete(sc.id);
        scenarioChanges = scenarioChanges.filter((c) => c.scenarioId !== sc.id);
        return sc;
      },
    },
    scenarioChange: {
      deleteMany: async (args: { where: { scenarioId: string } }) => {
        scenarioChanges = scenarioChanges.filter((c) => c.scenarioId !== args.where.scenarioId);
        return { count: 1 };
      },
      createMany: async (args: {
        data: Array<{ scenarioId: string; scopeId: string; nodeId: string; changeType: string; description: string | null; orderIndex: number }>;
      }) => {
        for (const item of args.data) {
          seq += 1;
          scenarioChanges.push({ id: `sc_chg_${seq}`, ...item });
        }
        return { count: args.data.length };
      },
    },
    scenarioAnalysis: {
      count: async (args: { where: { scenarioId: string; scopeId: string } }) =>
        [...analyses.values()].filter(
          (a) => a['scenarioId'] === args.where.scenarioId && a['scopeId'] === args.where.scopeId,
        ).length,
      create: async (args: { data: Record<string, unknown> }) => {
        seq += 1;
        const id = `sa_${seq}`;
        const row = { id, createdAt: new Date('2026-12-16T01:30:00.000Z'), ...args.data };
        analyses.set(id, row);
        return row;
      },
      update: async (args: { where: { id_scopeId: { id: string; scopeId: string } }; data: Record<string, unknown> }) => {
        const row = analyses.get(args.where.id_scopeId.id);
        if (!row) throw new Error('missing analysis');
        Object.assign(row, args.data);
        return row;
      },
      findUnique: async (args: { where: { id_scopeId: { id: string; scopeId: string } } }) => {
        const row = analyses.get(args.where.id_scopeId.id);
        if (!row || row['scopeId'] !== args.where.id_scopeId.scopeId) return null;
        return {
          ...row,
          findings: analysisFindings.get(String(row['id'])) ?? [],
        };
      },
    },
    scenarioImpactFinding: {
      createMany: async (args: { data: Array<Record<string, unknown>> }) => {
        for (const item of args.data) {
          const aid = String(item['scenarioAnalysisId']);
          const list = analysisFindings.get(aid) ?? [];
          list.push(item);
          analysisFindings.set(aid, list);
        }
        return { count: args.data.length };
      },
    },
    impactExplanation: {
      findMany: async () => [],
    },
  };

  return {
    prisma: {
      ...client,
      $transaction: async <T>(fn: (tx: typeof client) => Promise<T>) => fn(client),
    } as unknown as PrismaService,
    analyses,
  };
}

describe('Phase 7 scenario persistence, immutability, incomplete sources, auth, and controller APIs (synthetic fixtures)', () => {
  it('enforces GitHubAdminGuard on ScenariosController and validates route inputs including compare before param routes', async () => {
    const guards: unknown = Reflect.getMetadata(GUARDS_METADATA, ScenariosController);
    assert.ok(Array.isArray(guards) && guards.includes(GitHubAdminGuard));

    const prevToken = process.env['Y_GITHUB_ADMIN_TOKEN'];
    process.env['Y_GITHUB_ADMIN_TOKEN'] = 'test-admin-secret';
    try {
      const guard = new GitHubAdminGuard();
      assert.throws(
        () =>
          guard.canActivate({
            switchToHttp: () => ({
              getRequest: () => ({ headers: { authorization: 'Bearer wrong-secret' } }),
            }),
          } as unknown as ExecutionContext),
        UnauthorizedException,
      );
      assert.equal(
        guard.canActivate({
          switchToHttp: () => ({
            getRequest: () => ({ headers: { authorization: 'Bearer test-admin-secret' } }),
          }),
        } as unknown as ExecutionContext),
        true,
      );
    } finally {
      if (prevToken === undefined) delete process.env['Y_GITHUB_ADMIN_TOKEN'];
      else process.env['Y_GITHUB_ADMIN_TOKEN'] = prevToken;
    }

    const controller = new ScenariosController(
      {
        createScenario: async (dto: { name: string }) => ({ scenarioId: 'sc-1', name: dto.name }),
        listScenarios: async () => ({ scopeId: 'default', scenarios: [], nextCursor: null }),
        getScenario: async (_s: string, id: string) => ({ scenarioId: id }),
        updateScenario: async (dto: { scenarioId: string }) => ({ scenarioId: dto.scenarioId }),
        deleteScenario: async (_s: string, id: string) => ({ deleted: true, scenarioId: id }),
        analyzeScenario: async (dto: { scenarioId: string }) => ({ scenarioId: dto.scenarioId, analysisId: 'sa-1' }),
        getScenarioAnalysis: async (_s: string, scenarioId: string, analysisId: string) => ({ scenarioId, analysisId }),
        listScenarioAnalyses: async () => ({ scopeId: 'default', scenarioId: 'sc-1', analyses: [], nextCursor: null }),
      } as unknown as ScenariosService,
      {
        compare: async (dto: { analysisIds: string[] }) => ({ analysisIds: dto.analysisIds }),
      } as unknown as ScenariosComparisonService,
    );

    const created = await controller.createScenario({
      name: 'Fixture scenario',
      description: 'Test create',
      changes: [{ nodeId: 'gn_1', changeType: 'MODIFY' }],
    });
    assert.equal(created.scenarioId, 'sc-1');

    assert.throws(
      () =>
        controller.createScenario({
          name: 'Invalid change',
          description: 'Invalid change type',
          changes: [{ nodeId: 'gn_1', changeType: 'DROP_ALL' }],
        }),
      (err: unknown) => err instanceof ScenarioIntegrationError && err.category === 'invalid_scenario_request',
    );
    assert.throws(
      () => controller.compareScenarios({ analysisIds: ['only-one'] }),
      (err: unknown) => err instanceof ScenarioIntegrationError && err.category === 'invalid_scenario_request',
    );
  });

  it('rejects nonexistent or cross-scope graph nodes, preserves immutable historical analyses on update, blocks delete with history, and surfaces partial source coverage', async () => {
    const { prisma } = createInMemoryScenarioPrisma();
    const persistence = new ScenariosPersistence(prisma);
    const engine = new ScenariosEngine();

    const impactPersistence = {
      computeSourceCoverage: async () => ({
        githubStatus: 'PARTIAL',
        mnemaStatus: 'COMPLETED',
        githubLastSuccessAt: null,
        mnemaLastSuccessAt: '2026-12-16T00:00:00.000Z',
        staleNodeCount: 0,
        ambiguousEdgeCount: 0,
        candidateEdgeCount: 0,
        complete: false,
        limitations: ['GitHub ingestion is PARTIAL; technical dependency coverage is incomplete.'],
      }),
    } as unknown as ImpactPersistence;

    const impactService = {
      analyze: async () => ({
        analysisId: 'imp-run-1',
        status: 'COMPLETED',
        limits: { truncated: false },
        summary: {
          directAffected: 1,
          indirectAffected: 0,
          totalFindings: 1,
          requiresManualReview: 0,
          ambiguous: 0,
          stale: 0,
        },
        sourceCoverage: {
          githubStatus: 'PARTIAL',
          mnemaStatus: 'COMPLETED',
          githubLastSuccessAt: null,
          mnemaLastSuccessAt: '2026-12-16T00:00:00.000Z',
          staleNodeCount: 0,
          ambiguousEdgeCount: 0,
          candidateEdgeCount: 0,
          complete: false,
          limitations: ['GitHub ingestion is PARTIAL; technical dependency coverage is incomplete.'],
        },
      }),
      listFindings: async () => ({
        findings: [
          {
            findingId: 'imp-f1',
            affectedNodeId: 'gn_doc_1',
            affectedNodeCanonicalKey: 'mnema:document:user-spec',
            affectedNodeType: 'DOCUMENT',
            affectedNodeSource: 'MNEMA',
            affectedNodeDisplayName: 'User Spec',
            affectedNodeStatus: 'ACTIVE',
            isDirect: true,
            depth: 1,
            classification: 'DOCUMENTATION_DEPENDENCY',
            confidence: 0.9,
            requiresManualReview: false,
            hasAmbiguousEdge: false,
            hasStaleNode: false,
            sourceFreshness: { status: 'CURRENT' },
          },
        ],
      }),
    } as unknown as ImpactService;

    const service = new ScenariosService(persistence, engine, impactService, impactPersistence);

    await assert.rejects(
      service.createScenario({
        scopeId: 'scope-a',
        name: 'Missing node',
        description: 'Should reject missing node',
        rationale: null,
        status: 'DRAFT',
        changes: [{ nodeId: 'gn_missing', changeType: 'MODIFY', description: null }],
      }),
      (err: unknown) => err instanceof ScenarioIntegrationError && err.category === 'scenario_node_not_found',
    );

    await assert.rejects(
      service.createScenario({
        scopeId: 'scope-a',
        name: 'Cross-scope node',
        description: 'Should reject node from scope-b',
        rationale: null,
        status: 'DRAFT',
        changes: [{ nodeId: 'gn_other_scope', changeType: 'MODIFY', description: null }],
      }),
      (err: unknown) => err instanceof ScenarioIntegrationError && err.category === 'scenario_node_not_found',
    );

    const created = await service.createScenario({
      scopeId: 'scope-a',
      name: 'User model v1',
      description: 'Original scenario description',
      rationale: null,
      status: 'ACTIVE',
      changes: [{ nodeId: 'gn_db_user', changeType: 'MODIFY', description: 'Rename field' }],
    });

    const analyzed = await service.analyzeScenario({
      scopeId: 'scope-a',
      scenarioId: created.scenarioId,
      maxDepth: 3,
      maxNodes: 200,
      includeStale: true,
      includeCandidateEdges: true,
    });

    assert.equal(analyzed.status, 'COMPLETED');
    assert.equal(analyzed.sourceSnapshot.completeness, 'partial');
    assert.ok(
      Array.isArray(analyzed.uncertainties) &&
        analyzed.uncertainties.some((u: Record<string, unknown>) => u['kind'] === 'INCOMPLETE_SOURCE_COVERAGE'),
    );

    await service.updateScenario({
      scopeId: 'scope-a',
      scenarioId: created.scenarioId,
      name: 'User model v2 (edited)',
      description: 'Updated scenario description',
    });

    const historical = await service.getScenarioAnalysis('scope-a', created.scenarioId, analyzed.analysisId);
    assert.equal(historical.scenarioSnapshot.name, 'User model v1');
    assert.equal(historical.scenarioSnapshot.description, 'Original scenario description');

    await assert.rejects(
      service.deleteScenario('scope-a', created.scenarioId),
      (err: unknown) => err instanceof ScenarioIntegrationError && err.category === 'scenario_has_immutable_analyses',
    );
  });
});
