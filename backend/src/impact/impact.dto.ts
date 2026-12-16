import { DEFAULT_GRAPH_SCOPE, isValidScopeId } from '../graph/graph.identity.js';
import { ImpactIntegrationError } from './impact.errors.js';
import type {
  ImpactChangeTypeKind,
  ImpactClassificationKind,
  ImpactTriageBandKind,
} from './impact.types.js';

export const DEFAULT_IMPACT_MAX_DEPTH = 3;
export const HARD_IMPACT_MAX_DEPTH = 5;
export const DEFAULT_IMPACT_MAX_NODES = 200;
export const HARD_IMPACT_MAX_NODES = 500;
export const DEFAULT_FINDINGS_LIMIT = 100;
export const HARD_FINDINGS_LIMIT = 500;

const CHANGE_TYPE_MAP = new Map<string, ImpactChangeTypeKind>([
  ['MODIFY', 'MODIFY'],
  ['REMOVE', 'REMOVE'],
]);

const CLASSIFICATION_MAP = new Map<string, ImpactClassificationKind>([
  ['DIRECT_DEPENDENCY', 'DIRECT_DEPENDENCY'],
  ['INDIRECT_DEPENDENCY', 'INDIRECT_DEPENDENCY'],
  ['BREAKING_DEPENDENCY', 'BREAKING_DEPENDENCY'],
  ['CASCADE_CONTAINMENT', 'CASCADE_CONTAINMENT'],
  ['DOCUMENTATION_IMPACT', 'DOCUMENTATION_IMPACT'],
  ['SPECIFICATION_ALIGNMENT', 'SPECIFICATION_ALIGNMENT'],
  ['CANDIDATE_IMPACT', 'CANDIDATE_IMPACT'],
  ['AMBIGUOUS_REVIEW', 'AMBIGUOUS_REVIEW'],
]);

const TRIAGE_MAP = new Map<string, ImpactTriageBandKind>([
  ['HIGH', 'HIGH'],
  ['MEDIUM', 'MEDIUM'],
  ['LOW', 'LOW'],
  ['REVIEW', 'REVIEW'],
]);

export interface AnalyzeImpactDto {
  scopeId: string;
  nodeId: string;
  changeType: ImpactChangeTypeKind;
  maxDepth: number;
  maxNodes: number;
  includeStale: boolean;
  includeCandidateEdges: boolean;
}

export interface ListImpactFindingsQueryDto {
  scopeId: string;
  analysisId: string;
  isDirect?: boolean;
  classification?: ImpactClassificationKind;
  triageBand?: ImpactTriageBandKind;
  requiresManualReview?: boolean;
  cursor?: string;
  limit: number;
}

export function parseImpactScopeId(raw: string | string[] | undefined): string {
  if (raw === undefined) return DEFAULT_GRAPH_SCOPE;
  if (typeof raw !== 'string' || !isValidScopeId(raw)) {
    throw new ImpactIntegrationError('invalid_impact_request');
  }
  return raw;
}

export function parseImpactIdentifier(raw: unknown): string {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new ImpactIntegrationError('invalid_impact_request');
  }
  return raw;
}

export function parseAnalyzeImpactDto(
  body: unknown,
  rawScopeId?: string | string[],
): AnalyzeImpactDto {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ImpactIntegrationError('invalid_impact_request');
  }
  const obj = Object.fromEntries(Object.entries(body));
  const scopeId = obj['scopeId'] !== undefined
    ? parseImpactScopeId(typeof obj['scopeId'] === 'string' ? obj['scopeId'] : '')
    : parseImpactScopeId(rawScopeId);
  const nodeId = parseImpactIdentifier(obj['nodeId']);

  const rawChangeType = obj['changeType'];
  const changeType = typeof rawChangeType === 'string'
    ? CHANGE_TYPE_MAP.get(rawChangeType.toUpperCase())
    : undefined;
  if (!changeType) {
    throw new ImpactIntegrationError('invalid_impact_request');
  }

  const maxDepth = parseBoundedIntegerOption(
    obj['maxDepth'],
    DEFAULT_IMPACT_MAX_DEPTH,
    1,
    HARD_IMPACT_MAX_DEPTH,
  );
  const maxNodes = parseBoundedIntegerOption(
    obj['maxNodes'],
    DEFAULT_IMPACT_MAX_NODES,
    1,
    HARD_IMPACT_MAX_NODES,
  );

  const includeStale = parseBooleanOption(obj['includeStale'], true);
  const includeCandidateEdges = parseBooleanOption(obj['includeCandidateEdges'], true);

  return {
    scopeId,
    nodeId,
    changeType,
    maxDepth,
    maxNodes,
    includeStale,
    includeCandidateEdges,
  };
}

export function parseFindingsQueryDto(params: {
  scopeId: string | string[] | undefined;
  analysisId: string;
  isDirect?: string | string[];
  classification?: string | string[];
  triageBand?: string | string[];
  requiresManualReview?: string | string[];
  cursor?: string | string[];
  limit?: string | string[];
}): ListImpactFindingsQueryDto {
  const scopeId = parseImpactScopeId(params.scopeId);
  const analysisId = parseImpactIdentifier(params.analysisId);
  const isDirect = parseOptionalQueryBoolean(params.isDirect);
  const requiresManualReview = parseOptionalQueryBoolean(params.requiresManualReview);

  let classification: ImpactClassificationKind | undefined;
  if (params.classification !== undefined) {
    if (typeof params.classification !== 'string') {
      throw new ImpactIntegrationError('invalid_impact_request');
    }
    classification = CLASSIFICATION_MAP.get(params.classification.toUpperCase());
    if (!classification) throw new ImpactIntegrationError('invalid_impact_request');
  }

  let triageBand: ImpactTriageBandKind | undefined;
  if (params.triageBand !== undefined) {
    if (typeof params.triageBand !== 'string') {
      throw new ImpactIntegrationError('invalid_impact_request');
    }
    triageBand = TRIAGE_MAP.get(params.triageBand.toUpperCase());
    if (!triageBand) throw new ImpactIntegrationError('invalid_impact_request');
  }

  let cursor: string | undefined;
  if (params.cursor !== undefined) {
    if (
      typeof params.cursor !== 'string' ||
      params.cursor.length === 0 ||
      params.cursor.length > 512 ||
      !/^[A-Za-z0-9_-]+$/.test(params.cursor)
    ) {
      throw new ImpactIntegrationError('invalid_impact_request');
    }
    cursor = params.cursor;
  }

  let limit = DEFAULT_FINDINGS_LIMIT;
  if (params.limit !== undefined) {
    if (typeof params.limit !== 'string' || !/^\d{1,3}$/.test(params.limit)) {
      throw new ImpactIntegrationError('invalid_impact_request');
    }
    limit = Number(params.limit);
    if (limit < 1 || limit > HARD_FINDINGS_LIMIT) {
      throw new ImpactIntegrationError('invalid_impact_request');
    }
  }

  return {
    scopeId,
    analysisId,
    isDirect,
    classification,
    triageBand,
    requiresManualReview,
    cursor,
    limit,
  };
}

function parseBoundedIntegerOption(
  raw: unknown,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (raw === undefined) return defaultValue;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < min || raw > max) {
    throw new ImpactIntegrationError('invalid_impact_request');
  }
  return raw;
}

function parseBooleanOption(raw: unknown, defaultValue: boolean): boolean {
  if (raw === undefined) return defaultValue;
  if (typeof raw !== 'boolean') throw new ImpactIntegrationError('invalid_impact_request');
  return raw;
}

function parseOptionalQueryBoolean(raw: string | string[] | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new ImpactIntegrationError('invalid_impact_request');
}
