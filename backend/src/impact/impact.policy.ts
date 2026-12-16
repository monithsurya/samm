import type {
  GraphEdgeCategoryKind,
  GraphNodeKind,
  GraphRelationshipKind,
  GraphResolutionKind,
} from '../graph/graph.types.js';
import type {
  EdgeTraversalDirection,
  ImpactChangeTypeKind,
  ImpactClassificationKind,
  ImpactPolicyRule,
  ImpactTriageBandKind,
} from './impact.types.js';

export const IMPACT_RULESET_VERSION = 'impact-policy-v1';

function ruleKey(
  relationshipType: GraphRelationshipKind,
  edgeCategory: GraphEdgeCategoryKind,
  direction: EdgeTraversalDirection,
): string {
  return `${relationshipType}:${edgeCategory}:${direction}`;
}

const RULES: readonly ImpactPolicyRule[] = [
  // TECHNICAL (GitHub Phase 3)
  {
    relationshipType: 'IMPORTS',
    edgeCategory: 'TECHNICAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Source file imports the target file.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{source} imports {target} and may break or require updates.',
  },
  {
    relationshipType: 'CALLS',
    edgeCategory: 'TECHNICAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Caller invokes the target callable entity.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{source} calls {target} and depends on its signature and behavior.',
  },
  {
    relationshipType: 'EXTENDS',
    edgeCategory: 'TECHNICAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Subclass or sub-interface inherits from the target type.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{source} extends {target} and inherits its interface and behavior.',
  },
  {
    relationshipType: 'IMPLEMENTS',
    edgeCategory: 'TECHNICAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Implementing type conforms to the target interface.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{source} implements {target} and must conform to its contract.',
  },
  {
    relationshipType: 'EXPOSES',
    edgeCategory: 'TECHNICAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'API endpoint is handled by the target function or method.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: 'Endpoint {source} is exposed through handler {target}.',
  },
  {
    relationshipType: 'EXPOSES',
    edgeCategory: 'TECHNICAL',
    direction: 'OUTGOING',
    propagates: true,
    continueTraversal: false,
    semanticMeaning: 'Handler implements the API endpoint contract.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: 'Handler {target} implements API endpoint {source} and requires alignment.',
  },
  {
    relationshipType: 'USES',
    edgeCategory: 'TECHNICAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Code entity reads or uses the target environment variable or resource.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{source} uses {target} at runtime.',
  },
  {
    relationshipType: 'DEPENDS_ON',
    edgeCategory: 'TECHNICAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Manifest or module declares a dependency on the target package.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{source} depends on package {target}.',
  },
  {
    relationshipType: 'REFERENCES',
    edgeCategory: 'TECHNICAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Database field or schema references the target model.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{source} references {target} via schema or foreign-key relation.',
  },
  {
    relationshipType: 'DEFINES',
    edgeCategory: 'TECHNICAL',
    direction: 'OUTGOING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Source file defines the target symbol, endpoint, or model.',
    modifyClassification: 'CASCADE_CONTAINMENT',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{target} is defined inside {source}.',
  },
  {
    relationshipType: 'DEFINES',
    edgeCategory: 'TECHNICAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: false,
    semanticMeaning: 'Containing source file declares the modified symbol.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'DIRECT_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: 'Source file {source} defines {target} and must be updated.',
  },
  {
    relationshipType: 'CONTAINS',
    edgeCategory: 'TECHNICAL',
    direction: 'OUTGOING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Technical container owns child files or fields.',
    modifyClassification: 'CASCADE_CONTAINMENT',
    removeClassification: 'CASCADE_CONTAINMENT',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{target} is contained within {source}.',
  },
  {
    relationshipType: 'CONTAINS',
    edgeCategory: 'TECHNICAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Child field belongs to its parent database model or schema.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{source} contains {target} as part of its structure.',
  },

  // ORGANIZATIONAL (Mnema)
  {
    relationshipType: 'CONTAINS',
    edgeCategory: 'ORGANIZATIONAL',
    direction: 'OUTGOING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Organizational project or folder contains child folders or documents.',
    modifyClassification: 'CASCADE_CONTAINMENT',
    removeClassification: 'CASCADE_CONTAINMENT',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{target} is organized inside {source}.',
  },
  {
    relationshipType: 'DEPENDS_ON',
    edgeCategory: 'ORGANIZATIONAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Organizational document explicitly depends on another document.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{source} declares an organizational dependency on {target}.',
  },
  {
    relationshipType: 'REFERENCES',
    edgeCategory: 'ORGANIZATIONAL',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: false,
    semanticMeaning: 'Organizational document explicitly cites another document.',
    modifyClassification: 'DOCUMENTATION_IMPACT',
    removeClassification: 'DOCUMENTATION_IMPACT',
    requiresManualReviewByDefault: true,
    explanationTemplate: '{source} explicitly references {target} and may need review.',
  },
  {
    relationshipType: 'RELATES_TO',
    edgeCategory: 'ORGANIZATIONAL',
    direction: 'INCOMING',
    propagates: false,
    continueTraversal: false,
    semanticMeaning: 'Informational link between organizational documents; does not auto-propagate.',
    modifyClassification: 'DOCUMENTATION_IMPACT',
    removeClassification: 'DOCUMENTATION_IMPACT',
    requiresManualReviewByDefault: true,
    explanationTemplate: 'Informational RELATES_TO edge does not propagate impact automatically.',
  },

  // CROSS_DOMAIN (Mnema <-> GitHub)
  {
    relationshipType: 'DOCUMENTS',
    edgeCategory: 'CROSS_DOMAIN',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Organizational document documents the technical component.',
    modifyClassification: 'DOCUMENTATION_IMPACT',
    removeClassification: 'DOCUMENTATION_IMPACT',
    requiresManualReviewByDefault: false,
    explanationTemplate: 'Document {source} documents {target} and may become stale.',
  },
  {
    relationshipType: 'DOCUMENTS',
    edgeCategory: 'CROSS_DOMAIN',
    direction: 'OUTGOING',
    propagates: true,
    continueTraversal: false,
    semanticMeaning: 'Specification document guides the documented technical component.',
    modifyClassification: 'SPECIFICATION_ALIGNMENT',
    removeClassification: 'SPECIFICATION_ALIGNMENT',
    requiresManualReviewByDefault: true,
    explanationTemplate: '{target} is documented by {source}; verify whether implementation alignment is needed.',
  },
  {
    relationshipType: 'DOCUMENTED_BY',
    edgeCategory: 'CROSS_DOMAIN',
    direction: 'OUTGOING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Technical component is documented by an organizational document.',
    modifyClassification: 'DOCUMENTATION_IMPACT',
    removeClassification: 'DOCUMENTATION_IMPACT',
    requiresManualReviewByDefault: false,
    explanationTemplate: 'Document {target} documents {source} and may become stale.',
  },
  {
    relationshipType: 'DOCUMENTED_BY',
    edgeCategory: 'CROSS_DOMAIN',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: false,
    semanticMeaning: 'Technical component aligns with specification document.',
    modifyClassification: 'SPECIFICATION_ALIGNMENT',
    removeClassification: 'SPECIFICATION_ALIGNMENT',
    requiresManualReviewByDefault: true,
    explanationTemplate: '{source} is documented by {target}; verify alignment.',
  },
  {
    relationshipType: 'IMPLEMENTS',
    edgeCategory: 'CROSS_DOMAIN',
    direction: 'INCOMING',
    propagates: true,
    continueTraversal: false,
    semanticMeaning: 'Repository implements the organizational project specification.',
    modifyClassification: 'SPECIFICATION_ALIGNMENT',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: true,
    explanationTemplate: 'Repository {source} implements project {target} and may require alignment.',
  },
  {
    relationshipType: 'IMPLEMENTS',
    edgeCategory: 'CROSS_DOMAIN',
    direction: 'OUTGOING',
    propagates: true,
    continueTraversal: false,
    semanticMeaning: 'Organizational project is realized by the repository.',
    modifyClassification: 'SPECIFICATION_ALIGNMENT',
    removeClassification: 'SPECIFICATION_ALIGNMENT',
    requiresManualReviewByDefault: false,
    explanationTemplate: 'Project {target} is implemented by repository {source}.',
  },
  {
    relationshipType: 'AFFECTS',
    edgeCategory: 'CROSS_DOMAIN',
    direction: 'OUTGOING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Source entity explicitly affects the target entity.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{source} directly affects {target}.',
  },
  {
    relationshipType: 'BLOCKS',
    edgeCategory: 'ORGANIZATIONAL',
    direction: 'OUTGOING',
    propagates: true,
    continueTraversal: true,
    semanticMeaning: 'Source entity blocks target entity.',
    modifyClassification: 'DIRECT_DEPENDENCY',
    removeClassification: 'BREAKING_DEPENDENCY',
    requiresManualReviewByDefault: false,
    explanationTemplate: '{source} blocks {target}.',
  },
];

const POLICY_BY_KEY = new Map<string, ImpactPolicyRule>(
  RULES.map((rule) => [ruleKey(rule.relationshipType, rule.edgeCategory, rule.direction), rule]),
);

export function listPolicyRules(): readonly ImpactPolicyRule[] {
  return RULES;
}

export function evaluateEdgePolicy(params: {
  relationshipType: GraphRelationshipKind;
  edgeCategory: GraphEdgeCategoryKind;
  direction: EdgeTraversalDirection;
  resolutionStatus: GraphResolutionKind;
  fromNodeType: GraphNodeKind;
  toNodeType: GraphNodeKind;
  isFromRoot: boolean;
  previousEdgeType?: GraphRelationshipKind;
  previousDirection?: EdgeTraversalDirection;
  includeCandidateEdges: boolean;
}): {
  allowed: boolean;
  continueTraversal: boolean;
  rule: ImpactPolicyRule | null;
  requiresManualReview: boolean;
  isAmbiguous: boolean;
} {
  if (params.resolutionStatus === 'UNRESOLVED' || params.resolutionStatus === 'EXTERNAL') {
    return {
      allowed: false,
      continueTraversal: false,
      rule: null,
      requiresManualReview: false,
      isAmbiguous: false,
    };
  }

  const rule = POLICY_BY_KEY.get(
    ruleKey(params.relationshipType, params.edgeCategory, params.direction),
  ) ?? null;

  if (!rule || !rule.propagates) {
    return {
      allowed: false,
      continueTraversal: false,
      rule,
      requiresManualReview: false,
      isAmbiguous: false,
    };
  }

  // Prevent sibling contamination: if a container (e.g. DATABASE_MODEL or REPOSITORY) was entered
  // from a child via INCOMING CONTAINS, do NOT bounce back down OUTGOING CONTAINS into sibling children.
  if (
    params.previousEdgeType === 'CONTAINS' &&
    params.previousDirection === 'INCOMING' &&
    params.relationshipType === 'CONTAINS' &&
    params.direction === 'OUTGOING'
  ) {
    return {
      allowed: false,
      continueTraversal: false,
      rule,
      requiresManualReview: false,
      isAmbiguous: false,
    };
  }

  // Prevent sibling contamination: if a document was entered via INCOMING DOCUMENTS from code,
  // do NOT bounce back down OUTGOING DOCUMENTS into unrelated code entities.
  if (
    params.previousEdgeType === 'DOCUMENTS' &&
    params.previousDirection === 'INCOMING' &&
    params.relationshipType === 'DOCUMENTS' &&
    params.direction === 'OUTGOING'
  ) {
    return {
      allowed: false,
      continueTraversal: false,
      rule,
      requiresManualReview: false,
      isAmbiguous: false,
    };
  }

  // Only traverse REPOSITORY -> SOURCE_FILE when the repository itself is the root node.
  if (
    params.relationshipType === 'CONTAINS' &&
    params.edgeCategory === 'TECHNICAL' &&
    params.direction === 'OUTGOING' &&
    params.fromNodeType === 'REPOSITORY' &&
    !params.isFromRoot
  ) {
    return {
      allowed: false,
      continueTraversal: false,
      rule,
      requiresManualReview: false,
      isAmbiguous: false,
    };
  }

  // Entering REPOSITORY from a child SOURCE_FILE via INCOMING CONTAINS does not continue into siblings.
  let continueTraversal = rule.continueTraversal;
  if (
    params.relationshipType === 'CONTAINS' &&
    params.edgeCategory === 'TECHNICAL' &&
    params.direction === 'INCOMING' &&
    params.toNodeType === 'REPOSITORY'
  ) {
    continueTraversal = false;
  }

  if (params.resolutionStatus === 'AMBIGUOUS') {
    return {
      allowed: true,
      continueTraversal: false,
      rule,
      requiresManualReview: true,
      isAmbiguous: true,
    };
  }

  if (params.resolutionStatus === 'CANDIDATE') {
    if (!params.includeCandidateEdges) {
      return {
        allowed: false,
        continueTraversal: false,
        rule,
        requiresManualReview: true,
        isAmbiguous: false,
      };
    }
    return {
      allowed: true,
      continueTraversal: false,
      rule,
      requiresManualReview: true,
      isAmbiguous: false,
    };
  }

  return {
    allowed: true,
    continueTraversal,
    rule,
    requiresManualReview: rule.requiresManualReviewByDefault,
    isAmbiguous: false,
  };
}

export function classifyFinding(params: {
  rule: ImpactPolicyRule;
  changeType: ImpactChangeTypeKind;
  depth: number;
  resolutionStatus: GraphResolutionKind;
}): ImpactClassificationKind {
  if (params.resolutionStatus === 'AMBIGUOUS') return 'AMBIGUOUS_REVIEW';
  if (params.resolutionStatus === 'CANDIDATE') return 'CANDIDATE_IMPACT';

  const base = params.changeType === 'REMOVE'
    ? params.rule.removeClassification
    : params.rule.modifyClassification;

  if (params.depth > 1 && base === 'DIRECT_DEPENDENCY') {
    return 'INDIRECT_DEPENDENCY';
  }
  return base;
}

export function formatPolicyExplanation(
  template: string,
  sourceDisplayName: string,
  targetDisplayName: string,
): string {
  return template
    .replaceAll('{source}', sourceDisplayName)
    .replaceAll('{target}', targetDisplayName);
}

export function computeTriageBand(params: {
  classification: ImpactClassificationKind;
  isDirect: boolean;
  confidence: number;
  depth: number;
  requiresManualReview: boolean;
}): ImpactTriageBandKind {
  if (
    params.classification === 'AMBIGUOUS_REVIEW' ||
    params.classification === 'CANDIDATE_IMPACT' ||
    params.requiresManualReview
  ) {
    return 'REVIEW';
  }
  if (
    params.isDirect &&
    params.confidence >= 0.85 &&
    (params.classification === 'BREAKING_DEPENDENCY' ||
      params.classification === 'DIRECT_DEPENDENCY' ||
      params.classification === 'CASCADE_CONTAINMENT')
  ) {
    return 'HIGH';
  }
  if (params.confidence >= 0.7 && params.depth <= 2) {
    return 'MEDIUM';
  }
  return 'LOW';
}
