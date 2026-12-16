import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  parseGraphNodeKind,
  parseGraphRecordStatus,
  parseGraphSource,
} from '../graph/graph.identity.js';
import type { ImpactSourceCoverage } from '../impact/impact.types.js';
import type {
  CreateScenarioDto,
  UpdateScenarioDto,
} from './scenarios.dto.js';
import { ScenarioIntegrationError } from './scenarios.errors.js';
import type {
  AggregatedScenarioFinding,
  ScenarioChangeEvaluationSnapshot,
  ScenarioChangeTypeKind,
  ScenarioJsonObject,
  ScenarioStatusKind,
  ScenarioUncertaintyItem,
} from './scenarios.types.js';

const FINDING_BATCH_SIZE = 200;

function toJsonValue(value: unknown): Prisma.InputJsonValue {
  const cloned: unknown = JSON.parse(JSON.stringify(value));
  return cloned as Prisma.InputJsonValue;
}

function encodeScopeCursor(scopeId: string, id: string): string {
  return Buffer.from(`${scopeId}\0${id}`, 'utf8').toString('base64url');
}

function decodeScopeCursor(cursor: string): { scopeId: string; id: string } {
  try {
    if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
      throw new Error('invalid cursor');
    }
    const bytes = Buffer.from(cursor, 'base64url');
    if (bytes.toString('base64url') !== cursor) throw new Error('invalid cursor');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const sep = text.indexOf('\0');
    const scopeId = text.slice(0, sep);
    const id = text.slice(sep + 1);
    if (sep < 1 || !/^[A-Za-z0-9_-]{1,64}$/.test(scopeId) || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new Error('invalid cursor');
    }
    return { scopeId, id };
  } catch {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
}

export class ScenariosPersistence {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = prisma;
  }

  async createScenario(dto: CreateScenarioDto) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const nodeIds = [...new Set(dto.changes.map((c) => c.nodeId))];
        const existingNodes = await tx.graphNode.findMany({
          where: { scopeId: dto.scopeId, id: { in: nodeIds } },
          select: { id: true, status: true },
        });
        const validIds = new Set(existingNodes.filter((n) => n.status !== 'DELETED').map((n) => n.id));
        if (validIds.size !== nodeIds.length) {
          throw new ScenarioIntegrationError('scenario_node_not_found');
        }

        return tx.scenario.create({
          data: {
            scopeId: dto.scopeId,
            name: dto.name,
            description: dto.description,
            rationale: dto.rationale,
            status: dto.status,
            changes: {
              create: dto.changes.map((change, index) => ({
                scopeId: dto.scopeId,
                nodeId: change.nodeId,
                changeType: change.changeType,
                description: change.description,
                orderIndex: index,
              })),
            },
          },
          include: {
            changes: {
              orderBy: { orderIndex: 'asc' },
              include: {
                node: {
                  select: {
                    id: true,
                    nodeType: true,
                    source: true,
                    canonicalKey: true,
                    displayName: true,
                    status: true,
                  },
                },
              },
            },
          },
        });
      });
    } catch (error) {
      if (error instanceof ScenarioIntegrationError) throw error;
      throw new ScenarioIntegrationError('scenario_persistence_error');
    }
  }

  async listScenarios(params: {
    scopeId: string;
    status?: ScenarioStatusKind;
    q?: string;
    cursor?: string;
    limit: number;
  }) {
    const cursorPos = params.cursor ? decodeScopeCursor(params.cursor) : null;
    if (cursorPos && cursorPos.scopeId !== params.scopeId) {
      throw new ScenarioIntegrationError('scenario_conflict');
    }

    const rows = await this.prisma.scenario.findMany({
      where: {
        scopeId: params.scopeId,
        ...(params.status ? { status: params.status } : {}),
        ...(params.q
          ? {
              OR: [
                { name: { contains: params.q, mode: 'insensitive' } },
                { description: { contains: params.q, mode: 'insensitive' } },
              ],
            }
          : {}),
        ...(cursorPos ? { id: { lt: cursorPos.id } } : {}),
      },
      orderBy: { id: 'desc' },
      take: params.limit + 1,
      include: {
        _count: { select: { changes: true, analyses: true } },
      },
    });

    const hasMore = rows.length > params.limit;
    const scenarios = hasMore ? rows.slice(0, params.limit) : rows;
    const last = scenarios.at(-1);
    return {
      scopeId: params.scopeId,
      scenarios,
      nextCursor: hasMore && last ? encodeScopeCursor(params.scopeId, last.id) : null,
    };
  }

  async getScenario(scopeId: string, scenarioId: string) {
    const scenario = await this.prisma.scenario.findUnique({
      where: { id_scopeId: { id: scenarioId, scopeId } },
      include: {
        changes: {
          orderBy: { orderIndex: 'asc' },
          include: {
            node: {
              select: {
                id: true,
                nodeType: true,
                source: true,
                canonicalKey: true,
                displayName: true,
                status: true,
              },
            },
          },
        },
        analyses: {
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true,
            status: true,
            rulesetVersion: true,
            graphFingerprint: true,
            proposedChangeCount: true,
            uniqueAffectedNodeCount: true,
            directImpactCount: true,
            downstreamImpactCount: true,
            sharedImpactNodeCount: true,
            exclusiveImpactNodeCount: true,
            truncated: true,
            createdAt: true,
            completedAt: true,
          },
        },
      },
    });
    if (!scenario) throw new ScenarioIntegrationError('scenario_not_found');
    return scenario;
  }

  async updateScenario(dto: UpdateScenarioDto) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.scenario.findUnique({
          where: { id_scopeId: { id: dto.scenarioId, scopeId: dto.scopeId } },
          select: { id: true },
        });
        if (!existing) throw new ScenarioIntegrationError('scenario_not_found');

        if (dto.changes !== undefined) {
          const nodeIds = [...new Set(dto.changes.map((c) => c.nodeId))];
          const nodes = await tx.graphNode.findMany({
            where: { scopeId: dto.scopeId, id: { in: nodeIds } },
            select: { id: true, status: true },
          });
          const validIds = new Set(nodes.filter((n) => n.status !== 'DELETED').map((n) => n.id));
          if (validIds.size !== nodeIds.length) {
            throw new ScenarioIntegrationError('scenario_node_not_found');
          }

          await tx.scenarioChange.deleteMany({
            where: { scenarioId: dto.scenarioId, scopeId: dto.scopeId },
          });
          await tx.scenarioChange.createMany({
            data: dto.changes.map((change, index) => ({
              scenarioId: dto.scenarioId,
              scopeId: dto.scopeId,
              nodeId: change.nodeId,
              changeType: change.changeType,
              description: change.description,
              orderIndex: index,
            })),
          });
        }

        return tx.scenario.update({
          where: { id_scopeId: { id: dto.scenarioId, scopeId: dto.scopeId } },
          data: {
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.description !== undefined ? { description: dto.description } : {}),
            ...(dto.rationale !== undefined ? { rationale: dto.rationale } : {}),
            ...(dto.status !== undefined ? { status: dto.status } : {}),
          },
          include: {
            changes: {
              orderBy: { orderIndex: 'asc' },
              include: {
                node: {
                  select: {
                    id: true,
                    nodeType: true,
                    source: true,
                    canonicalKey: true,
                    displayName: true,
                    status: true,
                  },
                },
              },
            },
          },
        });
      });
    } catch (error) {
      if (error instanceof ScenarioIntegrationError) throw error;
      throw new ScenarioIntegrationError('scenario_persistence_error');
    }
  }

  async deleteScenario(scopeId: string, scenarioId: string): Promise<{ deleted: true; scenarioId: string }> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const scenario = await tx.scenario.findUnique({
          where: { id_scopeId: { id: scenarioId, scopeId } },
          select: { id: true },
        });
        if (!scenario) throw new ScenarioIntegrationError('scenario_not_found');

        const analysisCount = await tx.scenarioAnalysis.count({
          where: { scenarioId, scopeId },
        });
        if (analysisCount > 0) {
          throw new ScenarioIntegrationError('scenario_has_immutable_analyses');
        }

        await tx.scenario.delete({
          where: { id_scopeId: { id: scenarioId, scopeId } },
        });
        return { deleted: true, scenarioId };
      });
    } catch (error) {
      if (error instanceof ScenarioIntegrationError) throw error;
      throw new ScenarioIntegrationError('scenario_persistence_error');
    }
  }

  async getScenarioForAnalysis(scopeId: string, scenarioId: string) {
    const scenario = await this.prisma.scenario.findUnique({
      where: { id_scopeId: { id: scenarioId, scopeId } },
      include: {
        changes: {
          orderBy: { orderIndex: 'asc' },
          include: {
            node: {
              select: {
                id: true,
                canonicalKey: true,
                nodeType: true,
                displayName: true,
                status: true,
                sourceRevision: true,
              },
            },
          },
        },
      },
    });
    if (!scenario) throw new ScenarioIntegrationError('scenario_not_found');
    if (scenario.changes.length === 0) {
      throw new ScenarioIntegrationError('invalid_scenario_request');
    }
    return scenario;
  }

  async findExistingExplanationsForImpactRuns(
    scopeId: string,
    impactAnalysisIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (impactAnalysisIds.length === 0) return new Map();
    const rows = await this.prisma.impactExplanation.findMany({
      where: {
        scopeId,
        analysisId: { in: [...impactAnalysisIds] },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, analysisId: true },
    });
    const map = new Map<string, string>();
    for (const row of rows) {
      if (!map.has(row.analysisId)) map.set(row.analysisId, row.id);
    }
    return map;
  }

  async createRunningScenarioAnalysis(params: {
    scenarioId: string;
    scopeId: string;
    scenarioNameSnapshot: string;
    scenarioDescriptionSnapshot: string;
    scenarioRationaleSnapshot: string | null;
    rulesetVersion: string;
    graphFingerprint: string;
    graphSnapshotInfo: ScenarioJsonObject;
    sourceCoverage: ImpactSourceCoverage;
    maxDepth: number;
    maxNodes: number;
    proposedChangeCount: number;
  }) {
    try {
      return await this.prisma.scenarioAnalysis.create({
        data: {
          scenarioId: params.scenarioId,
          scopeId: params.scopeId,
          scenarioNameSnapshot: params.scenarioNameSnapshot,
          scenarioDescriptionSnapshot: params.scenarioDescriptionSnapshot,
          scenarioRationaleSnapshot: params.scenarioRationaleSnapshot,
          status: 'RUNNING',
          rulesetVersion: params.rulesetVersion,
          graphFingerprint: params.graphFingerprint,
          graphSnapshotInfo: toJsonValue(params.graphSnapshotInfo),
          sourceCoverage: toJsonValue(params.sourceCoverage),
          maxDepth: params.maxDepth,
          maxNodes: params.maxNodes,
          proposedChangeCount: params.proposedChangeCount,
          changesSnapshot: [],
          uncertainties: [],
          summary: {},
        },
      });
    } catch {
      throw new ScenarioIntegrationError('scenario_persistence_error');
    }
  }

  async completeScenarioAnalysis(params: {
    analysisId: string;
    scopeId: string;
    status: 'COMPLETED' | 'PARTIAL';
    changes: readonly ScenarioChangeEvaluationSnapshot[];
    findings: readonly AggregatedScenarioFinding[];
    uncertainties: readonly ScenarioUncertaintyItem[];
    directImpactCount: number;
    downstreamImpactCount: number;
    sharedImpactNodeCount: number;
    exclusiveImpactNodeCount: number;
    manualReviewCount: number;
    ambiguousCount: number;
    staleCount: number;
    truncated: boolean;
    sourceCoverage: ImpactSourceCoverage;
    summary: ScenarioJsonObject;
  }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        for (let i = 0; i < params.findings.length; i += FINDING_BATCH_SIZE) {
          const batch = params.findings.slice(i, i + FINDING_BATCH_SIZE);
          await tx.scenarioImpactFinding.createMany({
            data: batch.map((finding) => ({
              scenarioAnalysisId: params.analysisId,
              scopeId: params.scopeId,
              affectedNodeId: finding.affectedNodeId,
              affectedNodeCanonicalKey: finding.affectedNodeCanonicalKey,
              affectedNodeType: finding.affectedNodeType,
              affectedNodeSource: finding.affectedNodeSource,
              affectedNodeDisplayName: finding.affectedNodeDisplayName,
              affectedNodeStatus: finding.affectedNodeStatus,
              isDirect: finding.isDirect,
              minDepth: finding.minDepth,
              isShared: finding.isShared,
              contributionCount: finding.contributionCount,
              bestConfidence: finding.bestConfidence,
              minConfidence: finding.minConfidence,
              requiresManualReview: finding.requiresManualReview,
              hasAmbiguousEdge: finding.hasAmbiguousEdge,
              hasStaleNode: finding.hasStaleNode,
              contributingChanges: toJsonValue(finding.contributingChanges),
              sourceFreshness: toJsonValue(finding.sourceFreshness),
              sortRank: finding.sortRank,
            })),
            skipDuplicates: true,
          });
        }

        return tx.scenarioAnalysis.update({
          where: { id_scopeId: { id: params.analysisId, scopeId: params.scopeId } },
          data: {
            status: params.status,
            uniqueAffectedNodeCount: params.findings.length,
            directImpactCount: params.directImpactCount,
            downstreamImpactCount: params.downstreamImpactCount,
            sharedImpactNodeCount: params.sharedImpactNodeCount,
            exclusiveImpactNodeCount: params.exclusiveImpactNodeCount,
            manualReviewCount: params.manualReviewCount,
            ambiguousCount: params.ambiguousCount,
            staleCount: params.staleCount,
            truncated: params.truncated,
            changesSnapshot: toJsonValue(params.changes),
            uncertainties: toJsonValue(params.uncertainties),
            sourceCoverage: toJsonValue(params.sourceCoverage),
            summary: toJsonValue(params.summary),
            completedAt: new Date(),
          },
        });
      });
    } catch {
      throw new ScenarioIntegrationError('scenario_persistence_error');
    }
  }

  async failScenarioAnalysis(analysisId: string, scopeId: string, errorCategory: string): Promise<void> {
    try {
      await this.prisma.scenarioAnalysis.updateMany({
        where: { id: analysisId, scopeId },
        data: {
          status: 'FAILED',
          errorCategory,
          completedAt: new Date(),
        },
      });
    } catch {
      // Preserve original failure category.
    }
  }

  async getScenarioAnalysis(scopeId: string, scenarioId: string, analysisId: string) {
    const analysis = await this.prisma.scenarioAnalysis.findUnique({
      where: { id_scopeId: { id: analysisId, scopeId } },
    });
    if (!analysis || analysis.scenarioId !== scenarioId) {
      throw new ScenarioIntegrationError('scenario_analysis_not_found');
    }
    const findings = await this.prisma.scenarioImpactFinding.findMany({
      where: { scenarioAnalysisId: analysis.id, scopeId },
      orderBy: { sortRank: 'asc' },
    });
    return { analysis, findings };
  }

  async listScenarioAnalyses(params: {
    scopeId: string;
    scenarioId: string;
    cursor?: string;
    limit: number;
  }) {
    const scenario = await this.prisma.scenario.findUnique({
      where: { id_scopeId: { id: params.scenarioId, scopeId: params.scopeId } },
      select: { id: true },
    });
    if (!scenario) throw new ScenarioIntegrationError('scenario_not_found');

    const cursorPos = params.cursor ? decodeScopeCursor(params.cursor) : null;
    if (cursorPos && cursorPos.scopeId !== params.scopeId) {
      throw new ScenarioIntegrationError('scenario_conflict');
    }

    const rows = await this.prisma.scenarioAnalysis.findMany({
      where: {
        scenarioId: params.scenarioId,
        scopeId: params.scopeId,
        ...(cursorPos ? { id: { lt: cursorPos.id } } : {}),
      },
      orderBy: { id: 'desc' },
      take: params.limit + 1,
    });

    const hasMore = rows.length > params.limit;
    const analyses = hasMore ? rows.slice(0, params.limit) : rows;
    const last = analyses.at(-1);
    return {
      scopeId: params.scopeId,
      scenarioId: params.scenarioId,
      analyses,
      nextCursor: hasMore && last ? encodeScopeCursor(params.scopeId, last.id) : null,
    };
  }

  async loadAnalysesForComparison(scopeId: string, analysisIds: readonly string[]) {
    const analyses = await this.prisma.scenarioAnalysis.findMany({
      where: {
        scopeId,
        id: { in: [...analysisIds] },
      },
    });
    if (analyses.length !== analysisIds.length) {
      throw new ScenarioIntegrationError('scenario_analysis_not_found');
    }

    const incomplete = analyses.find((a) => a.status === 'RUNNING' || a.status === 'FAILED');
    if (incomplete) {
      throw new ScenarioIntegrationError('scenario_analysis_incomplete');
    }

    const findings = await this.prisma.scenarioImpactFinding.findMany({
      where: {
        scopeId,
        scenarioAnalysisId: { in: [...analysisIds] },
      },
      orderBy: { sortRank: 'asc' },
    });

    const findingsByAnalysis = new Map<string, typeof findings>();
    for (const id of analysisIds) findingsByAnalysis.set(id, []);
    for (const finding of findings) {
      const list = findingsByAnalysis.get(finding.scenarioAnalysisId);
      if (list) list.push(finding);
    }

    const byId = new Map(analyses.map((a) => [a.id, a]));
    return analysisIds.map((id) => {
      const analysis = byId.get(id);
      if (!analysis) throw new ScenarioIntegrationError('scenario_analysis_not_found');
      return {
        analysis,
        findings: findingsByAnalysis.get(id) ?? [],
      };
    });
  }

  static normalizeNodeMeta(raw: {
    nodeType: string;
    source: string;
    status: string;
    changeType?: string;
  }) {
    return {
      nodeType: parseGraphNodeKind(raw.nodeType) ?? 'TYPE',
      source: parseGraphSource(raw.source) ?? 'GITHUB',
      status: parseGraphRecordStatus(raw.status) ?? 'ACTIVE',
      changeType: (raw.changeType as ScenarioChangeTypeKind | undefined) ?? 'MODIFY',
    };
  }
}
