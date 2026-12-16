export type GraphSourceKind = 'GITHUB' | 'MNEMA' | 'CROSS_DOMAIN';
export type GraphSyncSource = 'GITHUB' | 'MNEMA';

export type GraphNodeKind =
  | 'ORGANIZATION'
  | 'PROJECT'
  | 'DOCUMENT'
  | 'FOLDER'
  | 'DECISION'
  | 'WORKFLOW'
  | 'TASK'
  | 'TEAM'
  | 'SYSTEM'
  | 'REPOSITORY'
  | 'SOURCE_FILE'
  | 'MODULE'
  | 'PACKAGE'
  | 'CLASS'
  | 'FUNCTION'
  | 'METHOD'
  | 'INTERFACE'
  | 'TYPE'
  | 'API_ENDPOINT'
  | 'API_SCHEMA'
  | 'DATABASE_MODEL'
  | 'DATABASE_TABLE'
  | 'DATABASE_FIELD'
  | 'CONFIGURATION'
  | 'ENVIRONMENT_VARIABLE_REFERENCE';

export type GraphRelationshipKind =
  | 'CONTAINS'
  | 'BELONGS_TO'
  | 'IMPORTS'
  | 'CALLS'
  | 'EXTENDS'
  | 'IMPLEMENTS'
  | 'DEFINES'
  | 'EXPOSES'
  | 'USES'
  | 'DEPENDS_ON'
  | 'REFERENCES'
  | 'RELATES_TO'
  | 'DOCUMENTS'
  | 'DOCUMENTED_BY'
  | 'OWNED_BY'
  | 'AFFECTS'
  | 'SUPPORTS'
  | 'BLOCKS';

export type GraphEdgeCategoryKind = 'TECHNICAL' | 'ORGANIZATIONAL' | 'CROSS_DOMAIN';
export type GraphResolutionKind = 'RESOLVED' | 'CANDIDATE' | 'AMBIGUOUS' | 'UNRESOLVED' | 'EXTERNAL';
export type GraphRecordStatusKind = 'ACTIVE' | 'STALE' | 'DELETED';
export type GraphSourceHealthKind = 'SYNCED' | 'PARTIAL' | 'PENDING' | 'UNAVAILABLE' | 'FAILED';

export type GraphJsonValue = string | number | boolean | null | GraphJsonValue[] | GraphJsonObject;
export interface GraphJsonObject { [key: string]: GraphJsonValue }

export interface NormalizedGraphNode {
  scopeId: string;
  nodeType: GraphNodeKind;
  source: 'GITHUB' | 'MNEMA';
  sourceEntityId: string;
  externalId: string | null;
  repositoryId: string | null;
  projectId: string | null;
  canonicalKey: string;
  displayName: string;
  description: string | null;
  metadata: GraphJsonObject;
  sourceRevision: string | null;
}

export interface NormalizedGraphEdge {
  scopeId: string;
  sourceCanonicalKey: string;
  targetCanonicalKey: string;
  relationshipType: GraphRelationshipKind;
  edgeCategory: GraphEdgeCategoryKind;
  source: GraphSourceKind;
  repositoryId: string | null;
  canonicalKey: string;
  evidenceType: string;
  evidence: GraphJsonObject;
  confidence: number;
  resolutionStatus: GraphResolutionKind;
  metadata: GraphJsonObject;
  sourceRevision: string | null;
}

export interface SourceScopeSyncPlan {
  scopeId: string;
  source: GraphSyncSource;
  sourceScopeId: string;
  repositoryId: string | null;
  projectId: string | null;
  healthStatus: GraphSourceHealthKind;
  reconciliationMode: 'complete' | 'partial' | 'preserve';
  sourceRevision: string | null;
  errorCategory: string | null;
  errorMessage: string | null;
  metadata: GraphJsonObject;
  nodes: NormalizedGraphNode[];
  edges: NormalizedGraphEdge[];
}

export interface MnemaDocumentContext {
  nodeCanonicalKey: string;
  projectId: string;
  projectCanonicalKey: string;
  projectRepository: string | null;
  externalId: string;
  title: string;
  sourceReference: string | null;
  metadata: Record<string, unknown>;
  markdown: string;
}

export interface MnemaAdapterResult {
  plans: SourceScopeSyncPlan[];
  documentContexts: MnemaDocumentContext[];
}
