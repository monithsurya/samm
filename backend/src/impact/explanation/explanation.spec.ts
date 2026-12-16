import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { GitHubAdminGuard } from '../../github/github.admin.guard.ts';
import type { PrismaService } from '../../prisma/prisma.service.ts';
import { ExplanationController } from './explanation.controller.ts';
import { ExplanationIntegrationError } from './explanation.errors.ts';
import { ExplanationPersistence } from './explanation.persistence.ts';
import type { LlmReasoningProvider } from './explanation.provider.ts';
import { IMPACT_EXPLANATION_SCHEMA_VERSION } from './explanation.schema.ts';
import { ExplanationService } from './explanation.service.ts';

function sampleAnalysis(status = 'COMPLETED') {
  return {
    id: 'imp-1',
    scopeId: 'default',
    rootNodeId: 'gn-root',
    rootNodeCanonicalKey: 'github:code:repo1:model-user',
    rootNodeType: 'DATABASE_MODEL',
    rootNodeDisplayName: 'User',
    rootNodeStatus: 'ACTIVE',
    changeType: 'MODIFY',
    rulesetVersion: 'impact-policy-v1',
    status,
    maxDepth: 3,
    maxNodes: 200,
    directAffectedCount: 1,
    indirectAffectedCount: 1,
    totalFindings: 2,
    manualReviewCount: 0,
    ambiguousCount: 0,
    staleCount: 0,
    truncated: false,
    graphSnapshotInfo: { activeNodeCount: 3 },
    sourceCoverage: { complete: true, partial: false, limitations: [] },
    summary: {},
    errorCategory: null,
    createdAt: new Date('2026-12-16T00:00:00Z'),
    completedAt: status === 'RUNNING' ? null : new Date('2026-12-16T00:00:02Z'),
  };
}

function sampleFindings() {
  return [
    {
      id: 'find-1',
      analysisId: 'imp-1',
      scopeId: 'default',
      affectedNodeId: 'gn-ep',
      affectedNodeCanonicalKey: 'github:code:repo1:ep-users',
      affectedNodeType: 'API_ENDPOINT',
      affectedNodeSource: 'GITHUB',
      affectedNodeDisplayName: 'GET /users',
      affectedNodeStatus: 'ACTIVE',
      isDirect: true,
      depth: 1,
      classification: 'DIRECT_DEPENDENCY',
      triageBand: 'HIGH',
      confidence: 0.95,
      requiresManualReview: false,
      hasAmbiguousEdge: false,
      hasStaleNode: false,
      relationshipPath: [
        {
          edgeId: 'ge-1',
          relationshipType: 'REFERENCES',
          edgeCategory: 'TECHNICAL',
          direction: 'INCOMING',
          fromNodeId: 'gn-root',
          toNodeId: 'gn-ep',
          confidence: 0.95,
          resolutionStatus: 'RESOLVED',
          evidenceType: 'code_analysis_relationship',
          explanation: 'GET /users references User.',
        },
      ],
      alternatePathCount: 0,
      explanations: ['GET /users references User.'],
      sourceFreshness: { source: 'GITHUB', syncStatus: 'SYNCED' },
      sortRank: 1,
    },
    {
      id: 'find-2',
      analysisId: 'imp-1',
      scopeId: 'default',
      affectedNodeId: 'gn-doc',
      affectedNodeCanonicalKey: 'mnema:document:p1:d1',
      affectedNodeType: 'DOCUMENT',
      affectedNodeSource: 'MNEMA',
      affectedNodeDisplayName: 'Users API Spec',
      affectedNodeStatus: 'ACTIVE',
      isDirect: false,
      depth: 2,
      classification: 'DOCUMENTATION_IMPACT',
      triageBand: 'MEDIUM',
      confidence: 0.85,
      requiresManualReview: false,
      hasAmbiguousEdge: false,
      hasStaleNode: false,
      relationshipPath: [],
      alternatePathCount: 0,
      explanations: ['Users API Spec documents GET /users.'],
      sourceFreshness: { source: 'MNEMA', syncStatus: 'SYNCED' },
      sortRank: 2,
    },
  ];
}

function validModelOutput() {
  return {
    schemaVersion: IMPACT_EXPLANATION_SCHEMA_VERSION,
    executiveSummary: {
      text: 'Modifying the User model directly affects GET /users and downstream documentation Users API Spec.',
      supportingFindingIds: ['find-1', 'find-2'],
    },
    consequences: [
      {
        type: 'direct',
        title: 'Users API endpoint contract',
        explanation: 'GET /users directly references the User database model.',
        affectedNodeIds: ['gn-ep'],
        supportingFindingIds: ['find-1'],
      },
      {
        type: 'downstream',
        title: 'Users API specification documentation',
        explanation: 'Users API Spec documents GET /users and may become out of date.',
        affectedNodeIds: ['gn-doc'],
        supportingFindingIds: ['find-2'],
      },
    ],
    uncertainties: [],
    recommendedChecks: [
      {
        action: 'Review GET /users serialization schema and update Users API Spec.',
        reason: 'Both findings depend on User fields.',
        supportingFindingIds: ['find-1', 'find-2'],
      },
    ],
  };
}

describe('Phase 6 impact explanation service, persistence, validation, and controller (mocked provider)', () => {
  it('protects ExplanationController with GitHubAdminGuard and validates request body', async () => {
    const guards: unknown = Reflect.getMetadata(GUARDS_METADATA, ExplanationController);
    assert.ok(Array.isArray(guards) && guards.includes(GitHubAdminGuard));

    const controller = new ExplanationController({
      generateExplanation: async (dto: { forceRegenerate: boolean }) => ({
        explanationId: 'exp-1',
        cached: !dto.forceRegenerate,
      }),
      getExplanation: async () => ({ explanationId: 'exp-1' }),
    } as unknown as ExplanationService);

    const res = await controller.generate('imp-1', undefined, { forceRegenerate: false });
    assert.equal(res.explanationId, 'exp-1');

    assert.throws(
      () => controller.generate('imp-1', undefined, { forceRegenerate: 'yes' }),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError && error.category === 'invalid_explanation_request',
    );
  });

  it('generates, persists, reuses cache on repeat, and regenerates on forceRegenerate without altering findings', async () => {
    const storedExplanations: Array<Record<string, unknown>> = [];
    let findingMutations = 0;
    let providerCalls = 0;
    const originalFindings = sampleFindings();

    const prisma = {
      impactAnalysisRun: {
        findUnique: async () => sampleAnalysis('COMPLETED'),
      },
      impactFinding: {
        findMany: async () => originalFindings,
        update: async () => { findingMutations += 1; },
        deleteMany: async () => { findingMutations += 1; },
      },
      impactExplanation: {
        findFirst: async (args: { where: { sourceFingerprint?: string } }) => {
          if (args.where.sourceFingerprint) {
            return storedExplanations.find((e) => e['sourceFingerprint'] === args.where.sourceFingerprint) ?? null;
          }
          return storedExplanations.at(-1) ?? null;
        },
        create: async (args: { data: Record<string, unknown> }) => {
          const record = {
            id: `exp-${storedExplanations.length + 1}`,
            ...args.data,
            createdAt: new Date('2026-12-16T01:00:00Z'),
          };
          storedExplanations.push(record);
          return record;
        },
      },
    } as unknown as PrismaService;

    const provider: LlmReasoningProvider = {
      describe: () => ({
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        reasoningEffort: 'medium',
        configured: true,
      }),
      generateStructuredExplanation: async () => {
        providerCalls += 1;
        return {
          provider: 'groq',
          model: 'openai/gpt-oss-120b',
          reasoningEffort: 'medium',
          parsedJson: validModelOutput(),
          usage: { promptTokens: 200, completionTokens: 120, totalTokens: 320 },
        };
      },
    };

    const service = new ExplanationService(new ExplanationPersistence(prisma), provider);

    const first = await service.generateExplanation({ scopeId: 'default', analysisId: 'imp-1', forceRegenerate: false });
    assert.equal(first.cached, false);
    assert.equal(providerCalls, 1);
    assert.equal(storedExplanations.length, 1);

    const second = await service.generateExplanation({ scopeId: 'default', analysisId: 'imp-1', forceRegenerate: false });
    assert.equal(second.cached, true);
    assert.equal(second.explanationId, 'exp-1');
    assert.equal(providerCalls, 1);

    const forced = await service.generateExplanation({ scopeId: 'default', analysisId: 'imp-1', forceRegenerate: true });
    assert.equal(forced.cached, false);
    assert.equal(forced.explanationId, 'exp-2');
    assert.equal(providerCalls, 2);
    assert.equal(storedExplanations.length, 2);
    assert.equal(findingMutations, 0);
  });

  it('rejects missing analysis, incomplete analysis, and missing explanation on GET without regenerating', async () => {
    const missingPrisma = {
      impactAnalysisRun: { findUnique: async () => null },
    } as unknown as PrismaService;
    const incompletePrisma = {
      impactAnalysisRun: { findUnique: async () => sampleAnalysis('RUNNING') },
    } as unknown as PrismaService;
    const noExplanationPrisma = {
      impactAnalysisRun: { findUnique: async () => ({ id: 'imp-1' }) },
      impactExplanation: { findFirst: async () => null },
    } as unknown as PrismaService;

    const dummyProvider: LlmReasoningProvider = {
      describe: () => ({ provider: 'groq', model: 'openai/gpt-oss-120b', reasoningEffort: 'medium', configured: true }),
      generateStructuredExplanation: async () => {
        throw new Error('provider must not be called');
      },
    };

    await assert.rejects(
      new ExplanationService(new ExplanationPersistence(missingPrisma), dummyProvider)
        .generateExplanation({ scopeId: 'default', analysisId: 'missing', forceRegenerate: false }),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError && error.category === 'impact_analysis_not_found',
    );

    await assert.rejects(
      new ExplanationService(new ExplanationPersistence(incompletePrisma), dummyProvider)
        .generateExplanation({ scopeId: 'default', analysisId: 'imp-1', forceRegenerate: false }),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError && error.category === 'impact_analysis_incomplete',
    );

    await assert.rejects(
      new ExplanationService(new ExplanationPersistence(noExplanationPrisma), dummyProvider)
        .getExplanation('default', 'imp-1'),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError && error.category === 'impact_explanation_not_found',
    );
  });

  it('rejects fabricated finding IDs, fabricated graph node IDs, and schema mismatches', async () => {
    const prisma = {
      impactAnalysisRun: { findUnique: async () => sampleAnalysis('COMPLETED') },
      impactFinding: { findMany: async () => sampleFindings() },
      impactExplanation: { findFirst: async () => null },
    } as unknown as PrismaService;

    const makeService = (payload: unknown) =>
      new ExplanationService(new ExplanationPersistence(prisma), {
        describe: () => ({ provider: 'groq', model: 'openai/gpt-oss-120b', reasoningEffort: 'medium', configured: true }),
        generateStructuredExplanation: async () => ({
          provider: 'groq',
          model: 'openai/gpt-oss-120b',
          reasoningEffort: 'medium',
          parsedJson: payload,
          usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
        }),
      });

    const badFindingPayload = validModelOutput();
    badFindingPayload.consequences[0]!.supportingFindingIds = ['fabricated-finding-id'];
    await assert.rejects(
      makeService(badFindingPayload).generateExplanation({ scopeId: 'default', analysisId: 'imp-1', forceRegenerate: true }),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError && error.category === 'llm_invalid_evidence_reference',
    );

    const badNodePayload = validModelOutput();
    badNodePayload.consequences[0]!.affectedNodeIds = ['fabricated-node-id'];
    await assert.rejects(
      makeService(badNodePayload).generateExplanation({ scopeId: 'default', analysisId: 'imp-1', forceRegenerate: true }),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError && error.category === 'llm_invalid_evidence_reference',
    );

    await assert.rejects(
      makeService({ schemaVersion: 'impact-explanation-v1', extraField: true })
        .generateExplanation({ scopeId: 'default', analysisId: 'imp-1', forceRegenerate: true }),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError && error.category === 'llm_invalid_response',
    );
  });

  it('returns deterministic explanation for empty findings without calling Groq and rejects oversized context', async () => {
    let providerCalled = false;
    const emptyAnalysis = { ...sampleAnalysis('PARTIAL'), totalFindings: 0, directAffectedCount: 0, indirectAffectedCount: 0 };
    const prismaEmpty = {
      impactAnalysisRun: { findUnique: async () => emptyAnalysis },
      impactFinding: { findMany: async () => [] },
      impactExplanation: {
        findFirst: async () => null,
        create: async (args: { data: Record<string, unknown> }) => ({
          id: 'exp-empty',
          ...args.data,
          createdAt: new Date(0),
        }),
      },
    } as unknown as PrismaService;

    const unconfiguredProvider: LlmReasoningProvider = {
      describe: () => ({ provider: 'groq', model: 'openai/gpt-oss-120b', reasoningEffort: 'medium', configured: false }),
      generateStructuredExplanation: async () => {
        providerCalled = true;
        throw new Error('must not be called for empty findings');
      },
    };

    const emptyResult = await new ExplanationService(
      new ExplanationPersistence(prismaEmpty),
      unconfiguredProvider,
    ).generateExplanation({ scopeId: 'default', analysisId: 'imp-1', forceRegenerate: false });

    assert.equal(providerCalled, false);
    assert.equal(emptyResult.provider, 'deterministic');
    const parsedEmpty = emptyResult.explanation as { consequences: unknown[]; executiveSummary: { text: string } };
    assert.equal(parsedEmpty.consequences.length, 0);
    assert.ok(parsedEmpty.executiveSummary.text.includes('not proof'));

    const previousLimit = process.env['GROQ_CONTEXT_MAX_BYTES'];
    process.env['GROQ_CONTEXT_MAX_BYTES'] = '2048';
    try {
      const manyFindings = Array.from({ length: 20 }, (_, i) => ({
        ...sampleFindings()[0]!,
        id: `find-${i}`,
        affectedNodeId: `gn-${i}`,
        affectedNodeDisplayName: `VeryLongDisplayName_${'x'.repeat(200)}_${i}`,
      }));
      const oversizedPrisma = {
        impactAnalysisRun: { findUnique: async () => sampleAnalysis('COMPLETED') },
        impactFinding: { findMany: async () => manyFindings },
      } as unknown as PrismaService;
      await assert.rejects(
        new ExplanationService(new ExplanationPersistence(oversizedPrisma), unconfiguredProvider)
          .generateExplanation({ scopeId: 'default', analysisId: 'imp-1', forceRegenerate: false }),
        (error: unknown) =>
          error instanceof ExplanationIntegrationError && error.category === 'explanation_context_too_large',
      );
    } finally {
      if (previousLimit === undefined) delete process.env['GROQ_CONTEXT_MAX_BYTES'];
      else process.env['GROQ_CONTEXT_MAX_BYTES'] = previousLimit;
    }
  });
});
