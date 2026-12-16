import {
  classifyFinding,
  computeTriageBand,
  evaluateEdgePolicy,
  formatPolicyExplanation,
} from './impact.policy.js';
import type {
  ComputedImpactFinding,
  EdgeTraversalDirection,
  ImpactChangeTypeKind,
  ImpactClassificationKind,
  ImpactEngineResult,
  ImpactEvidenceRef,
  ImpactGraphEdge,
  ImpactGraphNode,
  ImpactPathStep,
  ImpactPolicyRule,
  ImpactSourceFreshness,
} from './impact.types.js';

const MAX_ALTERNATE_PATHS_PER_NODE = 3;
const MAX_EDGES_PER_LAYER = 2_000;
const MAX_VISITED_EDGES = 5_000;
const FRONTIER_CHUNK_SIZE = 100;

export interface ImpactGraphReader {
  fetchIncidentEdges(params: {
    scopeId: string;
    frontierNodeIds: readonly string[];
    includeStale: boolean;
    limit: number;
  }): Promise<{ edges: ImpactGraphEdge[]; truncated: boolean }>;

  fetchNodesByIds(params: {
    scopeId: string;
    nodeIds: readonly string[];
    includeStale: boolean;
  }): Promise<ImpactGraphNode[]>;

  resolveSourceFreshnessBatch(params: {
    scopeId: string;
    nodes: readonly ImpactGraphNode[];
  }): Promise<Map<string, ImpactSourceFreshness>>;
}

interface FrontierState {
  node: ImpactGraphNode;
  depth: number;
  path: ImpactPathStep[];
  confidence: number;
  previousEdgeType?: ImpactPathStep['relationshipType'];
  previousDirection?: EdgeTraversalDirection;
  continueTraversal: boolean;
}

interface CandidateFindingState {
  node: ImpactGraphNode;
  depth: number;
  bestPath: ImpactPathStep[];
  bestConfidence: number;
  bestRule: ImpactPolicyRule;
  bestClassification: ImpactClassificationKind;
  requiresManualReview: boolean;
  hasAmbiguousEdge: boolean;
  hasStaleNode: boolean;
  continueTraversal: boolean;
  alternatePaths: ImpactPathStep[][];
  alternatePathCount: number;
  evidenceByEdgeId: Map<string, ImpactEvidenceRef>;
}

function pathKey(steps: readonly ImpactPathStep[]): string {
  return steps.map((step) => `${step.edgeId}:${step.direction}`).join('->');
}

function addAlternatePath(state: CandidateFindingState, steps: ImpactPathStep[]): void {
  const bestKey = pathKey(state.bestPath);
  const incomingKey = pathKey(steps);
  if (incomingKey === bestKey) return;
  if (state.alternatePaths.some((existing) => pathKey(existing) === incomingKey)) return;
  state.alternatePathCount += 1;
  if (state.alternatePaths.length < MAX_ALTERNATE_PATHS_PER_NODE) {
    state.alternatePaths.push(steps);
  }
}

function recordEvidence(
  map: Map<string, ImpactEvidenceRef>,
  edge: ImpactGraphEdge,
): void {
  if (map.has(edge.id)) return;
  map.set(edge.id, {
    edgeId: edge.id,
    relationshipType: edge.relationshipType,
    evidenceType: edge.evidenceType,
    confidence: edge.confidence,
    resolutionStatus: edge.resolutionStatus,
    evidence: edge.evidence,
  });
}

function isBetterEqualDepthPath(params: {
  candidateConfidence: number;
  candidateAmbiguous: boolean;
  candidateManualReview: boolean;
  existingConfidence: number;
  existingAmbiguous: boolean;
  existingManualReview: boolean;
}): boolean {
  if (params.existingAmbiguous && !params.candidateAmbiguous) return true;
  if (!params.existingAmbiguous && params.candidateAmbiguous) return false;
  if (params.candidateConfidence !== params.existingConfidence) {
    return params.candidateConfidence > params.existingConfidence;
  }
  if (params.existingManualReview && !params.candidateManualReview) return true;
  return false;
}

export class ImpactEngine {
  async analyze(params: {
    scopeId: string;
    rootNode: ImpactGraphNode;
    changeType: ImpactChangeTypeKind;
    maxDepth: number;
    maxNodes: number;
    includeStale: boolean;
    includeCandidateEdges: boolean;
    reader: ImpactGraphReader;
  }): Promise<ImpactEngineResult> {
    const {
      scopeId,
      rootNode,
      changeType,
      maxDepth,
      maxNodes,
      includeStale,
      includeCandidateEdges,
      reader,
    } = params;

    const limitations: string[] = [];
    if (rootNode.status === 'DELETED') {
      limitations.push('Root node is marked DELETED in the unified graph; no active impact propagation was run.');
      return {
        findings: [],
        directAffectedCount: 0,
        indirectAffectedCount: 0,
        manualReviewCount: 0,
        ambiguousCount: 0,
        staleCount: 0,
        truncated: false,
        visitedEdgeCount: 0,
        skippedNonPropagatingEdges: 0,
        limitations,
      };
    }

    if (rootNode.status === 'STALE') {
      limitations.push('Root node is marked STALE because its latest source synchronization was incomplete.');
    }

    const findingStates = new Map<string, CandidateFindingState>();
    const expandedNodeIds = new Set<string>();
    const nodeCache = new Map<string, ImpactGraphNode>([[rootNode.id, rootNode]]);

    let currentLayer: FrontierState[] = [
      {
        node: rootNode,
        depth: 0,
        path: [],
        confidence: 1.0,
        continueTraversal: true,
      },
    ];

    let truncated = false;
    let visitedEdgeCount = 0;
    let skippedNonPropagatingEdges = 0;

    for (let depth = 0; depth < maxDepth && currentLayer.length > 0; depth += 1) {
      const sortedFrontier = [...currentLayer]
        .filter((item) => item.continueTraversal && !expandedNodeIds.has(item.node.id))
        .sort((a, b) => a.node.id.localeCompare(b.node.id));
      if (sortedFrontier.length === 0) break;

      for (const item of sortedFrontier) expandedNodeIds.add(item.node.id);
      const frontierById = new Map(sortedFrontier.map((item) => [item.node.id, item]));

      const allLayerEdges: ImpactGraphEdge[] = [];
      for (let i = 0; i < sortedFrontier.length; i += FRONTIER_CHUNK_SIZE) {
        const chunkIds = sortedFrontier.slice(i, i + FRONTIER_CHUNK_SIZE).map((item) => item.node.id);
        const remainingBudget = Math.max(1, Math.min(MAX_EDGES_PER_LAYER, MAX_VISITED_EDGES - visitedEdgeCount));
        const fetched = await reader.fetchIncidentEdges({
          scopeId,
          frontierNodeIds: chunkIds,
          includeStale,
          limit: remainingBudget,
        });
        if (fetched.truncated) {
          truncated = true;
          limitations.push(`Traversal edge limit reached at depth ${depth + 1}.`);
        }
        allLayerEdges.push(...fetched.edges);
        visitedEdgeCount += fetched.edges.length;
        if (visitedEdgeCount >= MAX_VISITED_EDGES) {
          truncated = true;
          limitations.push('Maximum visited edge limit reached; remaining paths were truncated.');
          break;
        }
      }

      const uniqueEdgesById = new Map<string, ImpactGraphEdge>();
      for (const edge of allLayerEdges) uniqueEdgesById.set(edge.id, edge);
      const sortedEdges = [...uniqueEdgesById.values()].sort((a, b) => a.id.localeCompare(b.id));

      const neighborIdsToLoad = new Set<string>();
      for (const edge of sortedEdges) {
        if (frontierById.has(edge.sourceNodeId) && !nodeCache.has(edge.targetNodeId)) {
          neighborIdsToLoad.add(edge.targetNodeId);
        }
        if (frontierById.has(edge.targetNodeId) && !nodeCache.has(edge.sourceNodeId)) {
          neighborIdsToLoad.add(edge.sourceNodeId);
        }
      }

      if (neighborIdsToLoad.size > 0) {
        const ids = [...neighborIdsToLoad].sort();
        for (let i = 0; i < ids.length; i += FRONTIER_CHUNK_SIZE) {
          const loaded = await reader.fetchNodesByIds({
            scopeId,
            nodeIds: ids.slice(i, i + FRONTIER_CHUNK_SIZE),
            includeStale,
          });
          for (const node of loaded) nodeCache.set(node.id, node);
        }
      }

      const nextLayerNodeIds = new Set<string>();

      for (const edge of sortedEdges) {
        const candidates: Array<{ frontier: FrontierState; neighborId: string; direction: EdgeTraversalDirection }> = [];
        const asSource = frontierById.get(edge.sourceNodeId);
        if (asSource) {
          candidates.push({ frontier: asSource, neighborId: edge.targetNodeId, direction: 'OUTGOING' });
        }
        const asTarget = frontierById.get(edge.targetNodeId);
        if (asTarget && edge.sourceNodeId !== edge.targetNodeId) {
          candidates.push({ frontier: asTarget, neighborId: edge.sourceNodeId, direction: 'INCOMING' });
        }

        for (const candidate of candidates) {
          const { frontier, neighborId, direction } = candidate;
          if (neighborId === rootNode.id) continue;
          if (frontier.path.some((step) => step.fromNodeId === neighborId || step.toNodeId === neighborId)) {
            continue;
          }
          const neighborNode = nodeCache.get(neighborId);
          if (!neighborNode || neighborNode.status === 'DELETED') continue;
          if (!includeStale && neighborNode.status === 'STALE') continue;

          const evaluation = evaluateEdgePolicy({
            relationshipType: edge.relationshipType,
            edgeCategory: edge.edgeCategory,
            direction,
            resolutionStatus: edge.resolutionStatus,
            fromNodeType: frontier.node.nodeType,
            toNodeType: neighborNode.nodeType,
            isFromRoot: frontier.depth === 0,
            previousEdgeType: frontier.previousEdgeType,
            previousDirection: frontier.previousDirection,
            includeCandidateEdges,
          });

          if (!evaluation.allowed || !evaluation.rule) {
            skippedNonPropagatingEdges += 1;
            continue;
          }

          const sourceNode = edge.sourceNodeId === frontier.node.id ? frontier.node : neighborNode;
          const targetNode = edge.targetNodeId === frontier.node.id ? frontier.node : neighborNode;
          const explanation = formatPolicyExplanation(
            evaluation.rule.explanationTemplate,
            sourceNode.displayName,
            targetNode.displayName,
          );

          const step: ImpactPathStep = {
            edgeId: edge.id,
            relationshipType: edge.relationshipType,
            edgeCategory: edge.edgeCategory,
            direction,
            sourceNodeId: edge.sourceNodeId,
            targetNodeId: edge.targetNodeId,
            fromNodeId: frontier.node.id,
            toNodeId: neighborNode.id,
            confidence: edge.confidence,
            resolutionStatus: edge.resolutionStatus,
            evidenceType: edge.evidenceType,
            explanation,
          };

          const composedPath = [...frontier.path, step];
          const composedConfidence = Math.min(frontier.confidence, edge.confidence);
          const nextDepth = frontier.depth + 1;
          const stepRequiresReview =
            evaluation.requiresManualReview ||
            neighborNode.status === 'STALE' ||
            rootNode.status === 'STALE' ||
            edge.status === 'STALE';

          const existing = findingStates.get(neighborNode.id);
          if (!existing) {
            if (findingStates.size >= maxNodes) {
              truncated = true;
              continue;
            }

            const classification = classifyFinding({
              rule: evaluation.rule,
              changeType,
              depth: nextDepth,
              resolutionStatus: edge.resolutionStatus,
            });
            const evidenceByEdgeId = new Map<string, ImpactEvidenceRef>();
            recordEvidence(evidenceByEdgeId, edge);

            findingStates.set(neighborNode.id, {
              node: neighborNode,
              depth: nextDepth,
              bestPath: composedPath,
              bestConfidence: composedConfidence,
              bestRule: evaluation.rule,
              bestClassification: classification,
              requiresManualReview: stepRequiresReview,
              hasAmbiguousEdge: evaluation.isAmbiguous,
              hasStaleNode: neighborNode.status === 'STALE' || rootNode.status === 'STALE' || edge.status === 'STALE',
              continueTraversal: evaluation.continueTraversal,
              alternatePaths: [],
              alternatePathCount: 0,
              evidenceByEdgeId,
            });
            if (evaluation.continueTraversal) {
              nextLayerNodeIds.add(neighborNode.id);
            }
          } else {
            recordEvidence(existing.evidenceByEdgeId, edge);
            if (evaluation.isAmbiguous) existing.hasAmbiguousEdge = true;
            if (edge.status === 'STALE') existing.hasStaleNode = true;

            if (nextDepth === existing.depth) {
              const shouldReplace = isBetterEqualDepthPath({
                candidateConfidence: composedConfidence,
                candidateAmbiguous: evaluation.isAmbiguous,
                candidateManualReview: stepRequiresReview,
                existingConfidence: existing.bestConfidence,
                existingAmbiguous: existing.hasAmbiguousEdge,
                existingManualReview: existing.requiresManualReview,
              });
              if (shouldReplace) {
                addAlternatePath(existing, existing.bestPath);
                existing.bestPath = composedPath;
                existing.bestConfidence = composedConfidence;
                existing.bestRule = evaluation.rule;
                existing.bestClassification = classifyFinding({
                  rule: evaluation.rule,
                  changeType,
                  depth: nextDepth,
                  resolutionStatus: edge.resolutionStatus,
                });
                existing.requiresManualReview = stepRequiresReview;
                existing.continueTraversal = existing.continueTraversal || evaluation.continueTraversal;
                if (evaluation.continueTraversal && !expandedNodeIds.has(neighborNode.id)) {
                  nextLayerNodeIds.add(neighborNode.id);
                }
              } else {
                addAlternatePath(existing, composedPath);
              }
            } else {
              addAlternatePath(existing, composedPath);
            }
          }
        }
      }

      if (findingStates.size >= maxNodes && nextLayerNodeIds.size > 0) {
        truncated = true;
        limitations.push(`Result set reached maxNodes limit (${maxNodes}); additional indirect impacts may exist.`);
        break;
      }

      const nextLayer: FrontierState[] = [];
      for (const nodeId of [...nextLayerNodeIds].sort()) {
        const state = findingStates.get(nodeId);
        if (!state || !state.continueTraversal || expandedNodeIds.has(nodeId)) continue;
        const lastStep = state.bestPath.at(-1);
        nextLayer.push({
          node: state.node,
          depth: state.depth,
          path: state.bestPath,
          confidence: state.bestConfidence,
          previousEdgeType: lastStep?.relationshipType,
          previousDirection: lastStep?.direction,
          continueTraversal: state.continueTraversal,
        });
      }
      currentLayer = nextLayer;
    }

    const freshnessByNodeId = findingStates.size > 0
      ? await reader.resolveSourceFreshnessBatch({
          scopeId,
          nodes: [...findingStates.values()].map((state) => state.node),
        })
      : new Map<string, ImpactSourceFreshness>();

    const findings: ComputedImpactFinding[] = [...findingStates.values()].map((state) => {
      const isDirect = state.depth === 1;
      const triageBand = computeTriageBand({
        classification: state.bestClassification,
        isDirect,
        confidence: state.bestConfidence,
        depth: state.depth,
        requiresManualReview: state.requiresManualReview,
      });
      const freshness = freshnessByNodeId.get(state.node.id) ?? {
        source: state.node.source,
        sourceScopeId: 'unknown',
        syncStatus: 'UNKNOWN',
        lastSuccessfulSyncAt: null,
        sourceRevision: state.node.sourceRevision,
        nodeStatus: state.node.status,
      };
      const explanations = state.bestPath.map((step) => step.explanation);
      const evidenceRefs = [...state.evidenceByEdgeId.values()].sort((a, b) => a.edgeId.localeCompare(b.edgeId));
      return {
        affectedNode: state.node,
        isDirect,
        depth: state.depth,
        classification: state.bestClassification,
        triageBand,
        confidence: state.bestConfidence,
        requiresManualReview: state.requiresManualReview,
        hasAmbiguousEdge: state.hasAmbiguousEdge,
        hasStaleNode: state.hasStaleNode,
        relationshipPath: state.bestPath,
        alternatePaths: state.alternatePaths,
        alternatePathCount: state.alternatePathCount,
        explanations,
        evidenceRefs,
        sourceFreshness: freshness,
        sortRank: 0,
      };
    });

    findings.sort((a, b) => {
      if (a.isDirect !== b.isDirect) return a.isDirect ? -1 : 1;
      if (a.depth !== b.depth) return a.depth - b.depth;
      if (a.confidence !== b.confidence) return b.confidence - a.confidence;
      const classCmp = a.classification.localeCompare(b.classification);
      if (classCmp !== 0) return classCmp;
      const nameCmp = a.affectedNode.displayName.localeCompare(b.affectedNode.displayName);
      if (nameCmp !== 0) return nameCmp;
      return a.affectedNode.id.localeCompare(b.affectedNode.id);
    });

    let directAffectedCount = 0;
    let indirectAffectedCount = 0;
    let manualReviewCount = 0;
    let ambiguousCount = 0;
    let staleCount = 0;

    for (let index = 0; index < findings.length; index += 1) {
      const finding = findings[index];
      if (!finding) continue;
      finding.sortRank = index + 1;
      if (finding.isDirect) directAffectedCount += 1;
      else indirectAffectedCount += 1;
      if (finding.requiresManualReview) manualReviewCount += 1;
      if (finding.hasAmbiguousEdge) ambiguousCount += 1;
      if (finding.hasStaleNode) staleCount += 1;
    }

    return {
      findings,
      directAffectedCount,
      indirectAffectedCount,
      manualReviewCount,
      ambiguousCount,
      staleCount,
      truncated,
      visitedEdgeCount,
      skippedNonPropagatingEdges,
      limitations: [...new Set(limitations)],
    };
  }
}
