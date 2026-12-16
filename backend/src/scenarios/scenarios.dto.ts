import { DEFAULT_GRAPH_SCOPE, isValidScopeId } from '../graph/graph.identity.js';
import {
  DEFAULT_IMPACT_MAX_DEPTH,
  DEFAULT_IMPACT_MAX_NODES,
  HARD_IMPACT_MAX_DEPTH,
  HARD_IMPACT_MAX_NODES,
} from '../impact/impact.dto.js';
import { ScenarioIntegrationError } from './scenarios.errors.js';
import type {
  ScenarioChangeTypeKind,
  ScenarioStatusKind,
} from './scenarios.types.js';

export const MAX_CHANGES_PER_SCENARIO = 25;
export const MAX_COMPARE_ANALYSES = 10;

const CHANGE_TYPE_MAP = new Map<string, ScenarioChangeTypeKind>([
  ['MODIFY', 'MODIFY'],
  ['REMOVE', 'REMOVE'],
  ['DEPRECATE', 'DEPRECATE'],
  ['DISABLE', 'DISABLE'],
]);

const SCENARIO_STATUS_MAP = new Map<string, ScenarioStatusKind>([
  ['DRAFT', 'DRAFT'],
  ['ACTIVE', 'ACTIVE'],
  ['ARCHIVED', 'ARCHIVED'],
]);

export interface ScenarioChangeInputDto {
  nodeId: string;
  changeType: ScenarioChangeTypeKind;
  description: string | null;
}

export interface CreateScenarioDto {
  scopeId: string;
  name: string;
  description: string;
  rationale: string | null;
  status: ScenarioStatusKind;
  changes: ScenarioChangeInputDto[];
}

export interface UpdateScenarioDto {
  scopeId: string;
  scenarioId: string;
  name?: string;
  description?: string;
  rationale?: string | null;
  status?: ScenarioStatusKind;
  changes?: ScenarioChangeInputDto[];
}

export interface AnalyzeScenarioDto {
  scopeId: string;
  scenarioId: string;
  maxDepth: number;
  maxNodes: number;
  includeStale: boolean;
  includeCandidateEdges: boolean;
}

export interface CompareScenariosDto {
  scopeId: string;
  analysisIds: string[];
}

export function parseScenarioScopeId(raw: string | string[] | undefined): string {
  if (raw === undefined) return DEFAULT_GRAPH_SCOPE;
  if (typeof raw !== 'string' || !isValidScopeId(raw)) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  return raw;
}

export function parseScenarioId(raw: unknown): string {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  return raw;
}

export function parseScenarioStatus(raw: string | string[] | undefined): ScenarioStatusKind | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') throw new ScenarioIntegrationError('invalid_scenario_request');
  const parsed = SCENARIO_STATUS_MAP.get(raw.toUpperCase());
  if (!parsed) throw new ScenarioIntegrationError('invalid_scenario_request');
  return parsed;
}

export function parseScenarioCursor(raw: string | string[] | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  return raw;
}

export function parseScenarioLimit(
  raw: string | string[] | undefined,
  defaultValue = 50,
  max = 200,
): number {
  if (raw === undefined) return defaultValue;
  if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw)) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  const value = Number(raw);
  if (value < 1 || value > max) throw new ScenarioIntegrationError('invalid_scenario_request');
  return value;
}

function parseRequiredText(raw: unknown, maxLength: number): string {
  if (typeof raw !== 'string') throw new ScenarioIntegrationError('invalid_scenario_request');
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength || trimmed.includes('\0')) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  return trimmed;
}

function parseOptionalText(raw: unknown, maxLength: number): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new ScenarioIntegrationError('invalid_scenario_request');
  const trimmed = raw.trim();
  if (trimmed.length > maxLength || trimmed.includes('\0')) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  return trimmed.length === 0 ? null : trimmed;
}

function parseChangesArray(raw: unknown): ScenarioChangeInputDto[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  if (raw.length > MAX_CHANGES_PER_SCENARIO) {
    throw new ScenarioIntegrationError('scenario_limit_exceeded');
  }

  const seen = new Set<string>();
  const out: ScenarioChangeInputDto[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new ScenarioIntegrationError('invalid_scenario_request');
    }
    const obj = Object.fromEntries(Object.entries(item));
    const nodeId = parseScenarioId(obj['nodeId']);
    const rawType = obj['changeType'];
    const changeType = typeof rawType === 'string'
      ? CHANGE_TYPE_MAP.get(rawType.toUpperCase())
      : undefined;
    if (!changeType) throw new ScenarioIntegrationError('invalid_scenario_request');
    const dedupeKey = `${nodeId}:${changeType}`;
    if (seen.has(dedupeKey)) throw new ScenarioIntegrationError('invalid_scenario_request');
    seen.add(dedupeKey);

    out.push({
      nodeId,
      changeType,
      description: parseOptionalText(obj['description'], 1_000),
    });
  }
  return out;
}

export function parseCreateScenarioDto(
  body: unknown,
  rawScopeId?: string | string[],
): CreateScenarioDto {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  const obj = Object.fromEntries(Object.entries(body));
  const scopeId = obj['scopeId'] !== undefined
    ? parseScenarioScopeId(typeof obj['scopeId'] === 'string' ? obj['scopeId'] : '')
    : parseScenarioScopeId(rawScopeId);
  const name = parseRequiredText(obj['name'], 200);
  const description = parseRequiredText(obj['description'], 2_000);
  const rationale = parseOptionalText(obj['rationale'], 2_000);
  const status = obj['status'] !== undefined
    ? (parseScenarioStatus(typeof obj['status'] === 'string' ? obj['status'] : '') ?? 'ACTIVE')
    : 'ACTIVE';
  const changes = parseChangesArray(obj['changes']);

  return { scopeId, name, description, rationale, status, changes };
}

export function parseUpdateScenarioDto(
  scenarioId: string,
  body: unknown,
  rawScopeId?: string | string[],
): UpdateScenarioDto {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  const obj = Object.fromEntries(Object.entries(body));
  const scopeId = obj['scopeId'] !== undefined
    ? parseScenarioScopeId(typeof obj['scopeId'] === 'string' ? obj['scopeId'] : '')
    : parseScenarioScopeId(rawScopeId);
  const parsedId = parseScenarioId(scenarioId);

  const dto: UpdateScenarioDto = { scopeId, scenarioId: parsedId };
  if ('name' in obj && obj['name'] !== undefined) {
    dto.name = parseRequiredText(obj['name'], 200);
  }
  if ('description' in obj && obj['description'] !== undefined) {
    dto.description = parseRequiredText(obj['description'], 2_000);
  }
  if ('rationale' in obj) {
    dto.rationale = parseOptionalText(obj['rationale'], 2_000);
  }
  if ('status' in obj && obj['status'] !== undefined) {
    dto.status = parseScenarioStatus(typeof obj['status'] === 'string' ? obj['status'] : '');
  }
  if ('changes' in obj && obj['changes'] !== undefined) {
    dto.changes = parseChangesArray(obj['changes']);
  }

  if (
    dto.name === undefined &&
    dto.description === undefined &&
    !('rationale' in obj) &&
    dto.status === undefined &&
    dto.changes === undefined
  ) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  return dto;
}

export function parseAnalyzeScenarioDto(
  scenarioId: string,
  body: unknown,
  rawScopeId?: string | string[],
): AnalyzeScenarioDto {
  const parsedId = parseScenarioId(scenarioId);
  let obj: Record<string, unknown> = {};
  if (body !== undefined) {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new ScenarioIntegrationError('invalid_scenario_request');
    }
    obj = Object.fromEntries(Object.entries(body));
  }
  const scopeId = obj['scopeId'] !== undefined
    ? parseScenarioScopeId(typeof obj['scopeId'] === 'string' ? obj['scopeId'] : '')
    : parseScenarioScopeId(rawScopeId);

  const maxDepth = parseBoundedInt(
    obj['maxDepth'],
    DEFAULT_IMPACT_MAX_DEPTH,
    1,
    HARD_IMPACT_MAX_DEPTH,
  );
  const maxNodes = parseBoundedInt(
    obj['maxNodes'],
    DEFAULT_IMPACT_MAX_NODES,
    1,
    HARD_IMPACT_MAX_NODES,
  );
  const includeStale = parseBool(obj['includeStale'], true);
  const includeCandidateEdges = parseBool(obj['includeCandidateEdges'], true);

  return {
    scopeId,
    scenarioId: parsedId,
    maxDepth,
    maxNodes,
    includeStale,
    includeCandidateEdges,
  };
}

export function parseCompareScenariosDto(
  body: unknown,
  rawScopeId?: string | string[],
): CompareScenariosDto {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  const obj = Object.fromEntries(Object.entries(body));
  const scopeId = obj['scopeId'] !== undefined
    ? parseScenarioScopeId(typeof obj['scopeId'] === 'string' ? obj['scopeId'] : '')
    : parseScenarioScopeId(rawScopeId);

  const rawIds = obj['analysisIds'];
  if (!Array.isArray(rawIds) || rawIds.length < 2) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  if (rawIds.length > MAX_COMPARE_ANALYSES) {
    throw new ScenarioIntegrationError('scenario_limit_exceeded');
  }

  const analysisIds: string[] = [];
  const seen = new Set<string>();
  for (const id of rawIds) {
    const parsed = parseScenarioId(id);
    if (seen.has(parsed)) throw new ScenarioIntegrationError('invalid_scenario_request');
    seen.add(parsed);
    analysisIds.push(parsed);
  }
  return { scopeId, analysisIds };
}

function parseBoundedInt(
  raw: unknown,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (raw === undefined) return defaultValue;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < min || raw > max) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  return raw;
}

function parseBool(raw: unknown, defaultValue: boolean): boolean {
  if (raw === undefined) return defaultValue;
  if (typeof raw !== 'boolean') throw new ScenarioIntegrationError('invalid_scenario_request');
  return raw;
}
