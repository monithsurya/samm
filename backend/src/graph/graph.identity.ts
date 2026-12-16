import { createHash } from 'node:crypto';
import type {
  GraphEdgeCategoryKind,
  GraphJsonObject,
  GraphJsonValue,
  GraphNodeKind,
  GraphRecordStatusKind,
  GraphRelationshipKind,
  GraphResolutionKind,
  GraphSourceKind,
} from './graph.types.js';

export const DEFAULT_GRAPH_SCOPE = 'default';

const CODE_ENTITY_TYPE_MAP = new Map<string, GraphNodeKind>([
  ['FILE', 'SOURCE_FILE'],
  ['MODULE', 'MODULE'],
  ['NAMESPACE', 'MODULE'],
  ['PACKAGE', 'PACKAGE'],
  ['CLASS', 'CLASS'],
  ['STRUCT', 'CLASS'],
  ['FUNCTION', 'FUNCTION'],
  ['CONSTRUCTOR', 'FUNCTION'],
  ['METHOD', 'METHOD'],
  ['INTERFACE', 'INTERFACE'],
  ['TRAIT', 'INTERFACE'],
  ['TYPE_ALIAS', 'TYPE'],
  ['ENUM', 'TYPE'],
  ['VARIABLE', 'TYPE'],
  ['API_ENDPOINT', 'API_ENDPOINT'],
  ['API_SCHEMA', 'API_SCHEMA'],
  ['API_SCHEMA_FIELD', 'API_SCHEMA'],
  ['DATABASE_MODEL', 'DATABASE_MODEL'],
  ['DATABASE_ENUM', 'DATABASE_MODEL'],
  ['DATABASE_FIELD', 'DATABASE_FIELD'],
  ['CONFIGURATION', 'CONFIGURATION'],
  ['ENVIRONMENT_VARIABLE', 'ENVIRONMENT_VARIABLE_REFERENCE'],
]);

const CODE_REL_TYPE_MAP = new Map<string, GraphRelationshipKind>([
  ['IMPORTS_FILE', 'IMPORTS'],
  ['RE_EXPORTS_FILE', 'IMPORTS'],
  ['CALLS', 'CALLS'],
  ['EXTENDS', 'EXTENDS'],
  ['IMPLEMENTS', 'IMPLEMENTS'],
  ['HAS_FIELD', 'CONTAINS'],
  ['DECLARES_ENDPOINT', 'DEFINES'],
  ['DECLARES_CONFIGURATION', 'DEFINES'],
  ['DECLARES_PACKAGE', 'DEPENDS_ON'],
  ['HANDLED_BY', 'EXPOSES'],
  ['USES_ENV', 'USES'],
  ['RELATES_TO_MODEL', 'REFERENCES'],
  ['REFERENCES_DATABASE_MODEL', 'REFERENCES'],
]);

const NODE_KIND_MAP = new Map<string, GraphNodeKind>([
  ['ORGANIZATION', 'ORGANIZATION'],
  ['PROJECT', 'PROJECT'],
  ['DOCUMENT', 'DOCUMENT'],
  ['FOLDER', 'FOLDER'],
  ['DECISION', 'DECISION'],
  ['WORKFLOW', 'WORKFLOW'],
  ['TASK', 'TASK'],
  ['TEAM', 'TEAM'],
  ['SYSTEM', 'SYSTEM'],
  ['REPOSITORY', 'REPOSITORY'],
  ['SOURCE_FILE', 'SOURCE_FILE'],
  ['MODULE', 'MODULE'],
  ['PACKAGE', 'PACKAGE'],
  ['CLASS', 'CLASS'],
  ['FUNCTION', 'FUNCTION'],
  ['METHOD', 'METHOD'],
  ['INTERFACE', 'INTERFACE'],
  ['TYPE', 'TYPE'],
  ['API_ENDPOINT', 'API_ENDPOINT'],
  ['API_SCHEMA', 'API_SCHEMA'],
  ['DATABASE_MODEL', 'DATABASE_MODEL'],
  ['DATABASE_TABLE', 'DATABASE_TABLE'],
  ['DATABASE_FIELD', 'DATABASE_FIELD'],
  ['CONFIGURATION', 'CONFIGURATION'],
  ['ENVIRONMENT_VARIABLE_REFERENCE', 'ENVIRONMENT_VARIABLE_REFERENCE'],
]);

const REL_KIND_MAP = new Map<string, GraphRelationshipKind>([
  ['CONTAINS', 'CONTAINS'],
  ['BELONGS_TO', 'BELONGS_TO'],
  ['IMPORTS', 'IMPORTS'],
  ['CALLS', 'CALLS'],
  ['EXTENDS', 'EXTENDS'],
  ['IMPLEMENTS', 'IMPLEMENTS'],
  ['DEFINES', 'DEFINES'],
  ['EXPOSES', 'EXPOSES'],
  ['USES', 'USES'],
  ['DEPENDS_ON', 'DEPENDS_ON'],
  ['REFERENCES', 'REFERENCES'],
  ['RELATES_TO', 'RELATES_TO'],
  ['DOCUMENTS', 'DOCUMENTS'],
  ['DOCUMENTED_BY', 'DOCUMENTED_BY'],
  ['OWNED_BY', 'OWNED_BY'],
  ['AFFECTS', 'AFFECTS'],
  ['SUPPORTS', 'SUPPORTS'],
  ['BLOCKS', 'BLOCKS'],
]);

const EDGE_CATEGORY_MAP = new Map<string, GraphEdgeCategoryKind>([
  ['TECHNICAL', 'TECHNICAL'],
  ['ORGANIZATIONAL', 'ORGANIZATIONAL'],
  ['CROSS_DOMAIN', 'CROSS_DOMAIN'],
]);

const RESOLUTION_MAP = new Map<string, GraphResolutionKind>([
  ['RESOLVED', 'RESOLVED'],
  ['CANDIDATE', 'CANDIDATE'],
  ['AMBIGUOUS', 'AMBIGUOUS'],
  ['UNRESOLVED', 'UNRESOLVED'],
  ['EXTERNAL', 'EXTERNAL'],
]);

const SOURCE_MAP = new Map<string, GraphSourceKind>([
  ['GITHUB', 'GITHUB'],
  ['MNEMA', 'MNEMA'],
  ['CROSS_DOMAIN', 'CROSS_DOMAIN'],
]);

const RECORD_STATUS_MAP = new Map<string, GraphRecordStatusKind>([
  ['ACTIVE', 'ACTIVE'],
  ['STALE', 'STALE'],
  ['DELETED', 'DELETED'],
]);

export function mapCodeEntityTypeToGraphNodeType(entityType: string): GraphNodeKind {
  return CODE_ENTITY_TYPE_MAP.get(entityType) ?? 'TYPE';
}

export function mapCodeRelationshipTypeToGraphRelationshipType(relationshipType: string): GraphRelationshipKind {
  return CODE_REL_TYPE_MAP.get(relationshipType) ?? 'REFERENCES';
}

export function parseGraphNodeKind(value: string): GraphNodeKind | null {
  return NODE_KIND_MAP.get(value.toUpperCase()) ?? null;
}

export function parseGraphRelationshipKind(value: string): GraphRelationshipKind | null {
  return REL_KIND_MAP.get(value.toUpperCase()) ?? null;
}

export function parseGraphEdgeCategory(value: string): GraphEdgeCategoryKind | null {
  return EDGE_CATEGORY_MAP.get(value.toUpperCase()) ?? null;
}

export function parseGraphResolutionStatus(value: string): GraphResolutionKind | null {
  return RESOLUTION_MAP.get(value.toUpperCase()) ?? null;
}

export function parseGraphSource(value: string): GraphSourceKind | null {
  return SOURCE_MAP.get(value.toUpperCase()) ?? null;
}

export function parseGraphRecordStatus(value: string): GraphRecordStatusKind | null {
  return RECORD_STATUS_MAP.get(value.toUpperCase()) ?? null;
}

export function isValidScopeId(scopeId: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(scopeId);
}

export function canonicalGitHubRepositoryKey(repositoryId: string): string {
  return `github:repository:${repositoryId}`;
}

export function canonicalGitHubCodeEntityKey(repositoryId: string, identityKey: string): string {
  return `github:code:${repositoryId}:${identityKey}`;
}

export function canonicalMnemaProjectKey(projectId: string): string {
  return `mnema:project:${projectId}`;
}

export function canonicalMnemaFolderKey(projectId: string, externalId: string): string {
  return `mnema:folder:${projectId}:${externalId}`;
}

export function canonicalMnemaDocumentKey(projectId: string, externalId: string): string {
  return `mnema:document:${projectId}:${externalId}`;
}

export function canonicalEdgeKey(params: {
  edgeCategory: GraphEdgeCategoryKind;
  relationshipType: GraphRelationshipKind;
  sourceCanonicalKey: string;
  targetCanonicalKey: string;
  evidenceType: string;
  discriminator?: string;
}): string {
  return createHash('sha256')
    .update(JSON.stringify([
      params.edgeCategory,
      params.relationshipType,
      params.sourceCanonicalKey,
      params.targetCanonicalKey,
      params.evidenceType,
      params.discriminator ?? null,
    ]))
    .digest('hex');
}

export function deterministicGraphNodeId(scopeId: string, canonicalKey: string): string {
  return `gn_${createHash('sha256').update(`${scopeId}:${canonicalKey}`).digest('hex').slice(0, 29)}`;
}

export function deterministicGraphEdgeId(scopeId: string, canonicalKey: string): string {
  return `ge_${createHash('sha256').update(`${scopeId}:${canonicalKey}`).digest('hex').slice(0, 29)}`;
}

export function sanitizeGraphJsonValue(value: unknown, depth = 0): GraphJsonValue {
  if (depth > 4) return null;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value.slice(0, 1_024);
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeGraphJsonValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: GraphJsonObject = {};
    for (const [key, entry] of Object.entries(value).slice(0, 50)) {
      if (/(?:token|secret|password|private[_-]?key|ciphertext|authTag|iv|credential)/i.test(key)) {
        continue;
      }
      if (entry !== undefined) {
        out[key.slice(0, 128)] = sanitizeGraphJsonValue(entry, depth + 1);
      }
    }
    return out;
  }
  return null;
}

export function sanitizeGraphMetadata(value: unknown): GraphJsonObject {
  const sanitized = sanitizeGraphJsonValue(value, 0);
  if (sanitized !== null && typeof sanitized === 'object' && !Array.isArray(sanitized)) {
    return sanitized;
  }
  return {};
}

export function normalizeRepositoryFullName(value: string): string | null {
  const cleaned = value.trim().toLowerCase()
    .replace(/^https?:\/\/(?:www\.)?github\.com\//, '')
    .replace(/^git@github\.com:/, '')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
  const match = /^([a-z0-9_.-]+\/[a-z0-9_.-]+)$/.exec(cleaned);
  return match?.[1] ?? null;
}
