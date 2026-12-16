import { Injectable } from '@nestjs/common';
import {
  parseGraphNodeKind,
  parseGraphRecordStatus,
  parseGraphSource,
} from '../graph/graph.identity.js';
import { ImpactPersistence } from '../impact/impact.persistence.js';
import { IMPACT_RULESET_VERSION } from '../impact/impact.policy.js';
import { ImpactService } from '../impact/impact.service.js';
import type {
  ImpactChangeTypeKind,
  ImpactClassificationKind,
  ImpactSourceCoverage,
} from '../impact/impact.types.js';
import type {
  AnalyzeScenarioDto,
  CreateScenarioDto,
  UpdateScenarioDto,
} from './scenarios.dto.js';
import {
  computeScenarioGraphFingerprint,
  type ScenarioImpactEvaluator,
  type ScenarioSingleChangeResult,
  type ScenarioSingleImpactFinding,
  ScenariosEngine,
} from './scenarios.engine.js';
import { ScenarioIntegrationError } from './scenarios.errors.js';
import { ScenariosPersistence } from './scenarios.persistence.js';
import type {
  ScenarioChangeTypeKind,
  ScenarioJsonValue,
  ScenarioStatusKind,
} from './scenarios.types.js';

function toScenarioChangeType(raw: string): ScenarioChangeTypeKind {
  if (raw === 'REMOVE' || raw === 'DEPRECATE' || raw === 'DISABLE' || raw === 'MODIFY') {
    return raw;
  }
  return 'MODIFY';
}

function isCoverageComplete(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.entries(value).some(([k, v]) => k === 'complete' && v === true);
}

function toJsonValue(value: unknown): ScenarioJsonValue {
  const cloned: unknown = JSON.parse(JSON.stringify(value));
  return cloned as ScenarioJsonValue;
}

@Injectable()
export class ScenariosService {
  private readonly persistence: ScenariosPersistence;
  private readonly impactService: ImpactService;
  private readonly impactPersistence: ImpactPersistence;
  private readonly engine: ScenariosEngine;

  constructor(
    persistence: ScenariosPersistence,
    impactService: ImpactService,
    impactPersistence: ImpactPersistence,
    engine: ScenariosEngine = new ScenariosEngine(),
  ) {
    this.persistence = persistence;
    this.impactService = impactService;
    this.impactPersistence = impactPersistence;
    this.engine = engine;
  }

  async createScenario(dto: CreateScenarioDto) {
    const scenario = await this.persistence.createScenario(dto);
    return this.formatScenarioDetail(scenario, []);
  }

  async listScenarios(params: {
    scopeId: string;
    status?: ScenarioStatusKind;
    q?: string;
    cursor?: string;
    limit: number;
  }) {
    const page = await this.persistence.listScenarios(params);
    return {
      scopeId: page.scopeId,
      scenarios: page.scenarios.map((scenario) => ({
        scenarioId: scenario.id,
        scopeId: scenario.scopeId,
        name: scenario.name,
        description: scenario.description,
        rationale: scenario.rationale,
        status: scenario.status,
        changeCount: scenario._count.changes,
        analysisCount: scenario._count.analyses,
        createdAt: scenario.createdAt,
        updatedAt: scenario.updatedAt,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async getScenario(scopeId: string, scenarioId: string) {
    const scenario = await this.persistence.getScenario(scopeId, scenarioId);
    return this.formatScenarioDetail(scenario, scenario.analyses);
  }

  async updateScenario(dto: UpdateScenarioDto) {
    const updated = await this.persistence.updateScenario(dto);
    return this.formatScenarioDetail(updated, []);
  }

  async deleteScenario(scopeId: string, scenarioId: string) {
    return this.persistence.deleteScenario(scopeId, scenarioId);
  }

  async analyzeScenario(dto: AnalyzeScenarioDto) {
    const scenario = await this.persistence.getScenarioForAnalysis(dto.scopeId, dto.scenarioId);
    const { coverage, snapshotInfo } = await this.impactPersistence.computeSourceCoverage(dto.scopeId);

    const graphFingerprint = computeScenarioGraphFingerprint({
      scopeId: dto.scopeId,
      rulesetVersion: IMPACT_RULESET_VERSION,
      snapshotInfo,
      changeNodes: scenario.changes.map((c) => ({
        nodeId: c.node.id,
        status: c.node.status,
        sourceRevision: c.node.sourceRevision,
      })),
    });

    const running = await this.persistence.createRunningScenarioAnalysis({
      scenarioId: scenario.id,
      scopeId: dto.scopeId,
      scenarioNameSnapshot: scenario.name,
      scenarioDescriptionSnapshot: scenario.description,
      scenarioRationaleSnapshot: scenario.rationale,
      rulesetVersion: IMPACT_RULESET_VERSION,
      graphFingerprint,
      graphSnapshotInfo: snapshotInfo,
      sourceCoverage: coverage,
      maxDepth: dto.maxDepth,
      maxNodes: dto.maxNodes,
      proposedChangeCount: scenario.changes.length,
    });

    try {
      const evaluator: ScenarioImpactEvaluator = {
        evaluateSingleChange: (params) => this.evaluateSingleChange(params),
      };

      const simulation = await this.engine.simulate({
        scopeId: dto.scopeId,
        maxDepth: dto.maxDepth,
        maxNodes: dto.maxNodes,
        includeStale: dto.includeStale,
        includeCandidateEdges: dto.includeCandidateEdges,
        graphFingerprint,
        graphSnapshotInfo: snapshotInfo,
        initialCoverage: coverage,
        changes: scenario.changes.map((change) => ({
          id: change.id,
          nodeId: change.nodeId,
          changeType: toScenarioChangeType(change.changeType),
          description: change.description,
          node: change.node,
        })),
        evaluator,
        findExistingExplanations: (ids) =>
          this.persistence.findExistingExplanationsForImpactRuns(dto.scopeId, ids),
      });

      const completed = await this.persistence.completeScenarioAnalysis({
        analysisId: running.id,
        scopeId: dto.scopeId,
        status: simulation.status,
        changes: simulation.changes,
        findings: simulation.findings,
        uncertainties: simulation.uncertainties,
        directImpactCount: simulation.directImpactCount,
        downstreamImpactCount: simulation.downstreamImpactCount,
        sharedImpactNodeCount: simulation.sharedImpactNodeCount,
        exclusiveImpactNodeCount: simulation.exclusiveImpactNodeCount,
        manualReviewCount: simulation.manualReviewCount,
        ambiguousCount: simulation.ambiguousCount,
        staleCount: simulation.staleCount,
        truncated: simulation.truncated,
        sourceCoverage: simulation.sourceCoverage,
        summary: simulation.summary,
      });

      return this.formatScenarioAnalysisResponse(completed, simulation.findings);
    } catch (error) {
      const category = error instanceof ScenarioIntegrationError
        ? error.category
        : 'scenario_persistence_error';
      await this.persistence.failScenarioAnalysis(running.id, dto.scopeId, category);
      throw error instanceof ScenarioIntegrationError
        ? error
        : new ScenarioIntegrationError('scenario_persistence_error');
    }
  }

  async getScenarioAnalysis(scopeId: string, scenarioId: string, analysisId: string) {
    const { analysis, findings } = await this.persistence.getScenarioAnalysis(
      scopeId,
      scenarioId,
      analysisId,
    );
    return this.formatScenarioAnalysisResponse(
      analysis,
      findings.map((finding) => ({
        affectedNodeId: finding.affectedNodeId,
        affectedNodeCanonicalKey: finding.affectedNodeCanonicalKey,
        affectedNodeType: parseGraphNodeKind(finding.affectedNodeType) ?? 'TYPE',
        affectedNodeSource: parseGraphSource(finding.affectedNodeSource) ?? 'GITHUB',
        affectedNodeDisplayName: finding.affectedNodeDisplayName,
        affectedNodeStatus: parseGraphRecordStatus(finding.affectedNodeStatus) ?? 'ACTIVE',
        isDirect: finding.isDirect,
        minDepth: finding.minDepth,
        isShared: finding.isShared,
        contributionCount: finding.contributionCount,
        bestConfidence: finding.bestConfidence,
        minConfidence: finding.minConfidence,
        requiresManualReview: finding.requiresManualReview,
        hasAmbiguousEdge: finding.hasAmbiguousEdge,
        hasStaleNode: finding.hasStaleNode,
        contributingChanges: finding.contributingChanges,
        sourceFreshness: toJsonValue(finding.sourceFreshness),
        sortRank: finding.sortRank,
      })),
    );
  }

  async listScenarioAnalyses(params: {
    scopeId: string;
    scenarioId: string;
    cursor?: string;
    limit: number;
  }) {
    const page = await this.persistence.listScenarioAnalyses(params);
    return {
      scopeId: page.scopeId,
      scenarioId: page.scenarioId,
      analyses: page.analyses.map((analysis) => ({
        analysisId: analysis.id,
        scenarioId: analysis.scenarioId,
        status: analysis.status,
        rulesetVersion: analysis.rulesetVersion,
        graphFingerprint: analysis.graphFingerprint,
        summary: {
          proposedChangeCount: analysis.proposedChangeCount,
          uniqueAffectedNodeCount: analysis.uniqueAffectedNodeCount,
          directImpactCount: analysis.directImpactCount,
          downstreamImpactCount: analysis.downstreamImpactCount,
          sharedImpactNodeCount: analysis.sharedImpactNodeCount,
          exclusiveImpactNodeCount: analysis.exclusiveImpactNodeCount,
          manualReviewCount: analysis.manualReviewCount,
          ambiguousCount: analysis.ambiguousCount,
          staleCount: analysis.staleCount,
          truncated: analysis.truncated,
        },
        createdAt: analysis.createdAt,
        completedAt: analysis.completedAt,
      })),
      nextCursor: page.nextCursor,
    };
  }

  private async evaluateSingleChange(params: {
    scopeId: string;
    nodeId: string;
    changeType: ImpactChangeTypeKind;
    maxDepth: number;
    maxNodes: number;
    includeStale: boolean;
    includeCandidateEdges: boolean;
  }): Promise<ScenarioSingleChangeResult> {
    const analysis = await this.impactService.analyze(params);
    const findings: ScenarioSingleImpactFinding[] = [];
    let cursor: string | undefined;

    while (true) {
      const page = await this.impactService.listFindings({
        scopeId: params.scopeId,
        analysisId: analysis.analysisId,
        cursor,
        limit: Math.min(500, params.maxNodes),
      });
      for (const finding of page.findings) {
        findings.push({
          findingId: finding.findingId,
          affectedNodeId: finding.affectedNodeId,
          affectedNodeCanonicalKey: finding.affectedNodeCanonicalKey,
          affectedNodeType: parseGraphNodeKind(finding.affectedNodeType) ?? 'TYPE',
          affectedNodeSource: parseGraphSource(finding.affectedNodeSource) ?? 'GITHUB',
          affectedNodeDisplayName: finding.affectedNodeDisplayName,
          affectedNodeStatus: parseGraphRecordStatus(finding.affectedNodeStatus) ?? 'ACTIVE',
          isDirect: finding.isDirect,
          depth: finding.depth,
          classification: finding.classification as ImpactClassificationKind,
          confidence: finding.confidence,
          requiresManualReview: finding.requiresManualReview,
          hasAmbiguousEdge: finding.hasAmbiguousEdge,
          hasStaleNode: finding.hasStaleNode,
          sourceFreshness: toJsonValue(finding.sourceFreshness),
        });
      }
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }

    return {
      impactAnalysisId: analysis.analysisId,
      status: analysis.status,
      truncated: analysis.limits.truncated,
      counts: analysis.counts,
      sourceCoverage: analysis.sourceCoverage as ImpactSourceCoverage,
      findings,
    };
  }

  private formatScenarioDetail(
    scenario: {
      id: string;
      scopeId: string;
      name: string;
      description: string;
      rationale: string | null;
      status: string;
      createdAt: Date;
      updatedAt: Date;
      changes: Array<{
        id: string;
        nodeId: string;
        changeType: string;
        description: string | null;
        orderIndex: number;
        node: {
          id: string;
          nodeType: string;
          source: string;
          canonicalKey: string;
          displayName: string;
          status: string;
        };
      }>;
    },
    recentAnalyses: Array<{
      id: string;
      status: string;
      rulesetVersion: string;
      graphFingerprint: string;
      proposedChangeCount: number;
      uniqueAffectedNodeCount: number;
      directImpactCount: number;
      downstreamImpactCount: number;
      sharedImpactNodeCount: number;
      exclusiveImpactNodeCount: number;
      truncated: boolean;
      createdAt: Date;
      completedAt: Date | null;
    }>,
  ) {
    return {
      scenarioId: scenario.id,
      scopeId: scenario.scopeId,
      name: scenario.name,
      description: scenario.description,
      rationale: scenario.rationale,
      status: scenario.status,
      createdAt: scenario.createdAt,
      updatedAt: scenario.updatedAt,
      changes: scenario.changes.map((change) => ({
        changeId: change.id,
        nodeId: change.nodeId,
        changeType: change.changeType,
        description: change.description,
        orderIndex: change.orderIndex,
        node: change.node,
      })),
      recentAnalyses: recentAnalyses.map((analysis) => ({
        analysisId: analysis.id,
        status: analysis.status,
        rulesetVersion: analysis.rulesetVersion,
        graphFingerprint: analysis.graphFingerprint,
        proposedChangeCount: analysis.proposedChangeCount,
        uniqueAffectedNodeCount: analysis.uniqueAffectedNodeCount,
        directImpactCount: analysis.directImpactCount,
        downstreamImpactCount: analysis.downstreamImpactCount,
        sharedImpactNodeCount: analysis.sharedImpactNodeCount,
        exclusiveImpactNodeCount: analysis.exclusiveImpactNodeCount,
        truncated: analysis.truncated,
        createdAt: analysis.createdAt,
        completedAt: analysis.completedAt,
      })),
    };
  }

  private formatScenarioAnalysisResponse(
    analysis: {
      id: string;
      scenarioId: string;
      scopeId: string;
      scenarioNameSnapshot: string;
      scenarioDescriptionSnapshot: string;
      scenarioRationaleSnapshot: string | null;
      status: string;
      rulesetVersion: string;
      graphFingerprint: string;
      graphSnapshotInfo: unknown;
      sourceCoverage: unknown;
      maxDepth: number;
      maxNodes: number;
      proposedChangeCount: number;
      uniqueAffectedNodeCount: number;
      directImpactCount: number;
      downstreamImpactCount: number;
      sharedImpactNodeCount: number;
      exclusiveImpactNodeCount: number;
      manualReviewCount: number;
      ambiguousCount: number;
      staleCount: number;
      truncated: boolean;
      changesSnapshot: unknown;
      uncertainties: unknown;
      summary: unknown;
      errorCategory: string | null;
      createdAt: Date;
      completedAt: Date | null;
    },
    findings: ReadonlyArray<{
      affectedNodeId: string;
      affectedNodeCanonicalKey: string;
      affectedNodeType: string;
      affectedNodeSource: string;
      affectedNodeDisplayName: string;
      affectedNodeStatus: string;
      isDirect: boolean;
      minDepth: number;
      isShared: boolean;
      contributionCount: number;
      bestConfidence: number;
      minConfidence: number;
      requiresManualReview: boolean;
      hasAmbiguousEdge: boolean;
      hasStaleNode: boolean;
      contributingChanges: unknown;
      sourceFreshness: unknown;
      sortRank: number;
    }>,
  ) {
    const sharedImpacts = findings.filter((f) => f.isShared);
    const exclusiveImpacts = findings.filter((f) => !f.isShared);
    const completeness = isCoverageComplete(analysis.sourceCoverage) ? 'complete' : 'partial';

    return {
      scenarioId: analysis.scenarioId,
      analysisId: analysis.id,
      scopeId: analysis.scopeId,
      status: analysis.status,
      rulesetVersion: analysis.rulesetVersion,
      scenarioSnapshot: {
        name: analysis.scenarioNameSnapshot,
        description: analysis.scenarioDescriptionSnapshot,
        rationale: analysis.scenarioRationaleSnapshot,
      },
      limits: {
        maxDepth: analysis.maxDepth,
        maxNodes: analysis.maxNodes,
        truncated: analysis.truncated,
      },
      summary: {
        proposedChangeCount: analysis.proposedChangeCount,
        uniqueAffectedNodeCount: analysis.uniqueAffectedNodeCount,
        directImpactCount: analysis.directImpactCount,
        downstreamImpactCount: analysis.downstreamImpactCount,
        sharedImpactNodeCount: analysis.sharedImpactNodeCount,
        exclusiveImpactNodeCount: analysis.exclusiveImpactNodeCount,
        manualReviewCount: analysis.manualReviewCount,
        ambiguousCount: analysis.ambiguousCount,
        staleCount: analysis.staleCount,
        details: analysis.summary,
      },
      changes: analysis.changesSnapshot,
      sharedImpacts,
      exclusiveImpacts,
      findings,
      uncertainties: analysis.uncertainties,
      sourceSnapshot: {
        graphFingerprint: analysis.graphFingerprint,
        completeness,
        graphSnapshotInfo: analysis.graphSnapshotInfo,
        sourceCoverage: analysis.sourceCoverage,
      },
      errorCategory: analysis.errorCategory,
      createdAt: analysis.createdAt,
      completedAt: analysis.completedAt,
    };
  }
}
