import type {
  GraphNodeKind,
  GraphRecordStatusKind,
  GraphSourceKind,
} from '../graph/graph.types.js';
import type {
  ImpactChangeTypeKind,
  ImpactClassificationKind,
  ImpactSourceCoverage,
} from '../impact/impact.types.js';

export type ScenarioStatusKind = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
export type ScenarioChangeTypeKind = 'MODIFY' | 'REMOVE' | 'DEPRECATE' | 'DISABLE';
export type ScenarioAnalysisStatusKind = 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';

export type ScenarioJsonValue =
  | string
  | number
  | boolean
  | null
  | ScenarioJsonValue[]
  | ScenarioJsonObject;

export interface ScenarioJsonObject {
  [key: string]: ScenarioJsonValue;
}

export interface ScenarioChangeRecord {
  id: string;
  nodeId: string;
  changeType: ScenarioChangeTypeKind;
  description: string | null;
  orderIndex: number;
}

export interface ScenarioChangeEvaluationSnapshot {
  changeId: string;
  nodeId: string;
  nodeCanonicalKey: string;
  nodeType: GraphNodeKind;
  nodeDisplayName: string;
  nodeStatus: GraphRecordStatusKind;
  changeType: ScenarioChangeTypeKind;
  mappedImpactChangeType: ImpactChangeTypeKind;
  description: string | null;
  impactAnalysisId: string;
  impactAnalysisStatus: string;
  existingExplanationId: string | null;
  directAffectedCount: number;
  indirectAffectedCount: number;
  totalFindings: number;
  manualReviewCount: number;
  ambiguousCount: number;
  staleCount: number;
  truncated: boolean;
}

export interface ContributingChangeRef {
  changeId: string;
  changeNodeId: string;
  changeType: ScenarioChangeTypeKind;
  impactAnalysisId: string;
  impactFindingId: string;
  isDirect: boolean;
  depth: number;
  classification: ImpactClassificationKind;
  confidence: number;
  requiresManualReview: boolean;
  hasAmbiguousEdge: boolean;
  hasStaleNode: boolean;
}

export interface AggregatedScenarioFinding {
  affectedNodeId: string;
  affectedNodeCanonicalKey: string;
  affectedNodeType: GraphNodeKind;
  affectedNodeSource: GraphSourceKind;
  affectedNodeDisplayName: string;
  affectedNodeStatus: GraphRecordStatusKind;
  isDirect: boolean;
  minDepth: number;
  isShared: boolean;
  contributionCount: number;
  bestConfidence: number;
  minConfidence: number;
  requiresManualReview: boolean;
  hasAmbiguousEdge: boolean;
  hasStaleNode: boolean;
  contributingChanges: ContributingChangeRef[];
  sourceFreshness: ScenarioJsonValue;
  sortRank: number;
}

export interface ScenarioUncertaintyItem {
  category:
    | 'incomplete_source_coverage'
    | 'stale_graph_records'
    | 'ambiguous_relationships'
    | 'candidate_relationships'
    | 'traversal_limit_truncated'
    | 'empty_change_impact';
  message: string;
  relatedChangeIds: string[];
  relatedNodeIds: string[];
}

export interface ScenarioSimulationOutput {
  status: 'COMPLETED' | 'PARTIAL';
  rulesetVersion: string;
  graphFingerprint: string;
  graphSnapshotInfo: ScenarioJsonObject;
  sourceCoverage: ImpactSourceCoverage;
  changes: ScenarioChangeEvaluationSnapshot[];
  findings: AggregatedScenarioFinding[];
  uncertainties: ScenarioUncertaintyItem[];
  directImpactCount: number;
  downstreamImpactCount: number;
  sharedImpactNodeCount: number;
  exclusiveImpactNodeCount: number;
  manualReviewCount: number;
  ambiguousCount: number;
  staleCount: number;
  truncated: boolean;
  summary: ScenarioJsonObject;
}
