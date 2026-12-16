import type {
  GraphEdgeCategoryKind,
  GraphNodeKind,
  GraphRecordStatusKind,
  GraphRelationshipKind,
  GraphResolutionKind,
  GraphSourceHealthKind,
  GraphSourceKind,
} from '../graph/graph.types.js';

export type ImpactChangeTypeKind = 'MODIFY' | 'REMOVE';
export type ImpactAnalysisStatusKind = 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';
export type ImpactClassificationKind =
  | 'DIRECT_DEPENDENCY'
  | 'INDIRECT_DEPENDENCY'
  | 'BREAKING_DEPENDENCY'
  | 'CASCADE_CONTAINMENT'
  | 'DOCUMENTATION_IMPACT'
  | 'SPECIFICATION_ALIGNMENT'
  | 'CANDIDATE_IMPACT'
  | 'AMBIGUOUS_REVIEW';
export type ImpactTriageBandKind = 'HIGH' | 'MEDIUM' | 'LOW' | 'REVIEW';
export type EdgeTraversalDirection = 'OUTGOING' | 'INCOMING';

export type ImpactJsonValue = string | number | boolean | null | ImpactJsonValue[] | ImpactJsonObject;
export interface ImpactJsonObject { [key: string]: ImpactJsonValue }

export interface ImpactGraphNode {
  id: string;
  scopeId: string;
  nodeType: GraphNodeKind;
  source: GraphSourceKind;
  repositoryId: string | null;
  projectId: string | null;
  canonicalKey: string;
  displayName: string;
  sourceRevision: string | null;
  status: GraphRecordStatusKind;
  lastSeenAt: Date;
}

export interface ImpactGraphEdge {
  id: string;
  scopeId: string;
  sourceNodeId: string;
  targetNodeId: string;
  relationshipType: GraphRelationshipKind;
  edgeCategory: GraphEdgeCategoryKind;
  source: GraphSourceKind;
  repositoryId: string | null;
  evidenceType: string;
  evidence: ImpactJsonObject;
  confidence: number;
  resolutionStatus: GraphResolutionKind;
  status: GraphRecordStatusKind;
  sourceRevision: string | null;
}

export interface ImpactPolicyRule {
  relationshipType: GraphRelationshipKind;
  edgeCategory: GraphEdgeCategoryKind;
  direction: EdgeTraversalDirection;
  propagates: boolean;
  continueTraversal: boolean;
  semanticMeaning: string;
  modifyClassification: ImpactClassificationKind;
  removeClassification: ImpactClassificationKind;
  requiresManualReviewByDefault: boolean;
  explanationTemplate: string;
}

export interface ImpactPathStep {
  edgeId: string;
  relationshipType: GraphRelationshipKind;
  edgeCategory: GraphEdgeCategoryKind;
  direction: EdgeTraversalDirection;
  sourceNodeId: string;
  targetNodeId: string;
  fromNodeId: string;
  toNodeId: string;
  confidence: number;
  resolutionStatus: GraphResolutionKind;
  evidenceType: string;
  explanation: string;
}

export interface ImpactEvidenceRef {
  edgeId: string;
  relationshipType: GraphRelationshipKind;
  evidenceType: string;
  confidence: number;
  resolutionStatus: GraphResolutionKind;
  evidence: ImpactJsonObject;
}

export interface ImpactSourceFreshness {
  source: GraphSourceKind;
  sourceScopeId: string;
  syncStatus: GraphSourceHealthKind | 'UNKNOWN';
  lastSuccessfulSyncAt: string | null;
  sourceRevision: string | null;
  nodeStatus: GraphRecordStatusKind;
}

export interface ImpactSourceCoverage {
  complete: boolean;
  partial: boolean;
  githubStatus: GraphSourceHealthKind | 'NONE';
  mnemaStatus: GraphSourceHealthKind | 'NONE';
  unavailableSources: Array<{
    source: GraphSourceKind;
    sourceScopeId: string;
    status: GraphSourceHealthKind;
    errorCategory: string | null;
  }>;
  staleRecordCount: number;
  limitations: string[];
}

export interface ComputedImpactFinding {
  affectedNode: ImpactGraphNode;
  isDirect: boolean;
  depth: number;
  classification: ImpactClassificationKind;
  triageBand: ImpactTriageBandKind;
  confidence: number;
  requiresManualReview: boolean;
  hasAmbiguousEdge: boolean;
  hasStaleNode: boolean;
  relationshipPath: ImpactPathStep[];
  alternatePaths: ImpactPathStep[][];
  alternatePathCount: number;
  explanations: string[];
  evidenceRefs: ImpactEvidenceRef[];
  sourceFreshness: ImpactSourceFreshness;
  sortRank: number;
}

export interface ImpactEngineResult {
  findings: ComputedImpactFinding[];
  directAffectedCount: number;
  indirectAffectedCount: number;
  manualReviewCount: number;
  ambiguousCount: number;
  staleCount: number;
  truncated: boolean;
  visitedEdgeCount: number;
  skippedNonPropagatingEdges: number;
  limitations: string[];
}
