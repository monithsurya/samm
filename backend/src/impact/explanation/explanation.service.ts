import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sanitizeGraphJsonValue } from '../../graph/graph.identity.js';
import type { GenerateExplanationDto } from './explanation.dto.js';
import { ExplanationIntegrationError } from './explanation.errors.js';
import { ExplanationPersistence } from './explanation.persistence.js';
import {
  buildExplanationSystemPrompt,
  buildExplanationUserPrompt,
  IMPACT_EXPLANATION_PROMPT_VERSION,
} from './explanation.prompt.js';
import type { LlmReasoningProvider } from './explanation.provider.js';
import {
  IMPACT_EXPLANATION_JSON_SCHEMA,
  IMPACT_EXPLANATION_SCHEMA_VERSION,
  validateExplanationEvidenceReferences,
  validateExplanationPayloadSchema,
} from './explanation.schema.js';
import type {
  EvidenceContext,
  EvidenceFindingContext,
  ExplanationJsonValue,
  ImpactExplanationPayload,
} from './explanation.types.js';

export const LLM_REASONING_PROVIDER_TOKEN = 'LLM_REASONING_PROVIDER';
const DEFAULT_MAX_CONTEXT_BYTES = 120_000;
const MIN_MAX_CONTEXT_BYTES = 2_048;
const MAX_MAX_CONTEXT_BYTES = 512_000;
const DETERMINISTIC_EMPTY_MODEL = 'deterministic-empty-findings';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toJsonValue(value: unknown): ExplanationJsonValue {
  const sanitized = sanitizeGraphJsonValue(value, 0);
  if (
    sanitized === null ||
    typeof sanitized === 'string' ||
    typeof sanitized === 'number' ||
    typeof sanitized === 'boolean'
  ) {
    return sanitized;
  }
  if (Array.isArray(sanitized)) return sanitized.map((item) => toJsonValue(item));
  const out: Record<string, ExplanationJsonValue> = {};
  for (const [k, v] of Object.entries(sanitized)) out[k] = toJsonValue(v);
  return out;
}

function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string').map((s) => s.slice(0, 500));
}

function parseRelationshipPath(value: unknown): EvidenceFindingContext['relationshipPath'] {
  if (!Array.isArray(value)) return [];
  const steps: EvidenceFindingContext['relationshipPath'] = [];
  for (const raw of value.slice(0, 10)) {
    if (!isRecord(raw)) continue;
    steps.push({
      edgeId: typeof raw['edgeId'] === 'string' ? raw['edgeId'] : '',
      relationshipType: typeof raw['relationshipType'] === 'string' ? raw['relationshipType'] : '',
      edgeCategory: typeof raw['edgeCategory'] === 'string' ? raw['edgeCategory'] : '',
      direction: typeof raw['direction'] === 'string' ? raw['direction'] : '',
      fromNodeId: typeof raw['fromNodeId'] === 'string' ? raw['fromNodeId'] : '',
      toNodeId: typeof raw['toNodeId'] === 'string' ? raw['toNodeId'] : '',
      confidence: typeof raw['confidence'] === 'number' ? raw['confidence'] : 0,
      resolutionStatus: typeof raw['resolutionStatus'] === 'string' ? raw['resolutionStatus'] : '',
      evidenceType: typeof raw['evidenceType'] === 'string' ? raw['evidenceType'] : '',
      explanation: typeof raw['explanation'] === 'string' ? raw['explanation'].slice(0, 500) : '',
    });
  }
  return steps;
}

function readMaxContextBytes(): number {
  const raw = process.env['GROQ_CONTEXT_MAX_BYTES']?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed)) {
      return Math.max(MIN_MAX_CONTEXT_BYTES, Math.min(MAX_MAX_CONTEXT_BYTES, parsed));
    }
  }
  return DEFAULT_MAX_CONTEXT_BYTES;
}

function buildEmptyFindingsExplanation(context: EvidenceContext): ImpactExplanationPayload {
  const coverageObj = isRecord(context.sourceCoverage) ? context.sourceCoverage : {};
  const isComplete = coverageObj['complete'] === true;
  const limitations = toStringList(coverageObj['limitations']);

  const uncertainties = isComplete
    ? [
        {
          description:
            'Absence of graph-tracked downstream findings does not prove zero real-world consequence outside the synchronized repositories or documents.',
          relatedFindingIds: [],
        },
      ]
    : [
        {
          description:
            limitations.length > 0
              ? `Source coverage is incomplete (${limitations.join(' ')}); missing relationships do not prove that no dependency exists.`
              : 'Source coverage is incomplete; missing relationships do not prove that no dependency exists.',
          relatedFindingIds: [],
        },
      ];

  return {
    schemaVersion: IMPACT_EXPLANATION_SCHEMA_VERSION,
    executiveSummary: {
      text: `Deterministic impact analysis (${context.changeType}) for ${context.rootNode.nodeType} "${context.rootNode.displayName}" found 0 supported downstream findings under ruleset ${context.rulesetVersion}. This indicates no graph-evidenced dependents were discovered, not proof that no real-world consequence exists.`,
      supportingFindingIds: [],
    },
    consequences: [],
    uncertainties,
    recommendedChecks: [
      {
        action: isComplete
          ? 'Verify dynamic runtime or external integrations not captured in static graph edges.'
          : 'Complete GitHub and Mnema graph synchronization and re-run impact analysis before acting.',
        reason: isComplete
          ? 'Static dependency analysis only captures evidence-backed graph relationships.'
          : 'Incomplete source coverage may hide organizational or technical dependencies.',
        supportingFindingIds: [],
      },
    ],
  };
}

@Injectable()
export class ExplanationService {
  private readonly logger = new Logger(ExplanationService.name);
  private readonly persistence: ExplanationPersistence;
  private readonly provider: LlmReasoningProvider;

  constructor(
    persistence: ExplanationPersistence,
    @Inject(LLM_REASONING_PROVIDER_TOKEN) provider: LlmReasoningProvider,
  ) {
    this.persistence = persistence;
    this.provider = provider;
  }

  async generateExplanation(dto: GenerateExplanationDto) {
    const { run, findings } = await this.persistence.getAnalysisWithFindings(
      dto.scopeId,
      dto.analysisId,
    );

    const context: EvidenceContext = {
      analysisId: run.id,
      scopeId: run.scopeId,
      createdAt: run.createdAt.toISOString(),
      completedAt: run.completedAt ? run.completedAt.toISOString() : null,
      status: run.status,
      changeType: run.changeType,
      rulesetVersion: run.rulesetVersion,
      rootNode: {
        nodeId: run.rootNodeId,
        canonicalKey: run.rootNodeCanonicalKey,
        nodeType: run.rootNodeType,
        displayName: run.rootNodeDisplayName,
        status: run.rootNodeStatus,
      },
      counts: {
        directAffected: run.directAffectedCount,
        indirectAffected: run.indirectAffectedCount,
        totalFindings: run.totalFindings,
        requiresManualReview: run.manualReviewCount,
        ambiguous: run.ambiguousCount,
        stale: run.staleCount,
      },
      truncated: run.truncated,
      sourceCoverage: toJsonValue(run.sourceCoverage),
      findings: findings.map((finding) => ({
        findingId: finding.id,
        affectedNodeId: finding.affectedNodeId,
        affectedNodeCanonicalKey: finding.affectedNodeCanonicalKey,
        affectedNodeType: finding.affectedNodeType,
        affectedNodeSource: finding.affectedNodeSource,
        affectedNodeDisplayName: finding.affectedNodeDisplayName,
        affectedNodeStatus: finding.affectedNodeStatus,
        isDirect: finding.isDirect,
        depth: finding.depth,
        classification: finding.classification,
        triageBand: finding.triageBand,
        confidence: finding.confidence,
        requiresManualReview: finding.requiresManualReview,
        hasAmbiguousEdge: finding.hasAmbiguousEdge,
        hasStaleNode: finding.hasStaleNode,
        relationshipPath: parseRelationshipPath(finding.relationshipPath),
        alternatePathCount: finding.alternatePathCount,
        explanations: toStringList(finding.explanations),
        sourceFreshness: toJsonValue(finding.sourceFreshness),
      })),
    };

    const serializedContext = buildExplanationUserPrompt(context);
    const contextBytes = Buffer.byteLength(serializedContext, 'utf8');
    const maxContextBytes = readMaxContextBytes();
    if (contextBytes > maxContextBytes) {
      throw new ExplanationIntegrationError('explanation_context_too_large');
    }

    const sourceFingerprint = createHash('sha256').update(serializedContext, 'utf8').digest('hex');

    if (context.findings.length === 0) {
      if (!dto.forceRegenerate) {
        const cached = await this.persistence.findCachedExplanation({
          analysisId: run.id,
          scopeId: dto.scopeId,
          sourceFingerprint,
          model: DETERMINISTIC_EMPTY_MODEL,
          promptVersion: IMPACT_EXPLANATION_PROMPT_VERSION,
          schemaVersion: IMPACT_EXPLANATION_SCHEMA_VERSION,
        });
        if (cached) {
          return this.formatResponse(cached, true);
        }
      }

      const emptyPayload = buildEmptyFindingsExplanation(context);
      validateExplanationPayloadSchema(emptyPayload);
      validateExplanationEvidenceReferences(emptyPayload, context);

      const saved = await this.persistence.saveExplanation({
        analysisId: run.id,
        scopeId: dto.scopeId,
        provider: 'deterministic',
        model: DETERMINISTIC_EMPTY_MODEL,
        promptVersion: IMPACT_EXPLANATION_PROMPT_VERSION,
        schemaVersion: IMPACT_EXPLANATION_SCHEMA_VERSION,
        sourceFingerprint,
        reasoningEffort: null,
        explanation: emptyPayload,
        metadata: {
          findingCount: 0,
          contextBytes,
          deterministicFallback: true,
        },
      });
      return this.formatResponse(saved, false);
    }

    const descriptor = this.provider.describe();
    if (!dto.forceRegenerate) {
      const cached = await this.persistence.findCachedExplanation({
        analysisId: run.id,
        scopeId: dto.scopeId,
        sourceFingerprint,
        model: descriptor.model,
        promptVersion: IMPACT_EXPLANATION_PROMPT_VERSION,
        schemaVersion: IMPACT_EXPLANATION_SCHEMA_VERSION,
      });
      if (cached) {
        return this.formatResponse(cached, true);
      }
    }

    if (!descriptor.configured) {
      throw new ExplanationIntegrationError('llm_provider_not_configured');
    }

    const llmResult = await this.provider.generateStructuredExplanation({
      messages: [
        { role: 'system', content: buildExplanationSystemPrompt() },
        { role: 'user', content: serializedContext },
      ],
      jsonSchema: {
        name: 'impact_explanation_v1',
        strict: true,
        schema: IMPACT_EXPLANATION_JSON_SCHEMA,
      },
      reasoningEffort: descriptor.reasoningEffort,
    });

    const validated = validateExplanationPayloadSchema(llmResult.parsedJson);
    validateExplanationEvidenceReferences(validated, context);

    const saved = await this.persistence.saveExplanation({
      analysisId: run.id,
      scopeId: dto.scopeId,
      provider: llmResult.provider,
      model: llmResult.model,
      promptVersion: IMPACT_EXPLANATION_PROMPT_VERSION,
      schemaVersion: IMPACT_EXPLANATION_SCHEMA_VERSION,
      sourceFingerprint,
      reasoningEffort: llmResult.reasoningEffort,
      explanation: validated,
      metadata: {
        findingCount: context.findings.length,
        contextBytes,
        promptTokens: llmResult.usage.promptTokens,
        completionTokens: llmResult.usage.completionTokens,
        totalTokens: llmResult.usage.totalTokens,
      },
    });

    this.logger.log(
      `Persisted impact explanation id=${saved.id} analysisId=${run.id} provider=${llmResult.provider} model=${llmResult.model}`,
    );

    return this.formatResponse(saved, false);
  }

  async getExplanation(scopeId: string, analysisId: string) {
    const explanation = await this.persistence.getLatestExplanation(scopeId, analysisId);
    return this.formatResponse(explanation, true);
  }

  private formatResponse(
    record: {
      id: string;
      analysisId: string;
      scopeId: string;
      provider: string;
      model: string;
      promptVersion: string;
      schemaVersion: string;
      sourceFingerprint: string;
      reasoningEffort: string | null;
      explanation: unknown;
      metadata: unknown;
      createdAt: Date;
    },
    cached: boolean,
  ) {
    return {
      explanationId: record.id,
      analysisId: record.analysisId,
      scopeId: record.scopeId,
      provider: record.provider,
      model: record.model,
      promptVersion: record.promptVersion,
      schemaVersion: record.schemaVersion,
      sourceFingerprint: record.sourceFingerprint,
      reasoningEffort: record.reasoningEffort,
      cached,
      explanation: record.explanation,
      metadata: record.metadata,
      createdAt: record.createdAt,
    };
  }
}
