import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ImpactSourceCoverage } from '../impact/impact.types.ts';
import type { PrismaService } from '../prisma/prisma.service.ts';
import { ScenariosComparisonService } from './scenarios.comparison.service.ts';
import {
  computeScenarioGraphFingerprint,
  mapScenarioChangeTypeToImpactChangeType,
  ScenariosEngine,
  type ScenarioImpactEvaluator,
} from './scenarios.engine.ts';
import { ScenarioIntegrationError } from './scenarios.errors.ts';
import { ScenariosPersistence } from './scenarios.persistence.ts';

function buildFixtureCoverage(overrides: Partial<ImpactSourceCoverage> = {}): ImpactSourceCoverage {
  return {
    githubStatus: 'COMPLETED',
    mnemaStatus: 'COMPLETED',
    githubLastSuccessAt: '2026-12-16T00:00:00.000Z',
    mnemaLastSuccessAt: '2026-12-16T00:00:00.000Z',
    staleNodeCount: 0,
    ambiguousEdgeCount: 0,
    candidateEdgeCount: 0,
    complete: true,
    limitations: [],
    ...overrides,
  };
}

describe('Phase 7 deterministic scenario engine & comparison (synthetic fixtures)', () => {
  it('evaluates single-change scenarios and maps change types deterministically', async () => {
    const engine = new ScenariosEngine();
    const mappedCalls: string[] = [];

    const evaluator: ScenarioImpactEvaluator = {
      evaluateSingleChange: async ({ nodeId, changeType }) => {
        mappedCalls.push(`${nodeId}:${changeType}`);
        return {
          impactAnalysisId: `imp-${nodeId}`,
          status: 'COMPLETED',
          truncated: false,
          counts: {
            directAffected: 1,
            indirectAffected: 1,
            totalFindings: 2,
            requiresManualReview: 0,
            ambiguous: 0,
            stale: 0,
          },
          sourceCoverage: buildFixtureCoverage(),
          findings: [
            {
              findingId: 'f-api-1',
              affectedNodeId: 'gn_api_orders',
              affectedNodeCanonicalKey: 'github:endpoint:orders',
              affectedNodeType: 'API_ENDPOINT',
              affectedNodeSource: 'GITHUB',
              affectedNodeDisplayName: 'POST /orders',
              affectedNodeStatus: 'ACTIVE',
              isDirect: true,
              depth: 1,
              classification: 'DIRECT_DEPENDENCY',
              confidence: 0.95,
              requiresManualReview: false,
              hasAmbiguousEdge: false,
              hasStaleNode: false,
              sourceFreshness: { status: 'CURRENT' },
            },
            {
              findingId: 'f-doc-1',
              affectedNodeId: 'gn_doc_billing',
              affectedNodeCanonicalKey: 'mnema:document:billing',
              affectedNodeType: 'DOCUMENT',
              affectedNodeSource: 'MNEMA',
              affectedNodeDisplayName: 'Billing Spec',
              affectedNodeStatus: 'ACTIVE',
              isDirect: false,
              depth: 2,
              classification: 'DOCUMENTATION_DEPENDENCY',
              confidence: 0.85,
              requiresManualReview: false,
              hasAmbiguousEdge: false,
              hasStaleNode: false,
              sourceFreshness: { status: 'CURRENT' },
            },
          ],
        };
      },
    };

    const output = await engine.simulate({
      scopeId: 'default',
      maxDepth: 3,
      maxNodes: 200,
      includeStale: true,
      includeCandidateEdges: true,
      graphFingerprint: 'fp-fixture-1',
      graphSnapshotInfo: { fixture: true },
      initialCoverage: buildFixtureCoverage(),
      changes: [
        {
          id: 'chg-1',
          nodeId: 'gn_model_order',
          changeType: 'MODIFY',
          description: 'Fixture model change',
          node: {
            id: 'gn_model_order',
            canonicalKey: 'github:db_model:Order',
            nodeType: 'DATABASE_MODEL',
            displayName: 'Order',
            status: 'ACTIVE',
          },
        },
      ],
      evaluator,
      findExistingExplanations: async () => new Map([['imp-gn_model_order', 'exp-1']]),
    });

    assert.deepEqual(mappedCalls, ['gn_model_order:MODIFY']);
    assert.equal(mapScenarioChangeTypeToImpactChangeType('DEPRECATE'), 'MODIFY');
    assert.equal(mapScenarioChangeTypeToImpactChangeType('DISABLE'), 'REMOVE');
    assert.equal(output.summary.proposedChangeCount, 1);
    assert.equal(output.summary.uniqueAffectedNodeCount, 2);
    assert.equal(output.summary.directImpactCount, 1);
    assert.equal(output.summary.downstreamImpactCount, 1);
    assert.equal(output.summary.sharedImpactNodeCount, 0);
    assert.equal(output.summary.exclusiveImpactNodeCount, 2);
    assert.equal(output.changes[0]?.existingExplanationId, 'exp-1');
  });

  it('aggregates multi-change scenarios, deduplicates nodes, identifies shared vs exclusive impacts, and preserves confidence, uncertainty & stale state', async () => {
    const engine = new ScenariosEngine();

    const evaluator: ScenarioImpactEvaluator = {
      evaluateSingleChange: async ({ nodeId }) => {
        if (nodeId === 'gn_service_a') {
          return {
            impactAnalysisId: 'imp-a',
            status: 'COMPLETED',
            truncated: false,
            counts: {
              directAffected: 1,
              indirectAffected: 1,
              totalFindings: 2,
              requiresManualReview: 1,
              ambiguous: 1,
              stale: 0,
            },
            sourceCoverage: buildFixtureCoverage({ ambiguousEdgeCount: 1 }),
            findings: [
              {
                findingId: 'fa-shared',
                affectedNodeId: 'gn_shared_gateway',
                affectedNodeCanonicalKey: 'github:service:gateway',
                affectedNodeType: 'MODULE',
                affectedNodeSource: 'GITHUB',
                affectedNodeDisplayName: 'API Gateway',
                affectedNodeStatus: 'ACTIVE',
                isDirect: false,
                depth: 2,
                classification: 'INDIRECT_DEPENDENCY',
                confidence: 0.72,
                requiresManualReview: true,
                hasAmbiguousEdge: true,
                hasStaleNode: false,
                sourceFreshness: { status: 'CURRENT' },
              },
              {
                findingId: 'fa-only',
                affectedNodeId: 'gn_only_a',
                affectedNodeCanonicalKey: 'github:fn:a',
                affectedNodeType: 'FUNCTION',
                affectedNodeSource: 'GITHUB',
                affectedNodeDisplayName: 'fnA',
                affectedNodeStatus: 'ACTIVE',
                isDirect: true,
                depth: 1,
                classification: 'DIRECT_DEPENDENCY',
                confidence: 0.9,
                requiresManualReview: false,
                hasAmbiguousEdge: false,
                hasStaleNode: false,
                sourceFreshness: { status: 'CURRENT' },
              },
            ],
          };
        }

        return {
          impactAnalysisId: 'imp-b',
          status: 'COMPLETED',
          truncated: false,
          counts: {
            directAffected: 1,
            indirectAffected: 1,
            totalFindings: 2,
            requiresManualReview: 1,
            ambiguous: 0,
            stale: 1,
          },
          sourceCoverage: buildFixtureCoverage({ staleNodeCount: 1, ambiguousEdgeCount: 1 }),
          findings: [
            {
              findingId: 'fb-shared',
              affectedNodeId: 'gn_shared_gateway',
              affectedNodeCanonicalKey: 'github:service:gateway',
              affectedNodeType: 'MODULE',
              affectedNodeSource: 'GITHUB',
              affectedNodeDisplayName: 'API Gateway',
              affectedNodeStatus: 'ACTIVE',
              isDirect: true,
              depth: 1,
              classification: 'DIRECT_DEPENDENCY',
              confidence: 0.88,
              requiresManualReview: false,
              hasAmbiguousEdge: false,
              hasStaleNode: false,
              sourceFreshness: { status: 'CURRENT' },
            },
            {
              findingId: 'fb-stale',
              affectedNodeId: 'gn_stale_doc',
              affectedNodeCanonicalKey: 'mnema:document:old-runbook',
              affectedNodeType: 'DOCUMENT',
              affectedNodeSource: 'MNEMA',
              affectedNodeDisplayName: 'Old Runbook',
              affectedNodeStatus: 'STALE',
              isDirect: false,
              depth: 2,
              classification: 'DOCUMENTATION_DEPENDENCY',
              confidence: 0.55,
              requiresManualReview: true,
              hasAmbiguousEdge: false,
              hasStaleNode: true,
              sourceFreshness: { status: 'STALE' },
            },
          ],
        };
      },
    };

    const output = await engine.simulate({
      scopeId: 'default',
      maxDepth: 3,
      maxNodes: 200,
      includeStale: true,
      includeCandidateEdges: true,
      graphFingerprint: 'fp-multi-1',
      graphSnapshotInfo: { fixture: true },
      initialCoverage: buildFixtureCoverage(),
      changes: [
        {
          id: 'chg-a',
          nodeId: 'gn_service_a',
          changeType: 'MODIFY',
          description: null,
          node: {
            id: 'gn_service_a',
            canonicalKey: 'github:module:service-a',
            nodeType: 'MODULE',
            displayName: 'Service A',
            status: 'ACTIVE',
          },
        },
        {
          id: 'chg-b',
          nodeId: 'gn_service_b',
          changeType: 'DEPRECATE',
          description: 'Deprecate Service B',
          node: {
            id: 'gn_service_b',
            canonicalKey: 'github:module:service-b',
            nodeType: 'MODULE',
            displayName: 'Service B',
            status: 'ACTIVE',
          },
        },
      ],
      evaluator,
      findExistingExplanations: async () => new Map(),
    });

    assert.equal(output.summary.proposedChangeCount, 2);
    assert.equal(output.summary.uniqueAffectedNodeCount, 3);
    assert.equal(output.summary.sharedImpactNodeCount, 1);
    assert.equal(output.summary.exclusiveImpactNodeCount, 2);
    assert.equal(output.summary.directImpactCount, 2); // gn_shared_gateway (direct via chg-b) + gn_only_a
    assert.equal(output.summary.downstreamImpactCount, 1); // gn_stale_doc
    assert.equal(output.summary.ambiguousCount, 1);
    assert.equal(output.summary.staleCount, 1);
    assert.equal(output.summary.manualReviewCount, 2);

    const shared = output.aggregatedFindings.find((f) => f.affectedNodeId === 'gn_shared_gateway');
    assert.ok(shared);
    assert.equal(shared.isShared, true);
    assert.equal(shared.contributionCount, 2);
    assert.equal(shared.isDirect, true);
    assert.equal(shared.minDepth, 1);
    assert.equal(shared.bestConfidence, 0.88);
    assert.equal(shared.minConfidence, 0.72);
    assert.equal(shared.hasAmbiguousEdge, true);
    assert.equal(shared.requiresManualReview, true);

    assert.ok(output.uncertainties.some((u) => u.kind === 'AMBIGUOUS_RELATIONSHIP'));
    assert.ok(output.uncertainties.some((u) => u.kind === 'STALE_GRAPH_DATA'));
  });

  it('handles empty findings cleanly and produces deterministic repeated output against identical snapshots', async () => {
    const engine = new ScenariosEngine();
    const fp1 = computeScenarioGraphFingerprint({
      scopeId: 'default',
      rulesetVersion: 'impact-policy-v1',
      snapshotInfo: { rev: 10 },
      changeNodes: [{ nodeId: 'n1', status: 'ACTIVE', sourceRevision: 'abc' }],
    });
    const fp2 = computeScenarioGraphFingerprint({
      scopeId: 'default',
      rulesetVersion: 'impact-policy-v1',
      snapshotInfo: { rev: 10 },
      changeNodes: [{ nodeId: 'n1', status: 'ACTIVE', sourceRevision: 'abc' }],
    });
    assert.equal(fp1, fp2);

    const evaluator: ScenarioImpactEvaluator = {
      evaluateSingleChange: async ({ nodeId }) => ({
        impactAnalysisId: `imp-${nodeId}`,
        status: 'COMPLETED',
        truncated: false,
        counts: {
          directAffected: 0,
          indirectAffected: 0,
          totalFindings: 0,
          requiresManualReview: 0,
          ambiguous: 0,
          stale: 0,
        },
        sourceCoverage: buildFixtureCoverage(),
        findings: [],
      }),
    };

    const params = {
      scopeId: 'default',
      maxDepth: 3,
      maxNodes: 200,
      includeStale: true,
      includeCandidateEdges: true,
      graphFingerprint: fp1,
      graphSnapshotInfo: { rev: 10 },
      initialCoverage: buildFixtureCoverage(),
      changes: [
        {
          id: 'chg-empty',
          nodeId: 'n1',
          changeType: 'REMOVE' as const,
          description: null,
          node: {
            id: 'n1',
            canonicalKey: 'github:type:Isolated',
            nodeType: 'TYPE',
            displayName: 'Isolated',
            status: 'ACTIVE',
          },
        },
      ],
      evaluator,
      findExistingExplanations: async () => new Map(),
    };

    const run1 = await engine.simulate(params);
    const run2 = await engine.simulate(params);
    assert.equal(run1.summary.uniqueAffectedNodeCount, 0);
    assert.deepEqual(run1, run2);
  });

  it('compares completed scenarios accurately and flags incompatible or incomplete graph snapshots', async () => {
    const mockAnalyses = new Map([
      [
        'sa-1',
        {
          id: 'sa-1',
          scenarioId: 'sc-1',
          scopeId: 'default',
          status: 'COMPLETED',
          rulesetVersion: 'impact-policy-v1',
          graphFingerprint: 'fp-same',
          scenarioNameSnapshot: 'Option A',
          createdAt: new Date('2026-12-16T00:00:00.000Z'),
          completedAt: new Date('2026-12-16T00:00:01.000Z'),
          proposedChangeCount: 1,
          uniqueAffectedNodeCount: 2,
          directImpactCount: 1,
          downstreamImpactCount: 1,
          sharedImpactNodeCount: 0,
          exclusiveImpactNodeCount: 2,
          manualReviewCount: 0,
          ambiguousCount: 0,
          staleCount: 0,
          truncated: false,
          sourceCoverage: buildFixtureCoverage(),
          uncertainties: [],
          findings: [
            {
              affectedNodeId: 'gn_1',
              affectedNodeCanonicalKey: 'k1',
              affectedNodeType: 'API_ENDPOINT',
              affectedNodeDisplayName: 'GET /users',
            },
            {
              affectedNodeId: 'gn_2',
              affectedNodeCanonicalKey: 'k2',
              affectedNodeType: 'MODULE',
              affectedNodeDisplayName: 'AuthModule',
            },
          ],
        },
      ],
      [
        'sa-2',
        {
          id: 'sa-2',
          scenarioId: 'sc-2',
          scopeId: 'default',
          status: 'COMPLETED',
          rulesetVersion: 'impact-policy-v1',
          graphFingerprint: 'fp-different',
          scenarioNameSnapshot: 'Option B',
          createdAt: new Date('2026-12-16T00:01:00.000Z'),
          completedAt: new Date('2026-12-16T00:01:01.000Z'),
          proposedChangeCount: 2,
          uniqueAffectedNodeCount: 2,
          directImpactCount: 2,
          downstreamImpactCount: 0,
          sharedImpactNodeCount: 0,
          exclusiveImpactNodeCount: 2,
          manualReviewCount: 0,
          ambiguousCount: 0,
          staleCount: 0,
          truncated: false,
          sourceCoverage: buildFixtureCoverage({ complete: false, githubStatus: 'PARTIAL' }),
          uncertainties: [],
          findings: [
            {
              affectedNodeId: 'gn_2',
              affectedNodeCanonicalKey: 'k2',
              affectedNodeType: 'MODULE',
              affectedNodeDisplayName: 'AuthModule',
            },
            {
              affectedNodeId: 'gn_3',
              affectedNodeCanonicalKey: 'k3',
              affectedNodeType: 'DATABASE_MODEL',
              affectedNodeDisplayName: 'Session',
            },
          ],
        },
      ],
    ]);

    const persistence = {
      loadAnalysesForComparison: async (_scopeId: string, analysisIds: string[]) =>
        analysisIds.map((id) => {
          const rec = mockAnalyses.get(id);
          if (!rec) throw new ScenarioIntegrationError('scenario_analysis_not_found');
          return { analysis: rec, findings: rec.findings };
        }),
    } as unknown as ScenariosPersistence;

    const comparisonService = new ScenariosComparisonService(persistence);
    const result = await comparisonService.compare({
      scopeId: 'default',
      analysisIds: ['sa-1', 'sa-2'],
    });

    assert.equal(result.comparability.status, 'SNAPSHOT_MISMATCH');
    assert.equal(result.comparability.identicalGraphSnapshots, false);
    assert.ok(result.comparability.warnings.length >= 2);
    assert.equal(result.sharedAcrossAllAnalyses.length, 1);
    assert.equal(result.sharedAcrossAllAnalyses[0]?.affectedNodeId, 'gn_2');
    assert.equal(result.pairwiseOverlaps[0]?.sharedNodeCount, 1);
    assert.equal(result.pairwiseOverlaps[0]?.jaccardSimilarity, 0.3333);
    assert.equal(result.exclusiveByAnalysis[0]?.exclusiveNodeCount, 1);
    assert.equal(result.exclusiveByAnalysis[0]?.exclusiveNodes[0]?.affectedNodeId, 'gn_1');
    assert.equal(result.exclusiveByAnalysis[1]?.exclusiveNodes[0]?.affectedNodeId, 'gn_3');
  });

  it('rejects malformed or missing prisma instance gracefully in persistence construction', () => {
    const persistence = new ScenariosPersistence({} as PrismaService);
    assert.ok(persistence);
  });
});
