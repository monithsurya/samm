import { Ajv } from 'ajv';
import { ExplanationIntegrationError } from './explanation.errors.js';
import type {
  ConsequenceType,
  EvidenceContext,
  ImpactExplanationPayload,
} from './explanation.types.js';

export const IMPACT_EXPLANATION_SCHEMA_VERSION = 'impact-explanation-v1';

export const IMPACT_EXPLANATION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'executiveSummary',
    'consequences',
    'uncertainties',
    'recommendedChecks',
  ],
  properties: {
    schemaVersion: {
      type: 'string',
      enum: [IMPACT_EXPLANATION_SCHEMA_VERSION],
    },
    executiveSummary: {
      type: 'object',
      additionalProperties: false,
      required: ['text', 'supportingFindingIds'],
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 4_000 },
        supportingFindingIds: {
          type: 'array',
          maxItems: 500,
          items: { type: 'string', minLength: 1, maxLength: 128 },
        },
      },
    },
    consequences: {
      type: 'array',
      maxItems: 100,
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'type',
          'title',
          'explanation',
          'affectedNodeIds',
          'supportingFindingIds',
        ],
        properties: {
          type: {
            type: 'string',
            enum: ['direct', 'downstream', 'operational', 'coordination'],
          },
          title: { type: 'string', minLength: 1, maxLength: 240 },
          explanation: { type: 'string', minLength: 1, maxLength: 2_500 },
          affectedNodeIds: {
            type: 'array',
            minItems: 1,
            maxItems: 500,
            items: { type: 'string', minLength: 1, maxLength: 128 },
          },
          supportingFindingIds: {
            type: 'array',
            minItems: 1,
            maxItems: 500,
            items: { type: 'string', minLength: 1, maxLength: 128 },
          },
        },
      },
    },
    uncertainties: {
      type: 'array',
      maxItems: 100,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['description', 'relatedFindingIds'],
        properties: {
          description: { type: 'string', minLength: 1, maxLength: 2_000 },
          relatedFindingIds: {
            type: 'array',
            maxItems: 500,
            items: { type: 'string', minLength: 1, maxLength: 128 },
          },
        },
      },
    },
    recommendedChecks: {
      type: 'array',
      maxItems: 100,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['action', 'reason', 'supportingFindingIds'],
        properties: {
          action: { type: 'string', minLength: 1, maxLength: 500 },
          reason: { type: 'string', minLength: 1, maxLength: 1_500 },
          supportingFindingIds: {
            type: 'array',
            maxItems: 500,
            items: { type: 'string', minLength: 1, maxLength: 128 },
          },
        },
      },
    },
  },
} as const;

const ajv = new Ajv({ allErrors: false, strict: false });
const compiledValidator = ajv.compile(IMPACT_EXPLANATION_JSON_SCHEMA);

const CONSEQUENCE_TYPE_MAP = new Map<string, ConsequenceType>([
  ['direct', 'direct'],
  ['downstream', 'downstream'],
  ['operational', 'operational'],
  ['coordination', 'coordination'],
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    out.push(item);
  }
  return out;
}

export function validateExplanationPayloadSchema(raw: unknown): ImpactExplanationPayload {
  if (!compiledValidator(raw) || !isRecord(raw)) {
    throw new ExplanationIntegrationError('llm_invalid_response');
  }
  if (raw['schemaVersion'] !== IMPACT_EXPLANATION_SCHEMA_VERSION) {
    throw new ExplanationIntegrationError('llm_invalid_response');
  }
  const execRaw = raw['executiveSummary'];
  if (!isRecord(execRaw) || typeof execRaw['text'] !== 'string') {
    throw new ExplanationIntegrationError('llm_invalid_response');
  }
  const execFindingIds = toStringArray(execRaw['supportingFindingIds']);
  if (!execFindingIds) throw new ExplanationIntegrationError('llm_invalid_response');

  const rawConsequences = raw['consequences'];
  const rawUncertainties = raw['uncertainties'];
  const rawChecks = raw['recommendedChecks'];
  if (!Array.isArray(rawConsequences) || !Array.isArray(rawUncertainties) || !Array.isArray(rawChecks)) {
    throw new ExplanationIntegrationError('llm_invalid_response');
  }

  const consequences = rawConsequences.map((item) => {
    if (!isRecord(item)) throw new ExplanationIntegrationError('llm_invalid_response');
    const type = typeof item['type'] === 'string' ? CONSEQUENCE_TYPE_MAP.get(item['type']) : undefined;
    const title = item['title'];
    const explanation = item['explanation'];
    const affectedNodeIds = toStringArray(item['affectedNodeIds']);
    const supportingFindingIds = toStringArray(item['supportingFindingIds']);
    if (
      !type ||
      typeof title !== 'string' ||
      typeof explanation !== 'string' ||
      !affectedNodeIds ||
      !supportingFindingIds
    ) {
      throw new ExplanationIntegrationError('llm_invalid_response');
    }
    return { type, title, explanation, affectedNodeIds, supportingFindingIds };
  });

  const uncertainties = rawUncertainties.map((item) => {
    if (!isRecord(item) || typeof item['description'] !== 'string') {
      throw new ExplanationIntegrationError('llm_invalid_response');
    }
    const relatedFindingIds = toStringArray(item['relatedFindingIds']);
    if (!relatedFindingIds) throw new ExplanationIntegrationError('llm_invalid_response');
    return { description: item['description'], relatedFindingIds };
  });

  const recommendedChecks = rawChecks.map((item) => {
    if (
      !isRecord(item) ||
      typeof item['action'] !== 'string' ||
      typeof item['reason'] !== 'string'
    ) {
      throw new ExplanationIntegrationError('llm_invalid_response');
    }
    const supportingFindingIds = toStringArray(item['supportingFindingIds']);
    if (!supportingFindingIds) throw new ExplanationIntegrationError('llm_invalid_response');
    return { action: item['action'], reason: item['reason'], supportingFindingIds };
  });

  return {
    schemaVersion: IMPACT_EXPLANATION_SCHEMA_VERSION,
    executiveSummary: {
      text: execRaw['text'],
      supportingFindingIds: execFindingIds,
    },
    consequences,
    uncertainties,
    recommendedChecks,
  };
}

export function validateExplanationEvidenceReferences(
  payload: ImpactExplanationPayload,
  context: EvidenceContext,
): void {
  const validFindingIds = new Set(context.findings.map((finding) => finding.findingId));
  const validNodeIds = new Set(context.findings.map((finding) => finding.affectedNodeId));
  const findingToNodeId = new Map(
    context.findings.map((finding) => [finding.findingId, finding.affectedNodeId]),
  );

  const assertFindingsExist = (ids: readonly string[]) => {
    for (const id of ids) {
      if (!validFindingIds.has(id)) {
        throw new ExplanationIntegrationError('llm_invalid_evidence_reference');
      }
    }
  };

  assertFindingsExist(payload.executiveSummary.supportingFindingIds);
  if (context.findings.length > 0 && payload.executiveSummary.supportingFindingIds.length === 0) {
    throw new ExplanationIntegrationError('llm_invalid_evidence_reference');
  }

  for (const consequence of payload.consequences) {
    if (consequence.supportingFindingIds.length === 0 || consequence.affectedNodeIds.length === 0) {
      throw new ExplanationIntegrationError('llm_invalid_evidence_reference');
    }
    assertFindingsExist(consequence.supportingFindingIds);
    for (const nodeId of consequence.affectedNodeIds) {
      if (!validNodeIds.has(nodeId)) {
        throw new ExplanationIntegrationError('llm_invalid_evidence_reference');
      }
    }
    const supportedNodes = new Set(
      consequence.supportingFindingIds
        .map((findingId) => findingToNodeId.get(findingId))
        .filter((nodeId): nodeId is string => nodeId !== undefined),
    );
    for (const nodeId of consequence.affectedNodeIds) {
      if (!supportedNodes.has(nodeId)) {
        throw new ExplanationIntegrationError('llm_invalid_evidence_reference');
      }
    }
  }

  for (const uncertainty of payload.uncertainties) {
    assertFindingsExist(uncertainty.relatedFindingIds);
  }

  for (const check of payload.recommendedChecks) {
    assertFindingsExist(check.supportingFindingIds);
    if (context.findings.length > 0 && check.supportingFindingIds.length === 0) {
      throw new ExplanationIntegrationError('llm_invalid_evidence_reference');
    }
  }
}
