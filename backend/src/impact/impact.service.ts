import { Injectable } from '@nestjs/common';
import type { AnalyzeImpactDto, ListImpactFindingsQueryDto } from './impact.dto.js';
import { ImpactEngine } from './impact.engine.js';
import { ImpactIntegrationError } from './impact.errors.js';
import { ImpactPersistence } from './impact.persistence.js';
import { IMPACT_RULESET_VERSION, listPolicyRules } from './impact.policy.js';
import type { ImpactAnalysisStatusKind, ImpactJsonObject } from './impact.types.js';

@Injectable()
export class ImpactService {
  private readonly persistence: ImpactPersistence;
  private readonly engine: ImpactEngine;

  constructor(
    persistence: ImpactPersistence,
    engine: ImpactEngine = new ImpactEngine(),
  ) {
    this.persistence = persistence;
    this.engine = engine;
  }

  async analyze(dto: AnalyzeImpactDto) {
    const rootNode = await this.persistence.findRootNode(dto.scopeId, dto.nodeId);
    const { coverage, snapshotInfo } = await this.persistence.computeSourceCoverage(dto.scopeId);

    const run = await this.persistence.createRunningAnalysis({
      scopeId: dto.scopeId,
      rootNode,
      changeType: dto.changeType,
      rulesetVersion: IMPACT_RULESET_VERSION,
      maxDepth: dto.maxDepth,
      maxNodes: dto.maxNodes,
      graphSnapshotInfo: snapshotInfo,
      sourceCoverage: coverage,
    });

    try {
      const result = await this.engine.analyze({
        scopeId: dto.scopeId,
        rootNode,
        changeType: dto.changeType,
        maxDepth: dto.maxDepth,
        maxNodes: dto.maxNodes,
        includeStale: dto.includeStale,
        includeCandidateEdges: dto.includeCandidateEdges,
        reader: this.persistence,
      });

      const allLimitations = [...new Set([...coverage.limitations, ...result.limitations])];
      const updatedCoverage = {
        ...coverage,
        limitations: allLimitations,
      };

      const countsByClassification: Record<string, number> = {};
      const countsByTriageBand: Record<string, number> = {};
      const countsByNodeType: Record<string, number> = {};
      const countsBySource: Record<string, number> = {};

      for (const finding of result.findings) {
        countsByClassification[finding.classification] =
          (countsByClassification[finding.classification] ?? 0) + 1;
        countsByTriageBand[finding.triageBand] =
          (countsByTriageBand[finding.triageBand] ?? 0) + 1;
        countsByNodeType[finding.affectedNode.nodeType] =
          (countsByNodeType[finding.affectedNode.nodeType] ?? 0) + 1;
        countsBySource[finding.affectedNode.source] =
          (countsBySource[finding.affectedNode.source] ?? 0) + 1;
      }

      const finalStatus: ImpactAnalysisStatusKind =
        !updatedCoverage.complete || result.truncated ? 'PARTIAL' : 'COMPLETED';

      const summary: ImpactJsonObject = {
        countsByClassification,
        countsByTriageBand,
        countsByNodeType,
        countsBySource,
        visitedEdgeCount: result.visitedEdgeCount,
        skippedNonPropagatingEdges: result.skippedNonPropagatingEdges,
        confidenceRule: 'minimum_edge_confidence_along_path',
        triageNote: 'Triage bands are deterministic graph-derived classifications, not measured business risk.',
        limitations: allLimitations,
      };

      const completed = await this.persistence.completeAnalysis({
        analysisId: run.id,
        scopeId: dto.scopeId,
        status: finalStatus,
        findings: result.findings,
        directAffectedCount: result.directAffectedCount,
        indirectAffectedCount: result.indirectAffectedCount,
        manualReviewCount: result.manualReviewCount,
        ambiguousCount: result.ambiguousCount,
        staleCount: result.staleCount,
        truncated: result.truncated,
        sourceCoverage: updatedCoverage,
        summary,
      });

      return this.formatAnalysisResponse(completed);
    } catch (error) {
      const category = error instanceof ImpactIntegrationError
        ? error.category
        : 'impact_persistence_error';
      await this.persistence.failAnalysis(run.id, dto.scopeId, category);
      throw error instanceof ImpactIntegrationError
        ? error
        : new ImpactIntegrationError('impact_persistence_error');
    }
  }

  async getAnalysis(scopeId: string, analysisId: string) {
    const run = await this.persistence.getAnalysis(scopeId, analysisId);
    return this.formatAnalysisResponse(run);
  }

  async listFindings(query: ListImpactFindingsQueryDto) {
    const page = await this.persistence.listFindings(query);
    return {
      analysisId: page.analysisId,
      scopeId: page.scopeId,
      status: page.status,
      totalFindings: page.totalFindings,
      findings: page.findings.map((finding) => ({
        findingId: finding.id,
        affectedNodeId: finding.affectedNodeId,
        affectedNodeCanonicalKey: finding.affectedNodeCanonicalKey,
        affectedNodeType: finding.affectedNodeType,
        affectedNodeSource: finding.affectedNodeSource,
        affectedNodeDisplayName: finding.affectedNodeDisplayName,
        affectedNodeStatus: finding.affectedNodeStatus,
        repositoryId: finding.repositoryId,
        projectId: finding.projectId,
        isDirect: finding.isDirect,
        depth: finding.depth,
        classification: finding.classification,
        triageBand: finding.triageBand,
        confidence: finding.confidence,
        requiresManualReview: finding.requiresManualReview,
        hasAmbiguousEdge: finding.hasAmbiguousEdge,
        hasStaleNode: finding.hasStaleNode,
        relationshipPath: finding.relationshipPath,
        alternatePathCount: finding.alternatePathCount,
        alternatePaths: finding.alternatePaths,
        explanations: finding.explanations,
        evidenceRefs: finding.evidenceRefs,
        sourceFreshness: finding.sourceFreshness,
        sortRank: finding.sortRank,
      })),
      nextCursor: page.nextCursor,
    };
  }

  getPolicy() {
    return {
      rulesetVersion: IMPACT_RULESET_VERSION,
      confidenceComposition: 'minimum_edge_confidence_along_path',
      rules: listPolicyRules(),
    };
  }

  private formatAnalysisResponse(run: {
    id: string;
    scopeId: string;
    rootNodeId: string;
    rootNodeCanonicalKey: string;
    rootNodeType: string;
    rootNodeDisplayName: string;
    rootNodeStatus: string;
    changeType: string;
    rulesetVersion: string;
    status: string;
    maxDepth: number;
    maxNodes: number;
    directAffectedCount: number;
    indirectAffectedCount: number;
    totalFindings: number;
    manualReviewCount: number;
    ambiguousCount: number;
    staleCount: number;
    truncated: boolean;
    graphSnapshotInfo: unknown;
    sourceCoverage: unknown;
    summary: unknown;
    errorCategory: string | null;
    createdAt: Date;
    completedAt: Date | null;
  }) {
    return {
      analysisId: run.id,
      scopeId: run.scopeId,
      status: run.status,
      changeType: run.changeType,
      rulesetVersion: run.rulesetVersion,
      rootNode: {
        nodeId: run.rootNodeId,
        canonicalKey: run.rootNodeCanonicalKey,
        nodeType: run.rootNodeType,
        displayName: run.rootNodeDisplayName,
        status: run.rootNodeStatus,
      },
      limits: {
        maxDepth: run.maxDepth,
        maxNodes: run.maxNodes,
        truncated: run.truncated,
      },
      counts: {
        directAffected: run.directAffectedCount,
        indirectAffected: run.indirectAffectedCount,
        totalFindings: run.totalFindings,
        requiresManualReview: run.manualReviewCount,
        ambiguous: run.ambiguousCount,
        stale: run.staleCount,
      },
      sourceCoverage: run.sourceCoverage,
      graphSnapshotInfo: run.graphSnapshotInfo,
      summary: run.summary,
      errorCategory: run.errorCategory,
      createdAt: run.createdAt,
      completedAt: run.completedAt,
    };
  }
}
