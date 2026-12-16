import { createHash } from 'node:crypto';
import {
  parseGraphNodeKind,
  parseGraphRecordStatus,
  parseGraphSource,
} from '../graph/graph.identity.js';
import type {
  GraphNodeKind,
  GraphRecordStatusKind,
  GraphSourceKind,
} from '../graph/graph.types.js';
import { IMPACT_RULESET_VERSION } from '../impact/impact.policy.js';
import type {
  ImpactChangeTypeKind,
  ImpactClassificationKind,
  ImpactSourceCoverage,
} from '../impact/impact.types.js';
import { ScenarioIntegrationError } from './scenarios.errors.js';
import type {
  AggregatedScenarioFinding,
  ContributingChangeRef,
  ScenarioChangeEvaluationSnapshot,
  ScenarioChangeTypeKind,
  ScenarioJsonObject,
  ScenarioJsonValue,
  ScenarioSimulationOutput,
  ScenarioUncertaintyItem,
} from './scenarios.types.js';

export interface ScenarioSingleImpactFinding {
  findingId: string;
  affectedNodeId: string;
  affectedNodeCanonicalKey: string;
  affectedNodeType: GraphNodeKind;
  affectedNodeSource: GraphSourceKind;
  affectedNodeDisplayName: string;
  affectedNodeStatus: GraphRecordStatusKind;
  isDirect: boolean;
  depth: number;
  classification: ImpactClassificationKind;
  confidence: number;
  requiresManualReview: boolean;
  hasAmbiguousEdge: boolean;
  hasStaleNode: boolean;
  sourceFreshness: ScenarioJsonValue;
}

export interface ScenarioSingleChangeResult {
  impactAnalysisId: string;
  status: string;
  truncated: boolean;
  counts: {
    directAffected: number;
    indirectAffected: number;
    totalFindings: number;
    requiresManualReview: number;
    ambiguous: number;
    stale: number;
  };
  sourceCoverage: ImpactSourceCoverage;
  findings: ScenarioSingleImpactFinding[];
}

export interface ScenarioImpactEvaluator {
  evaluateSingleChange(params: {
    scopeId: string;
    nodeId: string;
    changeType: ImpactChangeTypeKind;
    maxDepth: number;
    maxNodes: number;
    includeStale: boolean;
    includeCandidateEdges: boolean;
  }): Promise<ScenarioSingleChangeResult>;
}

export function mapScenarioChangeTypeToImpactChangeType(
  changeType: ScenarioChangeTypeKind,
): ImpactChangeTypeKind {
  if (changeType === 'REMOVE' || changeType === 'DISABLE') return 'REMOVE';
  return 'MODIFY';
}

export function computeScenarioGraphFingerprint(params: {
  scopeId: string;
  rulesetVersion: string;
  snapshotInfo: Record<string, unknown>;
  changeNodes: ReadonlyArray<{ nodeId: string; status: string; sourceRevision: string | null }>;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        scopeId: params.scopeId,
        rulesetVersion: params.rulesetVersion,
        snapshotInfo: params.snapshotInfo,
        changeNodes: [...params.changeNodes].sort((a, b) => a.nodeId.localeCompare(b.nodeId)),
      }),
    )
    .digest('hex');
}

export class ScenariosEngine {
  async simulate(params: {
    scopeId: string;
    maxDepth: number;
    maxNodes: number;
    includeStale: boolean;
    includeCandidateEdges: boolean;
    graphFingerprint: string;
    graphSnapshotInfo: ScenarioJsonObject;
    initialCoverage: ImpactSourceCoverage;
    changes: ReadonlyArray<{
      id: string;
      nodeId: string;
      changeType: ScenarioChangeTypeKind;
      description: string | null;
      node: {
        id: string;
        canonicalKey: string;
        nodeType: string;
        displayName: string;
        status: string;
      };
    }>;
    evaluator: ScenarioImpactEvaluator;
    findExistingExplanations: (impactAnalysisIds: readonly string[]) => Promise<Map<string, string>>;
  }): Promise<ScenarioSimulationOutput> {
    const changeEvaluations: Array<{
      change: typeof params.changes[number];
      mappedType: ImpactChangeTypeKind;
      result: ScenarioSingleChangeResult;
    }> = [];

    let latestCoverage = params.initialCoverage;
    const allLimitations = new Set<string>(params.initialCoverage.limitations);
    let anyTruncated = false;

    for (const change of params.changes) {
      const mappedType = mapScenarioChangeTypeToImpactChangeType(change.changeType);
      const result = await params.evaluator.evaluateSingleChange({
        scopeId: params.scopeId,
        nodeId: change.nodeId,
        changeType: mappedType,
        maxDepth: params.maxDepth,
        maxNodes: params.maxNodes,
        includeStale: params.includeStale,
        includeCandidateEdges: params.includeCandidateEdges,
      });

      latestCoverage = result.sourceCoverage;
      for (const line of result.sourceCoverage.limitations) allLimitations.add(line);
      if (result.truncated) anyTruncated = true;

      changeEvaluations.push({ change, mappedType, result });
    }

    const explanationByAnalysisId = await params.findExistingExplanations(
      changeEvaluations.map((entry) => entry.result.impactAnalysisId),
    );

    const changeSnapshots: ScenarioChangeEvaluationSnapshot[] = changeEvaluations.map(
      ({ change, mappedType, result }) => ({
        changeId: change.id,
        nodeId: change.nodeId,
        nodeCanonicalKey: change.node.canonicalKey,
        nodeType: parseGraphNodeKind(change.node.nodeType) ?? 'TYPE',
        nodeDisplayName: change.node.displayName,
        nodeStatus: parseGraphRecordStatus(change.node.status) ?? 'ACTIVE',
        changeType: change.changeType,
        mappedImpactChangeType: mappedType,
        description: change.description,
        impactAnalysisId: result.impactAnalysisId,
        impactAnalysisStatus: result.status,
        existingExplanationId: explanationByAnalysisId.get(result.impactAnalysisId) ?? null,
        directAffectedCount: result.counts.directAffected,
        indirectAffectedCount: result.counts.indirectAffected,
        totalFindings: result.counts.totalFindings,
        manualReviewCount: result.counts.requiresManualReview,
        ambiguousCount: result.counts.ambiguous,
        staleCount: result.counts.stale,
        truncated: result.truncated,
      }),
    );

    const aggregatedMap = new Map<
      string,
      {
        affectedNodeId: string;
        affectedNodeCanonicalKey: string;
        affectedNodeType: GraphNodeKind;
        affectedNodeSource: GraphSourceKind;
        affectedNodeDisplayName: string;
        affectedNodeStatus: GraphRecordStatusKind;
        isDirect: boolean;
        minDepth: number;
        bestConfidence: number;
        minConfidence: number;
        requiresManualReview: boolean;
        hasAmbiguousEdge: boolean;
        hasStaleNode: boolean;
        sourceFreshness: ScenarioJsonValue;
        contributionsByChangeId: Map<string, ContributingChangeRef>;
      }
    >();

    for (const { change, result } of changeEvaluations) {
      for (const finding of result.findings) {
        if (!finding.findingId || !finding.affectedNodeId) {
          throw new ScenarioIntegrationError('scenario_conflict');
        }
        const contribution: ContributingChangeRef = {
          changeId: change.id,
          changeNodeId: change.nodeId,
          changeType: change.changeType,
          impactAnalysisId: result.impactAnalysisId,
          impactFindingId: finding.findingId,
          isDirect: finding.isDirect,
          depth: finding.depth,
          classification: finding.classification,
          confidence: finding.confidence,
          requiresManualReview: finding.requiresManualReview,
          hasAmbiguousEdge: finding.hasAmbiguousEdge,
          hasStaleNode: finding.hasStaleNode,
        };

        const existing = aggregatedMap.get(finding.affectedNodeId);
        if (!existing) {
          aggregatedMap.set(finding.affectedNodeId, {
            affectedNodeId: finding.affectedNodeId,
            affectedNodeCanonicalKey: finding.affectedNodeCanonicalKey,
            affectedNodeType: parseGraphNodeKind(finding.affectedNodeType) ?? 'TYPE',
            affectedNodeSource: parseGraphSource(finding.affectedNodeSource) ?? 'GITHUB',
            affectedNodeDisplayName: finding.affectedNodeDisplayName,
            affectedNodeStatus: parseGraphRecordStatus(finding.affectedNodeStatus) ?? 'ACTIVE',
            isDirect: finding.isDirect,
            minDepth: finding.depth,
            bestConfidence: finding.confidence,
            minConfidence: finding.confidence,
            requiresManualReview: finding.requiresManualReview,
            hasAmbiguousEdge: finding.hasAmbiguousEdge,
            hasStaleNode: finding.hasStaleNode,
            sourceFreshness: finding.sourceFreshness,
            contributionsByChangeId: new Map([[change.id, contribution]]),
          });
        } else {
          existing.isDirect = existing.isDirect || finding.isDirect;
          existing.minDepth = Math.min(existing.minDepth, finding.depth);
          existing.bestConfidence = Math.max(existing.bestConfidence, finding.confidence);
          existing.minConfidence = Math.min(existing.minConfidence, finding.confidence);
          existing.requiresManualReview = existing.requiresManualReview || finding.requiresManualReview;
          existing.hasAmbiguousEdge = existing.hasAmbiguousEdge || finding.hasAmbiguousEdge;
          existing.hasStaleNode = existing.hasStaleNode || finding.hasStaleNode;
          if (!existing.contributionsByChangeId.has(change.id)) {
            existing.contributionsByChangeId.set(change.id, contribution);
          }
        }
      }
    }

    const findings: AggregatedScenarioFinding[] = [...aggregatedMap.values()].map((entry) => {
      const contributions = [...entry.contributionsByChangeId.values()].sort((a, b) =>
        a.changeId.localeCompare(b.changeId),
      );
      return {
        affectedNodeId: entry.affectedNodeId,
        affectedNodeCanonicalKey: entry.affectedNodeCanonicalKey,
        affectedNodeType: entry.affectedNodeType,
        affectedNodeSource: entry.affectedNodeSource,
        affectedNodeDisplayName: entry.affectedNodeDisplayName,
        affectedNodeStatus: entry.affectedNodeStatus,
        isDirect: entry.isDirect,
        minDepth: entry.minDepth,
        isShared: contributions.length > 1,
        contributionCount: contributions.length,
        bestConfidence: entry.bestConfidence,
        minConfidence: entry.minConfidence,
        requiresManualReview: entry.requiresManualReview,
        hasAmbiguousEdge: entry.hasAmbiguousEdge,
        hasStaleNode: entry.hasStaleNode,
        contributingChanges: contributions,
        sourceFreshness: entry.sourceFreshness,
        sortRank: 0,
      };
    });

    findings.sort((a, b) => {
      if (a.isShared !== b.isShared) return a.isShared ? -1 : 1;
      if (a.isDirect !== b.isDirect) return a.isDirect ? -1 : 1;
      if (a.minDepth !== b.minDepth) return a.minDepth - b.minDepth;
      if (a.bestConfidence !== b.bestConfidence) return b.bestConfidence - a.bestConfidence;
      const nameCmp = a.affectedNodeDisplayName.localeCompare(b.affectedNodeDisplayName);
      if (nameCmp !== 0) return nameCmp;
      return a.affectedNodeId.localeCompare(b.affectedNodeId);
    });

    let directImpactCount = 0;
    let downstreamImpactCount = 0;
    let sharedImpactNodeCount = 0;
    let exclusiveImpactNodeCount = 0;
    let manualReviewCount = 0;
    let ambiguousCount = 0;
    let staleCount = 0;

    for (let index = 0; index < findings.length; index += 1) {
      const finding = findings[index];
      if (!finding) continue;
      finding.sortRank = index + 1;
      if (finding.isDirect) directImpactCount += 1;
      else downstreamImpactCount += 1;
      if (finding.isShared) sharedImpactNodeCount += 1;
      else exclusiveImpactNodeCount += 1;
      if (finding.requiresManualReview) manualReviewCount += 1;
      if (finding.hasAmbiguousEdge) ambiguousCount += 1;
      if (finding.hasStaleNode) staleCount += 1;
    }

    const uncertainties: ScenarioUncertaintyItem[] = [];
    if (!latestCoverage.complete) {
      uncertainties.push({
        category: 'incomplete_source_coverage',
        message:
          allLimitations.size > 0
            ? [...allLimitations].join(' ')
            : 'Graph source coverage is incomplete; missing edges do not prove absence of impact.',
        relatedChangeIds: changeSnapshots.map((c) => c.changeId),
        relatedNodeIds: [],
      });
    }
    if (staleCount > 0) {
      uncertainties.push({
        category: 'stale_graph_records',
        message: `${staleCount} affected nodes involve stale graph records from partial synchronization.`,
        relatedChangeIds: [],
        relatedNodeIds: findings.filter((f) => f.hasStaleNode).map((f) => f.affectedNodeId),
      });
    }
    if (ambiguousCount > 0) {
      uncertainties.push({
        category: 'ambiguous_relationships',
        message: `${ambiguousCount} affected nodes include ambiguous relationships requiring manual review.`,
        relatedChangeIds: [],
        relatedNodeIds: findings.filter((f) => f.hasAmbiguousEdge).map((f) => f.affectedNodeId),
      });
    }
    if (anyTruncated) {
      uncertainties.push({
        category: 'traversal_limit_truncated',
        message: 'One or more change evaluations hit traversal limits; additional downstream impacts may exist.',
        relatedChangeIds: changeSnapshots.filter((c) => c.truncated).map((c) => c.changeId),
        relatedNodeIds: [],
      });
    }
    const emptyChanges = changeSnapshots.filter((c) => c.totalFindings === 0);
    if (emptyChanges.length > 0) {
      uncertainties.push({
        category: 'empty_change_impact',
        message: `${emptyChanges.length} proposed change(s) produced zero graph-evidenced findings; absence of graph edges does not guarantee zero real-world impact.`,
        relatedChangeIds: emptyChanges.map((c) => c.changeId),
        relatedNodeIds: [],
      });
    }

    const mergedCoverage: ImpactSourceCoverage = {
      ...latestCoverage,
      limitations: [...allLimitations],
    };

    const status: 'COMPLETED' | 'PARTIAL' =
      !mergedCoverage.complete || anyTruncated ? 'PARTIAL' : 'COMPLETED';

    const summary: ScenarioJsonObject = {
      overlapNote:
        'Shared impact nodes indicate overlapping exposure across multiple proposed changes; this does not prove causal interaction or conflict between those changes.',
      limitations: [...allLimitations],
      reusedPhase6Explanations: changeSnapshots.filter((c) => c.existingExplanationId !== null).length,
    };

    return {
      status,
      rulesetVersion: IMPACT_RULESET_VERSION,
      graphFingerprint: params.graphFingerprint,
      graphSnapshotInfo: params.graphSnapshotInfo,
      sourceCoverage: mergedCoverage,
      changes: changeSnapshots,
      findings,
      uncertainties,
      directImpactCount,
      downstreamImpactCount,
      sharedImpactNodeCount,
      exclusiveImpactNodeCount,
      manualReviewCount,
      ambiguousCount,
      staleCount,
      truncated: anyTruncated,
      summary,
    };
  }
}
