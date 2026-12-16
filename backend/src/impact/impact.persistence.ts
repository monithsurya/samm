import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  parseGraphEdgeCategory,
  parseGraphNodeKind,
  parseGraphRecordStatus,
  parseGraphRelationshipKind,
  parseGraphResolutionStatus,
  parseGraphSource,
  sanitizeGraphMetadata,
} from '../graph/graph.identity.js';
import type {
  GraphSourceHealthKind,
  GraphSourceKind,
} from '../graph/graph.types.js';
import type { ListImpactFindingsQueryDto } from './impact.dto.js';
import type { ImpactGraphReader } from './impact.engine.js';
import { ImpactIntegrationError } from './impact.errors.js';
import type {
  ComputedImpactFinding,
  ImpactAnalysisStatusKind,
  ImpactChangeTypeKind,
  ImpactGraphEdge,
  ImpactGraphNode,
  ImpactJsonObject,
  ImpactSourceCoverage,
  ImpactSourceFreshness,
} from './impact.types.js';

const FINDING_BATCH_SIZE = 200;

const HEALTH_MAP = new Map<string, GraphSourceHealthKind>([
  ['SYNCED', 'SYNCED'],
  ['PARTIAL', 'PARTIAL'],
  ['PENDING', 'PENDING'],
  ['UNAVAILABLE', 'UNAVAILABLE'],
  ['FAILED', 'FAILED'],
]);

function parseHealthStatus(value: string): GraphSourceHealthKind {
  return HEALTH_MAP.get(value) ?? 'UNAVAILABLE';
}

function encodeRankCursor(analysisId: string, sortRank: number): string {
  return Buffer.from(`${analysisId}\0${sortRank}`, 'utf8').toString('base64url');
}

function decodeRankCursor(cursor: string): { analysisId: string; sortRank: number } {
  try {
    if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
      throw new Error('invalid cursor');
    }
    const bytes = Buffer.from(cursor, 'base64url');
    if (bytes.toString('base64url') !== cursor) throw new Error('invalid cursor');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const sep = text.indexOf('\0');
    const analysisId = text.slice(0, sep);
    const rankStr = text.slice(sep + 1);
    if (sep < 1 || !/^[A-Za-z0-9_-]{1,64}$/.test(analysisId) || !/^\d{1,6}$/.test(rankStr)) {
      throw new Error('invalid cursor');
    }
    const sortRank = Number(rankStr);
    if (!Number.isSafeInteger(sortRank) || sortRank < 0) throw new Error('invalid cursor');
    return { analysisId, sortRank };
  } catch {
    throw new ImpactIntegrationError('invalid_impact_request');
  }
}

function mapDbNode(row: {
  id: string;
  scopeId: string;
  nodeType: string;
  source: string;
  repositoryId: string | null;
  projectId: string | null;
  canonicalKey: string;
  displayName: string;
  sourceRevision: string | null;
  status: string;
  lastSeenAt: Date;
}): ImpactGraphNode {
  return {
    id: row.id,
    scopeId: row.scopeId,
    nodeType: parseGraphNodeKind(row.nodeType) ?? 'TYPE',
    source: parseGraphSource(row.source) ?? 'GITHUB',
    repositoryId: row.repositoryId,
    projectId: row.projectId,
    canonicalKey: row.canonicalKey,
    displayName: row.displayName,
    sourceRevision: row.sourceRevision,
    status: parseGraphRecordStatus(row.status) ?? 'ACTIVE',
    lastSeenAt: row.lastSeenAt,
  };
}

function mapDbEdge(row: {
  id: string;
  scopeId: string;
  sourceNodeId: string;
  targetNodeId: string;
  relationshipType: string;
  edgeCategory: string;
  source: string;
  repositoryId: string | null;
  evidenceType: string;
  evidence: Prisma.JsonValue;
  confidence: number;
  resolutionStatus: string;
  status: string;
  sourceRevision: string | null;
}): ImpactGraphEdge {
  return {
    id: row.id,
    scopeId: row.scopeId,
    sourceNodeId: row.sourceNodeId,
    targetNodeId: row.targetNodeId,
    relationshipType: parseGraphRelationshipKind(row.relationshipType) ?? 'REFERENCES',
    edgeCategory: parseGraphEdgeCategory(row.edgeCategory) ?? 'TECHNICAL',
    source: parseGraphSource(row.source) ?? 'GITHUB',
    repositoryId: row.repositoryId,
    evidenceType: row.evidenceType,
    evidence: sanitizeGraphMetadata(row.evidence),
    confidence: row.confidence,
    resolutionStatus: parseGraphResolutionStatus(row.resolutionStatus) ?? 'UNRESOLVED',
    status: parseGraphRecordStatus(row.status) ?? 'ACTIVE',
    sourceRevision: row.sourceRevision,
  };
}

function toJsonValue(value: unknown): Prisma.InputJsonValue {
  const sanitized: unknown = JSON.parse(JSON.stringify(value));
  return sanitized as Prisma.InputJsonValue;
}

function worstStatus(statuses: readonly GraphSourceHealthKind[]): GraphSourceHealthKind | 'NONE' {
  if (statuses.length === 0) return 'NONE';
  if (statuses.includes('FAILED')) return 'FAILED';
  if (statuses.includes('UNAVAILABLE')) return 'UNAVAILABLE';
  if (statuses.includes('PENDING')) return 'PENDING';
  if (statuses.includes('PARTIAL')) return 'PARTIAL';
  return 'SYNCED';
}

export class ImpactPersistence implements ImpactGraphReader {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = prisma;
  }

  async findRootNode(scopeId: string, nodeId: string): Promise<ImpactGraphNode> {
    const row = await this.prisma.graphNode.findFirst({
      where: { id: nodeId, scopeId },
      select: {
        id: true,
        scopeId: true,
        nodeType: true,
        source: true,
        repositoryId: true,
        projectId: true,
        canonicalKey: true,
        displayName: true,
        sourceRevision: true,
        status: true,
        lastSeenAt: true,
      },
    });
    if (!row) throw new ImpactIntegrationError('impact_node_not_found');
    return mapDbNode(row);
  }

  async fetchIncidentEdges(params: {
    scopeId: string;
    frontierNodeIds: readonly string[];
    includeStale: boolean;
    limit: number;
  }): Promise<{ edges: ImpactGraphEdge[]; truncated: boolean }> {
    const allowedStatuses = params.includeStale ? ['ACTIVE', 'STALE'] as const : ['ACTIVE'] as const;
    const rows = await this.prisma.graphEdge.findMany({
      where: {
        scopeId: params.scopeId,
        status: { in: [...allowedStatuses] },
        OR: [
          { sourceNodeId: { in: [...params.frontierNodeIds] } },
          { targetNodeId: { in: [...params.frontierNodeIds] } },
        ],
      },
      orderBy: { id: 'asc' },
      take: params.limit + 1,
      select: {
        id: true,
        scopeId: true,
        sourceNodeId: true,
        targetNodeId: true,
        relationshipType: true,
        edgeCategory: true,
        source: true,
        repositoryId: true,
        evidenceType: true,
        evidence: true,
        confidence: true,
        resolutionStatus: true,
        status: true,
        sourceRevision: true,
      },
    });
    const truncated = rows.length > params.limit;
    const sliced = truncated ? rows.slice(0, params.limit) : rows;
    return {
      edges: sliced.map(mapDbEdge),
      truncated,
    };
  }

  async fetchNodesByIds(params: {
    scopeId: string;
    nodeIds: readonly string[];
    includeStale: boolean;
  }): Promise<ImpactGraphNode[]> {
    if (params.nodeIds.length === 0) return [];
    const allowedStatuses = params.includeStale ? ['ACTIVE', 'STALE'] as const : ['ACTIVE'] as const;
    const rows = await this.prisma.graphNode.findMany({
      where: {
        scopeId: params.scopeId,
        id: { in: [...params.nodeIds] },
        status: { in: [...allowedStatuses] },
      },
      select: {
        id: true,
        scopeId: true,
        nodeType: true,
        source: true,
        repositoryId: true,
        projectId: true,
        canonicalKey: true,
        displayName: true,
        sourceRevision: true,
        status: true,
        lastSeenAt: true,
      },
    });
    return rows.map(mapDbNode);
  }

  async resolveSourceFreshnessBatch(params: {
    scopeId: string;
    nodes: readonly ImpactGraphNode[];
  }): Promise<Map<string, ImpactSourceFreshness>> {
    const syncs = await this.prisma.graphSourceSync.findMany({
      where: { scopeId: params.scopeId },
      select: {
        source: true,
        sourceScopeId: true,
        repositoryId: true,
        projectId: true,
        status: true,
        lastSuccessfulSyncAt: true,
        sourceRevision: true,
      },
    });

    const byRepoId = new Map<string, typeof syncs[number]>();
    const byProjectId = new Map<string, typeof syncs[number]>();
    const byGlobalSource = new Map<string, typeof syncs[number]>();
    for (const sync of syncs) {
      if (sync.repositoryId) byRepoId.set(sync.repositoryId, sync);
      if (sync.projectId) byProjectId.set(sync.projectId, sync);
      byGlobalSource.set(sync.source, sync);
    }

    const result = new Map<string, ImpactSourceFreshness>();
    for (const node of params.nodes) {
      const matched = (node.repositoryId ? byRepoId.get(node.repositoryId) : undefined) ??
        (node.projectId ? byProjectId.get(node.projectId) : undefined) ??
        byGlobalSource.get(node.source);

      result.set(node.id, {
        source: node.source,
        sourceScopeId: matched?.sourceScopeId ?? (
          node.repositoryId ? `repo:${node.repositoryId}` : node.projectId ? `project:${node.projectId}` : 'global'
        ),
        syncStatus: matched ? parseHealthStatus(matched.status) : 'UNKNOWN',
        lastSuccessfulSyncAt: matched?.lastSuccessfulSyncAt?.toISOString() ?? null,
        sourceRevision: matched?.sourceRevision ?? node.sourceRevision,
        nodeStatus: node.status,
      });
    }
    return result;
  }

  async computeSourceCoverage(scopeId: string): Promise<{
    coverage: ImpactSourceCoverage;
    snapshotInfo: ImpactJsonObject;
  }> {
    const [syncs, staleNodeCount, staleEdgeCount, activeNodeCount, activeEdgeCount] = await Promise.all([
      this.prisma.graphSourceSync.findMany({
        where: { scopeId },
        orderBy: [{ source: 'asc' }, { sourceScopeId: 'asc' }],
      }),
      this.prisma.graphNode.count({ where: { scopeId, status: 'STALE' } }),
      this.prisma.graphEdge.count({ where: { scopeId, status: 'STALE' } }),
      this.prisma.graphNode.count({ where: { scopeId, status: 'ACTIVE' } }),
      this.prisma.graphEdge.count({ where: { scopeId, status: 'ACTIVE' } }),
    ]);

    const githubSyncs = syncs.filter((s) => s.source === 'GITHUB');
    const mnemaSyncs = syncs.filter((s) => s.source === 'MNEMA');
    const githubStatus = worstStatus(githubSyncs.map((s) => parseHealthStatus(s.status)));
    const mnemaStatus = worstStatus(mnemaSyncs.map((s) => parseHealthStatus(s.status)));

    const unavailableSources = syncs
      .filter((s) => s.status !== 'SYNCED')
      .map((s) => ({
        source: (parseGraphSource(s.source) ?? 'GITHUB') as GraphSourceKind,
        sourceScopeId: s.sourceScopeId,
        status: parseHealthStatus(s.status),
        errorCategory: s.errorCategory,
      }));

    const limitations: string[] = [];
    if (githubStatus === 'NONE') {
      limitations.push('No GitHub graph synchronization records exist in this scope; technical dependencies may be missing.');
    } else if (githubStatus !== 'SYNCED') {
      limitations.push(`GitHub graph source status is ${githubStatus}; technical code dependencies may be incomplete.`);
    }
    if (mnemaStatus === 'NONE') {
      limitations.push('No Mnema graph synchronization records exist in this scope; organizational context may be missing.');
    } else if (mnemaStatus !== 'SYNCED') {
      limitations.push(`Mnema graph source status is ${mnemaStatus}; organizational document links may be incomplete.`);
    }
    if (staleNodeCount > 0 || staleEdgeCount > 0) {
      limitations.push(`Scope contains ${staleNodeCount} stale nodes and ${staleEdgeCount} stale edges from partial syncs.`);
    }

    const complete = githubStatus === 'SYNCED' && mnemaStatus === 'SYNCED' && staleNodeCount === 0 && staleEdgeCount === 0;
    const partial = !complete;

    return {
      coverage: {
        complete,
        partial,
        githubStatus,
        mnemaStatus,
        unavailableSources,
        staleRecordCount: staleNodeCount + staleEdgeCount,
        limitations,
      },
      snapshotInfo: {
        scopeId,
        activeNodeCount,
        activeEdgeCount,
        staleNodeCount,
        staleEdgeCount,
        githubRevisions: githubSyncs.map((s) => `${s.sourceScopeId}:${s.sourceRevision ?? 'none'}`),
        mnemaRevisions: mnemaSyncs.map((s) => `${s.sourceScopeId}:${s.sourceRevision ?? 'none'}`),
      },
    };
  }

  async createRunningAnalysis(params: {
    scopeId: string;
    rootNode: ImpactGraphNode;
    changeType: ImpactChangeTypeKind;
    rulesetVersion: string;
    maxDepth: number;
    maxNodes: number;
    graphSnapshotInfo: ImpactJsonObject;
    sourceCoverage: ImpactSourceCoverage;
  }) {
    try {
      return await this.prisma.impactAnalysisRun.create({
        data: {
          scopeId: params.scopeId,
          rootNodeId: params.rootNode.id,
          rootNodeCanonicalKey: params.rootNode.canonicalKey,
          rootNodeType: params.rootNode.nodeType,
          rootNodeDisplayName: params.rootNode.displayName,
          rootNodeStatus: params.rootNode.status,
          changeType: params.changeType,
          rulesetVersion: params.rulesetVersion,
          status: 'RUNNING',
          maxDepth: params.maxDepth,
          maxNodes: params.maxNodes,
          graphSnapshotInfo: toJsonValue(params.graphSnapshotInfo),
          sourceCoverage: toJsonValue(params.sourceCoverage),
          summary: {},
        },
      });
    } catch {
      throw new ImpactIntegrationError('impact_persistence_error');
    }
  }

  async completeAnalysis(params: {
    analysisId: string;
    scopeId: string;
    status: ImpactAnalysisStatusKind;
    findings: readonly ComputedImpactFinding[];
    directAffectedCount: number;
    indirectAffectedCount: number;
    manualReviewCount: number;
    ambiguousCount: number;
    staleCount: number;
    truncated: boolean;
    sourceCoverage: ImpactSourceCoverage;
    summary: ImpactJsonObject;
  }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        for (let i = 0; i < params.findings.length; i += FINDING_BATCH_SIZE) {
          const batch = params.findings.slice(i, i + FINDING_BATCH_SIZE);
          await tx.impactFinding.createMany({
            data: batch.map((finding) => ({
              analysisId: params.analysisId,
              scopeId: params.scopeId,
              affectedNodeId: finding.affectedNode.id,
              affectedNodeCanonicalKey: finding.affectedNode.canonicalKey,
              affectedNodeType: finding.affectedNode.nodeType,
              affectedNodeSource: finding.affectedNode.source,
              affectedNodeDisplayName: finding.affectedNode.displayName,
              affectedNodeStatus: finding.affectedNode.status,
              repositoryId: finding.affectedNode.repositoryId,
              projectId: finding.affectedNode.projectId,
              isDirect: finding.isDirect,
              depth: finding.depth,
              classification: finding.classification,
              triageBand: finding.triageBand,
              confidence: finding.confidence,
              requiresManualReview: finding.requiresManualReview,
              hasAmbiguousEdge: finding.hasAmbiguousEdge,
              hasStaleNode: finding.hasStaleNode,
              relationshipPath: toJsonValue(finding.relationshipPath),
              alternatePathCount: finding.alternatePathCount,
              alternatePaths: toJsonValue(finding.alternatePaths),
              explanations: toJsonValue(finding.explanations),
              evidenceRefs: toJsonValue(finding.evidenceRefs),
              sourceFreshness: toJsonValue(finding.sourceFreshness),
              sortRank: finding.sortRank,
            })),
            skipDuplicates: true,
          });
        }

        return tx.impactAnalysisRun.update({
          where: { id_scopeId: { id: params.analysisId, scopeId: params.scopeId } },
          data: {
            status: params.status,
            directAffectedCount: params.directAffectedCount,
            indirectAffectedCount: params.indirectAffectedCount,
            totalFindings: params.findings.length,
            manualReviewCount: params.manualReviewCount,
            ambiguousCount: params.ambiguousCount,
            staleCount: params.staleCount,
            truncated: params.truncated,
            sourceCoverage: toJsonValue(params.sourceCoverage),
            summary: toJsonValue(params.summary),
            completedAt: new Date(),
          },
        });
      });
    } catch {
      throw new ImpactIntegrationError('impact_persistence_error');
    }
  }

  async failAnalysis(analysisId: string, scopeId: string, errorCategory: string): Promise<void> {
    try {
      await this.prisma.impactAnalysisRun.updateMany({
        where: { id: analysisId, scopeId },
        data: {
          status: 'FAILED',
          errorCategory,
          completedAt: new Date(),
        },
      });
    } catch {
      // Preserve original failure category if fallback update cannot persist.
    }
  }

  async getAnalysis(scopeId: string, analysisId: string) {
    const run = await this.prisma.impactAnalysisRun.findUnique({
      where: { id_scopeId: { id: analysisId, scopeId } },
    });
    if (!run) throw new ImpactIntegrationError('impact_analysis_not_found');
    return run;
  }

  async listFindings(query: ListImpactFindingsQueryDto) {
    const run = await this.prisma.impactAnalysisRun.findUnique({
      where: { id_scopeId: { id: query.analysisId, scopeId: query.scopeId } },
      select: { id: true, status: true, scopeId: true, totalFindings: true },
    });
    if (!run) throw new ImpactIntegrationError('impact_analysis_not_found');
    if (run.status === 'FAILED' || run.status === 'RUNNING') {
      throw new ImpactIntegrationError('impact_scope_conflict');
    }

    const cursorPos = query.cursor ? decodeRankCursor(query.cursor) : null;
    if (cursorPos && cursorPos.analysisId !== query.analysisId) {
      throw new ImpactIntegrationError('impact_scope_conflict');
    }

    const rows = await this.prisma.impactFinding.findMany({
      where: {
        analysisId: query.analysisId,
        scopeId: query.scopeId,
        ...(query.isDirect !== undefined ? { isDirect: query.isDirect } : {}),
        ...(query.classification ? { classification: query.classification } : {}),
        ...(query.triageBand ? { triageBand: query.triageBand } : {}),
        ...(query.requiresManualReview !== undefined
          ? { requiresManualReview: query.requiresManualReview }
          : {}),
        ...(cursorPos ? { sortRank: { gt: cursorPos.sortRank } } : {}),
      },
      orderBy: { sortRank: 'asc' },
      take: query.limit + 1,
    });

    const hasMore = rows.length > query.limit;
    const findings = hasMore ? rows.slice(0, query.limit) : rows;
    const last = findings.at(-1);
    return {
      analysisId: run.id,
      scopeId: run.scopeId,
      status: run.status,
      totalFindings: run.totalFindings,
      findings,
      nextCursor: hasMore && last ? encodeRankCursor(run.id, last.sortRank) : null,
    };
  }
}
