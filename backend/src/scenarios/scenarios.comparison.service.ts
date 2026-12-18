import { Injectable } from '@nestjs/common';
import type { CompareScenariosDto } from './scenarios.dto.js';
import { ScenariosPersistence } from './scenarios.persistence.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface NodeSummary {
  affectedNodeId: string;
  affectedNodeCanonicalKey: string;
  affectedNodeType: string;
  affectedNodeDisplayName: string;
}

@Injectable()
export class ScenariosComparisonService {
  private readonly persistence: ScenariosPersistence;

  constructor(persistence: ScenariosPersistence) {
    this.persistence = persistence;
  }

  async compare(dto: CompareScenariosDto) {
    const records = await this.persistence.loadAnalysesForComparison(dto.scopeId, dto.analysisIds);

    const nodeMetaById = new Map<string, NodeSummary>();
    const analysesByNodeId = new Map<string, Set<string>>();
    const nodeSetsByAnalysis = new Map<string, Set<string>>();

    for (const { analysis, findings } of records) {
      const nodeSet = new Set<string>();
      nodeSetsByAnalysis.set(analysis.id, nodeSet);
      for (const finding of findings) {
        nodeSet.add(finding.affectedNodeId);
        if (!nodeMetaById.has(finding.affectedNodeId)) {
          nodeMetaById.set(finding.affectedNodeId, {
            affectedNodeId: finding.affectedNodeId,
            affectedNodeCanonicalKey: finding.affectedNodeCanonicalKey,
            affectedNodeType: finding.affectedNodeType,
            affectedNodeDisplayName: finding.affectedNodeDisplayName,
          });
        }
        const owners = analysesByNodeId.get(finding.affectedNodeId) ?? new Set<string>();
        owners.add(analysis.id);
        analysesByNodeId.set(finding.affectedNodeId, owners);
      }
    }

    const fingerprints = new Set(records.map(({ analysis }) => analysis.graphFingerprint));
    const rulesetVersions = new Set(records.map(({ analysis }) => analysis.rulesetVersion));
    const identicalGraphSnapshots = fingerprints.size === 1 && rulesetVersions.size === 1;

    const comparabilityWarnings: string[] = [];
    if (fingerprints.size > 1) {
      comparabilityWarnings.push(
        'Compared analyses were executed against different graph snapshots; numerical differences may reflect graph updates rather than scenario differences alone.',
      );
    }
    if (rulesetVersions.size > 1) {
      comparabilityWarnings.push('Compared analyses used different impact policy ruleset versions.');
    }

    let anyIncompleteSource = false;
    const githubStatuses = new Set<string>();
    const mnemaStatuses = new Set<string>();

    const scenarioSummaries = records.map(({ analysis }) => {
      const coverage = isRecord(analysis.sourceCoverage) ? analysis.sourceCoverage : {};
      const complete = coverage['complete'] === true;
      if (!complete) anyIncompleteSource = true;
      if (typeof coverage['githubStatus'] === 'string') githubStatuses.add(coverage['githubStatus']);
      if (typeof coverage['mnemaStatus'] === 'string') mnemaStatuses.add(coverage['mnemaStatus']);

      return {
        analysisId: analysis.id,
        scenarioId: analysis.scenarioId,
        scenarioName: analysis.scenarioNameSnapshot,
        status: analysis.status,
        rulesetVersion: analysis.rulesetVersion,
        graphFingerprint: analysis.graphFingerprint,
        createdAt: analysis.createdAt,
        completedAt: analysis.completedAt,
        counts: {
          proposedChanges: analysis.proposedChangeCount,
          uniqueAffectedNodes: analysis.uniqueAffectedNodeCount,
          directImpacts: analysis.directImpactCount,
          downstreamImpacts: analysis.downstreamImpactCount,
          sharedImpactsWithinScenario: analysis.sharedImpactNodeCount,
          exclusiveImpactsWithinScenario: analysis.exclusiveImpactNodeCount,
          requiresManualReview: analysis.manualReviewCount,
          ambiguous: analysis.ambiguousCount,
          stale: analysis.staleCount,
        },
        truncated: analysis.truncated,
        sourceCoverage: analysis.sourceCoverage,
        uncertainties: analysis.uncertainties,
      };
    });

    if (githubStatuses.size > 1 || mnemaStatuses.size > 1) {
      comparabilityWarnings.push(
        'Source synchronization statuses differ across the compared analyses; verify source freshness before comparing counts.',
      );
    }
    if (anyIncompleteSource) {
      comparabilityWarnings.push(
        'One or more compared analyses had incomplete or unavailable source data; missing impacts do not prove absence of dependencies.',
      );
    }

    const comparabilityStatus = !identicalGraphSnapshots
      ? 'SNAPSHOT_MISMATCH'
      : anyIncompleteSource
        ? 'INCOMPLETE_SOURCES'
        : 'COMPARABLE';

    const totalAnalyses = records.length;
    const sharedAcrossAllAnalyses: NodeSummary[] = [];
    const sharedAcrossMultipleAnalyses: Array<NodeSummary & { analysisIds: string[] }> = [];

    for (const [nodeId, ownerSet] of analysesByNodeId) {
      const meta = nodeMetaById.get(nodeId);
      if (!meta) continue;
      if (ownerSet.size === totalAnalyses) {
        sharedAcrossAllAnalyses.push(meta);
      }
      if (ownerSet.size >= 2) {
        sharedAcrossMultipleAnalyses.push({
          ...meta,
          analysisIds: records
            .map(({ analysis }) => analysis.id)
            .filter((id) => ownerSet.has(id)),
        });
      }
    }

    const sortNodes = <T extends NodeSummary>(items: T[]): T[] =>
      items.sort(
        (a, b) =>
          a.affectedNodeDisplayName.localeCompare(b.affectedNodeDisplayName) ||
          a.affectedNodeId.localeCompare(b.affectedNodeId),
      );

    sortNodes(sharedAcrossAllAnalyses);
    sortNodes(sharedAcrossMultipleAnalyses);

    const exclusiveByAnalysis = records.map(({ analysis }) => {
      const nodeSet = nodeSetsByAnalysis.get(analysis.id) ?? new Set<string>();
      const exclusiveNodes: NodeSummary[] = [];
      for (const nodeId of nodeSet) {
        if ((analysesByNodeId.get(nodeId)?.size ?? 0) === 1) {
          const meta = nodeMetaById.get(nodeId);
          if (meta) exclusiveNodes.push(meta);
        }
      }
      sortNodes(exclusiveNodes);
      return {
        analysisId: analysis.id,
        scenarioId: analysis.scenarioId,
        scenarioName: analysis.scenarioNameSnapshot,
        exclusiveNodeCount: exclusiveNodes.length,
        exclusiveNodes,
      };
    });

    const pairwiseOverlaps: Array<{
      analysisIdA: string;
      analysisIdB: string;
      sharedNodeCount: number;
      jaccardSimilarity: number;
      sharedNodes: NodeSummary[];
    }> = [];

    for (let i = 0; i < records.length; i += 1) {
      for (let j = i + 1; j < records.length; j += 1) {
        const a = records[i]!.analysis;
        const b = records[j]!.analysis;
        const setA = nodeSetsByAnalysis.get(a.id) ?? new Set<string>();
        const setB = nodeSetsByAnalysis.get(b.id) ?? new Set<string>();
        const shared: NodeSummary[] = [];
        for (const nodeId of setA) {
          if (setB.has(nodeId)) {
            const meta = nodeMetaById.get(nodeId);
            if (meta) shared.push(meta);
          }
        }
        sortNodes(shared);
        const unionSize = new Set([...setA, ...setB]).size;
        const jaccardSimilarity = unionSize === 0 ? 1 : Number((shared.length / unionSize).toFixed(4));
        pairwiseOverlaps.push({
          analysisIdA: a.id,
          analysisIdB: b.id,
          sharedNodeCount: shared.length,
          jaccardSimilarity,
          sharedNodes: shared,
        });
      }
    }

    const lowestObservedCountAnalysis = [...scenarioSummaries].sort(
      (a, b) =>
        a.counts.uniqueAffectedNodes - b.counts.uniqueAffectedNodes ||
        a.analysisId.localeCompare(b.analysisId),
    )[0] ?? null;

    return {
      scopeId: dto.scopeId,
      comparability: {
        status: comparabilityStatus,
        identicalGraphSnapshots,
        warnings: comparabilityWarnings,
        lowestObservedExposureAnalysisId: lowestObservedCountAnalysis?.analysisId ?? null,
        interpretationNote:
          'A smaller affected-node count reflects narrower graph-tracked exposure and does not by itself establish business priority or overall risk.',
      },
      analyses: scenarioSummaries,
      sharedAcrossAllAnalyses,
      sharedAcrossMultipleAnalyses,
      exclusiveByAnalysis,
      pairwiseOverlaps,
    };
  }
}
