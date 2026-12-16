export type ExplanationJsonValue =
  | string
  | number
  | boolean
  | null
  | ExplanationJsonValue[]
  | ExplanationJsonObject;

export interface ExplanationJsonObject {
  [key: string]: ExplanationJsonValue;
}

export type ConsequenceType = 'direct' | 'downstream' | 'operational' | 'coordination';
export type ReasoningEffort = 'low' | 'medium' | 'high';

export interface ImpactExplanationConsequence {
  type: ConsequenceType;
  title: string;
  explanation: string;
  affectedNodeIds: string[];
  supportingFindingIds: string[];
}

export interface ImpactExplanationUncertainty {
  description: string;
  relatedFindingIds: string[];
}

export interface ImpactExplanationCheck {
  action: string;
  reason: string;
  supportingFindingIds: string[];
}

export interface ImpactExplanationPayload {
  schemaVersion: 'impact-explanation-v1';
  executiveSummary: {
    text: string;
    supportingFindingIds: string[];
  };
  consequences: ImpactExplanationConsequence[];
  uncertainties: ImpactExplanationUncertainty[];
  recommendedChecks: ImpactExplanationCheck[];
}

export interface EvidenceFindingContext {
  findingId: string;
  affectedNodeId: string;
  affectedNodeCanonicalKey: string;
  affectedNodeType: string;
  affectedNodeSource: string;
  affectedNodeDisplayName: string;
  affectedNodeStatus: string;
  isDirect: boolean;
  depth: number;
  classification: string;
  triageBand: string;
  confidence: number;
  requiresManualReview: boolean;
  hasAmbiguousEdge: boolean;
  hasStaleNode: boolean;
  relationshipPath: Array<{
    edgeId: string;
    relationshipType: string;
    edgeCategory: string;
    direction: string;
    fromNodeId: string;
    toNodeId: string;
    confidence: number;
    resolutionStatus: string;
    evidenceType: string;
    explanation: string;
  }>;
  alternatePathCount: number;
  explanations: string[];
  sourceFreshness: ExplanationJsonValue;
}

export interface EvidenceContext {
  analysisId: string;
  scopeId: string;
  createdAt: string;
  completedAt: string | null;
  status: string;
  changeType: string;
  rulesetVersion: string;
  rootNode: {
    nodeId: string;
    canonicalKey: string;
    nodeType: string;
    displayName: string;
    status: string;
  };
  counts: {
    directAffected: number;
    indirectAffected: number;
    totalFindings: number;
    requiresManualReview: number;
    ambiguous: number;
    stale: number;
  };
  truncated: boolean;
  sourceCoverage: ExplanationJsonValue;
  findings: EvidenceFindingContext[];
}
