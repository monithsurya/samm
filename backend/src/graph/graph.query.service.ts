import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { GraphIntegrationError } from './graph.errors.js';
import { isValidScopeId } from './graph.identity.js';
import type {
  GraphEdgeCategoryKind,
  GraphNodeKind,
  GraphRecordStatusKind,
  GraphRelationshipKind,
  GraphResolutionKind,
  GraphSourceKind,
} from './graph.types.js';

function encodeCursor(scopeId: string, id: string): string {
  return Buffer.from(`${scopeId}\0${id}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { scopeId: string; id: string } {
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
    if (sep < 1 || !isValidScopeId(scopeId) || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new Error('invalid cursor');
    }
    return { scopeId, id };
  } catch {
    throw new GraphIntegrationError('invalid_graph_request');
  }
}

const NODE_SELECT = {
  id: true,
  scopeId: true,
  nodeType: true,
  source: true,
  sourceEntityId: true,
  externalId: true,
  repositoryId: true,
  projectId: true,
  canonicalKey: true,
  displayName: true,
  description: true,
  metadata: true,
  sourceRevision: true,
  status: true,
  firstSeenAt: true,
  lastSeenAt: true,
} satisfies Prisma.GraphNodeSelect;

type SelectedNode = Prisma.GraphNodeGetPayload<{ select: typeof NODE_SELECT }>;

@Injectable()
export class GraphQueryService {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = prisma;
  }

  private async resolveRepositoryInternalId(repositoryRef: string | undefined): Promise<string | undefined> {
    if (repositoryRef === undefined) return undefined;
    if (/^\d{1,19}$/.test(repositoryRef)) {
      const externalId = BigInt(repositoryRef);
      const repo = await this.prisma.gitHubRepository.findUnique({
        where: { externalId },
        select: { id: true },
      });
      if (!repo) throw new GraphIntegrationError('graph_repository_not_found');
      return repo.id;
    }
    const repo = await this.prisma.gitHubRepository.findUnique({
      where: { id: repositoryRef },
      select: { id: true },
    });
    if (!repo) throw new GraphIntegrationError('graph_repository_not_found');
    return repo.id;
  }

  async getSummary(scopeId: string) {
    if (!isValidScopeId(scopeId)) throw new GraphIntegrationError('invalid_graph_request');

    const [nodeSourceGroups, nodeTypeGroups, edgeGroups, sourceSyncs] = await Promise.all([
      this.prisma.graphNode.groupBy({
        by: ['source', 'status'],
        where: { scopeId },
        _count: { _all: true },
      }),
      this.prisma.graphNode.groupBy({
        by: ['nodeType', 'status'],
        where: { scopeId },
        _count: { _all: true },
      }),
      this.prisma.graphEdge.groupBy({
        by: ['relationshipType', 'edgeCategory', 'resolutionStatus', 'status'],
        where: { scopeId },
        _count: { _all: true },
      }),
      this.prisma.graphSourceSync.findMany({
        where: { scopeId },
        orderBy: [{ source: 'asc' }, { sourceScopeId: 'asc' }],
      }),
    ]);

    let activeNodes = 0;
    let staleNodes = 0;
    let deletedNodes = 0;
    const nodesBySource: Record<string, number> = {};
    for (const group of nodeSourceGroups) {
      if (group.status === 'ACTIVE') {
        activeNodes += group._count._all;
        nodesBySource[group.source] = (nodesBySource[group.source] ?? 0) + group._count._all;
      } else if (group.status === 'STALE') {
        staleNodes += group._count._all;
      } else if (group.status === 'DELETED') {
        deletedNodes += group._count._all;
      }
    }

    const nodesByType: Record<string, number> = {};
    for (const group of nodeTypeGroups) {
      if (group.status === 'ACTIVE') {
        nodesByType[group.nodeType] = (nodesByType[group.nodeType] ?? 0) + group._count._all;
      }
    }

    let activeEdges = 0;
    let staleEdges = 0;
    let deletedEdges = 0;
    const edgesByType: Record<string, number> = {};
    const edgesByCategory: Record<string, number> = {};
    const edgesByResolutionStatus: Record<string, number> = {};
    const crossDomain = { resolved: 0, candidate: 0, ambiguous: 0, unresolved: 0 };

    for (const group of edgeGroups) {
      if (group.status === 'ACTIVE') {
        activeEdges += group._count._all;
        edgesByType[group.relationshipType] = (edgesByType[group.relationshipType] ?? 0) + group._count._all;
        edgesByCategory[group.edgeCategory] = (edgesByCategory[group.edgeCategory] ?? 0) + group._count._all;
        edgesByResolutionStatus[group.resolutionStatus] =
          (edgesByResolutionStatus[group.resolutionStatus] ?? 0) + group._count._all;
        if (group.edgeCategory === 'CROSS_DOMAIN') {
          if (group.resolutionStatus === 'RESOLVED') crossDomain.resolved += group._count._all;
          else if (group.resolutionStatus === 'CANDIDATE') crossDomain.candidate += group._count._all;
          else if (group.resolutionStatus === 'AMBIGUOUS') crossDomain.ambiguous += group._count._all;
          else if (group.resolutionStatus === 'UNRESOLVED') crossDomain.unresolved += group._count._all;
        }
      } else if (group.status === 'STALE') {
        staleEdges += group._count._all;
      } else if (group.status === 'DELETED') {
        deletedEdges += group._count._all;
      }
    }

    const githubSyncs = sourceSyncs.filter((sync) => sync.source === 'GITHUB');
    const mnemaSyncs = sourceSyncs.filter((sync) => sync.source === 'MNEMA');
    const complete = githubSyncs.length > 0 &&
      mnemaSyncs.length > 0 &&
      githubSyncs.every((sync) => sync.status === 'SYNCED') &&
      mnemaSyncs.every((sync) => sync.status === 'SYNCED');
    const unavailableSources = sourceSyncs
      .filter((sync) => sync.status === 'UNAVAILABLE' || sync.status === 'FAILED' || sync.status === 'PENDING')
      .map((sync) => ({
        source: sync.source,
        sourceScopeId: sync.sourceScopeId,
        status: sync.status,
        errorCategory: sync.errorCategory,
      }));

    return {
      scopeId,
      complete,
      partial: !complete && (activeNodes > 0 || activeEdges > 0),
      counts: {
        totalNodes: activeNodes + staleNodes + deletedNodes,
        activeNodes,
        staleNodes,
        deletedNodes,
        totalEdges: activeEdges + staleEdges + deletedEdges,
        activeEdges,
        staleEdges,
        deletedEdges,
      },
      nodesBySource,
      nodesByType,
      edgesByType,
      edgesByCategory,
      edgesByResolutionStatus,
      crossDomain,
      unavailableSources,
      sources: sourceSyncs.map((sync) => ({
        source: sync.source,
        sourceScopeId: sync.sourceScopeId,
        repositoryId: sync.repositoryId,
        projectId: sync.projectId,
        status: sync.status,
        lastJobId: sync.lastJobId,
        lastSuccessfulSyncAt: sync.lastSuccessfulSyncAt,
        sourceRevision: sync.sourceRevision,
        processedNodes: sync.processedNodes,
        processedEdges: sync.processedEdges,
        staleNodes: sync.staleNodes,
        staleEdges: sync.staleEdges,
        deletedNodes: sync.deletedNodes,
        deletedEdges: sync.deletedEdges,
        errorCategory: sync.errorCategory,
        errorMessage: sync.errorMessage,
        metadata: sync.metadata,
      })),
    };
  }

  async searchNodes(
    scopeId: string,
    query: {
      q?: string;
      canonicalKey?: string;
      nodeType?: GraphNodeKind;
      source?: GraphSourceKind;
      repositoryRef?: string;
      status?: GraphRecordStatusKind;
      cursor?: string;
      limit: number;
    },
  ) {
    if (!isValidScopeId(scopeId)) throw new GraphIntegrationError('invalid_graph_request');
    const cursorPos = query.cursor ? decodeCursor(query.cursor) : null;
    if (cursorPos && cursorPos.scopeId !== scopeId) {
      throw new GraphIntegrationError('graph_sync_conflict');
    }
    const repositoryId = await this.resolveRepositoryInternalId(query.repositoryRef);
    const status = query.status ?? 'ACTIVE';

    const rows = await this.prisma.graphNode.findMany({
      where: {
        scopeId,
        status,
        ...(query.nodeType ? { nodeType: query.nodeType } : {}),
        ...(query.source ? { source: query.source } : {}),
        ...(repositoryId ? { repositoryId } : {}),
        ...(query.canonicalKey ? { canonicalKey: query.canonicalKey } : {}),
        ...(query.q ? { displayName: { contains: query.q, mode: 'insensitive' } } : {}),
        ...(cursorPos ? { id: { gt: cursorPos.id } } : {}),
      },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
      select: NODE_SELECT,
    });
    const hasMore = rows.length > query.limit;
    const nodes = hasMore ? rows.slice(0, query.limit) : rows;
    const last = nodes.at(-1);
    return {
      scopeId,
      nodes,
      nextCursor: hasMore && last ? encodeCursor(scopeId, last.id) : null,
    };
  }

  async getNode(scopeId: string, nodeId: string) {
    if (!isValidScopeId(scopeId)) throw new GraphIntegrationError('invalid_graph_request');
    const node = await this.prisma.graphNode.findFirst({
      where: { id: nodeId, scopeId },
      select: NODE_SELECT,
    });
    if (!node) throw new GraphIntegrationError('graph_node_not_found');

    const [outgoingCount, incomingCount] = await Promise.all([
      this.prisma.graphEdge.count({ where: { scopeId, sourceNodeId: node.id, status: 'ACTIVE' } }),
      this.prisma.graphEdge.count({ where: { scopeId, targetNodeId: node.id, status: 'ACTIVE' } }),
    ]);

    return {
      node,
      relationshipCounts: {
        outgoing: outgoingCount,
        incoming: incomingCount,
      },
    };
  }

  async getNodeByCanonicalKey(scopeId: string, canonicalKey: string) {
    if (!isValidScopeId(scopeId)) throw new GraphIntegrationError('invalid_graph_request');
    const node = await this.prisma.graphNode.findUnique({
      where: { scopeId_canonicalKey: { scopeId, canonicalKey } },
      select: NODE_SELECT,
    });
    if (!node) throw new GraphIntegrationError('graph_node_not_found');
    return node;
  }

  async getNodeRelationships(
    scopeId: string,
    nodeId: string,
    query: {
      direction: 'in' | 'out' | 'both';
      relationshipType?: GraphRelationshipKind;
      edgeCategory?: GraphEdgeCategoryKind;
      resolutionStatus?: GraphResolutionKind;
      status?: GraphRecordStatusKind;
      cursor?: string;
      limit: number;
    },
  ) {
    if (!isValidScopeId(scopeId)) throw new GraphIntegrationError('invalid_graph_request');
    const node = await this.prisma.graphNode.findFirst({
      where: { id: nodeId, scopeId },
      select: { id: true },
    });
    if (!node) throw new GraphIntegrationError('graph_node_not_found');

    const cursorPos = query.cursor ? decodeCursor(query.cursor) : null;
    if (cursorPos && cursorPos.scopeId !== scopeId) {
      throw new GraphIntegrationError('graph_sync_conflict');
    }
    const directionFilter: Prisma.GraphEdgeWhereInput = query.direction === 'out'
      ? { sourceNodeId: nodeId }
      : query.direction === 'in'
        ? { targetNodeId: nodeId }
        : { OR: [{ sourceNodeId: nodeId }, { targetNodeId: nodeId }] };

    const rows = await this.prisma.graphEdge.findMany({
      where: {
        scopeId,
        status: query.status ?? 'ACTIVE',
        ...directionFilter,
        ...(query.relationshipType ? { relationshipType: query.relationshipType } : {}),
        ...(query.edgeCategory ? { edgeCategory: query.edgeCategory } : {}),
        ...(query.resolutionStatus ? { resolutionStatus: query.resolutionStatus } : {}),
        ...(cursorPos ? { id: { gt: cursorPos.id } } : {}),
      },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
      select: {
        id: true,
        sourceNodeId: true,
        targetNodeId: true,
        relationshipType: true,
        edgeCategory: true,
        source: true,
        repositoryId: true,
        canonicalKey: true,
        evidenceType: true,
        evidence: true,
        confidence: true,
        resolutionStatus: true,
        metadata: true,
        sourceRevision: true,
        status: true,
        sourceNode: {
          select: {
            id: true,
            nodeType: true,
            source: true,
            canonicalKey: true,
            displayName: true,
            repositoryId: true,
            projectId: true,
          },
        },
        targetNode: {
          select: {
            id: true,
            nodeType: true,
            source: true,
            canonicalKey: true,
            displayName: true,
            repositoryId: true,
            projectId: true,
          },
        },
      },
    });
    const hasMore = rows.length > query.limit;
    const relationships = hasMore ? rows.slice(0, query.limit) : rows;
    const last = relationships.at(-1);
    return {
      scopeId,
      nodeId,
      relationships,
      nextCursor: hasMore && last ? encodeCursor(scopeId, last.id) : null,
    };
  }

  async getNeighborhood(
    scopeId: string,
    nodeId: string,
    query: {
      depth: number;
      limit: number;
      edgeCategory?: GraphEdgeCategoryKind;
      relationshipType?: GraphRelationshipKind;
      resolutionStatus?: GraphResolutionKind;
      repositoryRef?: string;
      status?: GraphRecordStatusKind;
    },
  ) {
    if (!isValidScopeId(scopeId)) throw new GraphIntegrationError('invalid_graph_request');
    const root = await this.prisma.graphNode.findFirst({
      where: { id: nodeId, scopeId },
      select: NODE_SELECT,
    });
    if (!root) throw new GraphIntegrationError('graph_node_not_found');

    const repositoryId = await this.resolveRepositoryInternalId(query.repositoryRef);
    const status = query.status ?? 'ACTIVE';
    const nodes = new Map<string, SelectedNode>([[root.id, root]]);
    const edges = new Map<string, {
      id: string;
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
    }>();

    let frontier = [root.id];
    let truncated = false;

    for (let hop = 0; hop < query.depth && frontier.length > 0 && edges.size < query.limit; hop += 1) {
      const remainingEdgeCapacity = Math.max(1, query.limit - edges.size);
      const related = await this.prisma.graphEdge.findMany({
        where: {
          scopeId,
          status,
          ...(query.edgeCategory ? { edgeCategory: query.edgeCategory } : {}),
          ...(query.relationshipType ? { relationshipType: query.relationshipType } : {}),
          ...(query.resolutionStatus ? { resolutionStatus: query.resolutionStatus } : {}),
          ...(repositoryId ? { repositoryId } : {}),
          OR: [{ sourceNodeId: { in: frontier } }, { targetNodeId: { in: frontier } }],
        },
        orderBy: { id: 'asc' },
        take: remainingEdgeCapacity + 1,
        select: {
          id: true,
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
        },
      });
      if (related.length > remainingEdgeCapacity) truncated = true;

      const missingIds = new Set<string>();
      for (const edge of related.slice(0, remainingEdgeCapacity)) {
        edges.set(edge.id, edge);
        if (!nodes.has(edge.sourceNodeId)) missingIds.add(edge.sourceNodeId);
        if (!nodes.has(edge.targetNodeId)) missingIds.add(edge.targetNodeId);
      }

      if (missingIds.size > 0 && nodes.size < query.limit) {
        const fetched = await this.prisma.graphNode.findMany({
          where: {
            scopeId,
            status,
            id: { in: [...missingIds] },
          },
          take: Math.max(1, query.limit - nodes.size),
          select: NODE_SELECT,
        });
        for (const item of fetched) nodes.set(item.id, item);
        if (fetched.length < missingIds.size) truncated = true;
        frontier = fetched.map((item) => item.id);
      } else {
        if (missingIds.size > 0) truncated = true;
        frontier = [];
      }
    }

    return {
      scopeId,
      rootNodeId: root.id,
      depth: query.depth,
      truncated,
      nodes: [...nodes.values()],
      edges: [...edges.values()],
    };
  }

  async searchEdges(
    scopeId: string,
    query: {
      relationshipType?: GraphRelationshipKind;
      edgeCategory?: GraphEdgeCategoryKind;
      source?: GraphSourceKind;
      resolutionStatus?: GraphResolutionKind;
      repositoryRef?: string;
      sourceNodeId?: string;
      targetNodeId?: string;
      minConfidence?: number;
      status?: GraphRecordStatusKind;
      cursor?: string;
      limit: number;
    },
  ) {
    if (!isValidScopeId(scopeId)) throw new GraphIntegrationError('invalid_graph_request');
    const cursorPos = query.cursor ? decodeCursor(query.cursor) : null;
    if (cursorPos && cursorPos.scopeId !== scopeId) {
      throw new GraphIntegrationError('graph_sync_conflict');
    }
    const repositoryId = await this.resolveRepositoryInternalId(query.repositoryRef);

    const rows = await this.prisma.graphEdge.findMany({
      where: {
        scopeId,
        status: query.status ?? 'ACTIVE',
        ...(query.relationshipType ? { relationshipType: query.relationshipType } : {}),
        ...(query.edgeCategory ? { edgeCategory: query.edgeCategory } : {}),
        ...(query.source ? { source: query.source } : {}),
        ...(query.resolutionStatus ? { resolutionStatus: query.resolutionStatus } : {}),
        ...(repositoryId ? { repositoryId } : {}),
        ...(query.sourceNodeId ? { sourceNodeId: query.sourceNodeId } : {}),
        ...(query.targetNodeId ? { targetNodeId: query.targetNodeId } : {}),
        ...(query.minConfidence !== undefined ? { confidence: { gte: query.minConfidence } } : {}),
        ...(cursorPos ? { id: { gt: cursorPos.id } } : {}),
      },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
      select: {
        id: true,
        sourceNodeId: true,
        targetNodeId: true,
        relationshipType: true,
        edgeCategory: true,
        source: true,
        repositoryId: true,
        canonicalKey: true,
        evidenceType: true,
        evidence: true,
        confidence: true,
        resolutionStatus: true,
        metadata: true,
        sourceRevision: true,
        status: true,
        sourceNode: {
          select: { id: true, nodeType: true, source: true, displayName: true, canonicalKey: true },
        },
        targetNode: {
          select: { id: true, nodeType: true, source: true, displayName: true, canonicalKey: true },
        },
      },
    });
    const hasMore = rows.length > query.limit;
    const edges = hasMore ? rows.slice(0, query.limit) : rows;
    const last = edges.at(-1);
    return {
      scopeId,
      edges,
      nextCursor: hasMore && last ? encodeCursor(scopeId, last.id) : null,
    };
  }

  async findBoundedPath(
    scopeId: string,
    query: {
      fromNodeId: string;
      toNodeId: string;
      maxDepth: number;
      limit: number;
      edgeCategory?: GraphEdgeCategoryKind;
      status?: GraphRecordStatusKind;
    },
  ) {
    if (!isValidScopeId(scopeId)) throw new GraphIntegrationError('invalid_graph_request');
    const [fromNode, toNode] = await Promise.all([
      this.prisma.graphNode.findFirst({ where: { id: query.fromNodeId, scopeId }, select: NODE_SELECT }),
      this.prisma.graphNode.findFirst({ where: { id: query.toNodeId, scopeId }, select: NODE_SELECT }),
    ]);
    if (!fromNode || !toNode) throw new GraphIntegrationError('graph_node_not_found');

    if (fromNode.id === toNode.id) {
      return {
        scopeId,
        found: true,
        depth: 0,
        truncated: false,
        nodes: [fromNode],
        edges: [],
      };
    }

    const status = query.status ?? 'ACTIVE';
    const visited = new Set<string>([fromNode.id]);
    const parent = new Map<string, {
      prevNodeId: string;
      edge: {
        id: string;
        sourceNodeId: string;
        targetNodeId: string;
        relationshipType: string;
        edgeCategory: string;
        evidenceType: string;
        confidence: number;
        resolutionStatus: string;
      };
    }>();

    let frontier = [fromNode.id];
    let found = false;
    let truncated = false;
    const maxVisitedNodes = 500;

    for (let depth = 0; depth < query.maxDepth && frontier.length > 0 && !found; depth += 1) {
      const edges = await this.prisma.graphEdge.findMany({
        where: {
          scopeId,
          status,
          ...(query.edgeCategory ? { edgeCategory: query.edgeCategory } : {}),
          OR: [{ sourceNodeId: { in: frontier } }, { targetNodeId: { in: frontier } }],
        },
        orderBy: { id: 'asc' },
        take: query.limit + 1,
        select: {
          id: true,
          sourceNodeId: true,
          targetNodeId: true,
          relationshipType: true,
          edgeCategory: true,
          evidenceType: true,
          confidence: true,
          resolutionStatus: true,
        },
      });
      if (edges.length > query.limit) truncated = true;

      const nextFrontier: string[] = [];
      for (const edge of edges.slice(0, query.limit)) {
        const pairs: Array<[string, string]> = [
          [edge.sourceNodeId, edge.targetNodeId],
          [edge.targetNodeId, edge.sourceNodeId],
        ];
        for (const [u, v] of pairs) {
          if (!visited.has(u) || visited.has(v)) continue;
          if (visited.size >= maxVisitedNodes) {
            truncated = true;
            break;
          }
          visited.add(v);
          parent.set(v, { prevNodeId: u, edge });
          nextFrontier.push(v);
          if (v === toNode.id) {
            found = true;
            break;
          }
        }
        if (found) break;
      }
      frontier = nextFrontier;
    }

    if (!found) {
      return {
        scopeId,
        found: false,
        depth: null,
        truncated,
        nodes: [],
        edges: [],
      };
    }

    const pathNodeIds: string[] = [];
    const pathEdges: Array<{
      id: string;
      sourceNodeId: string;
      targetNodeId: string;
      relationshipType: string;
      edgeCategory: string;
      evidenceType: string;
      confidence: number;
      resolutionStatus: string;
    }> = [];
    let currentId: string | undefined = toNode.id;
    while (currentId) {
      pathNodeIds.push(currentId);
      const step = parent.get(currentId);
      if (!step) break;
      pathEdges.push(step.edge);
      currentId = step.prevNodeId;
    }
    pathNodeIds.reverse();
    pathEdges.reverse();

    const pathNodesRaw = await this.prisma.graphNode.findMany({
      where: { scopeId, id: { in: pathNodeIds } },
      select: NODE_SELECT,
    });
    const nodeMap = new Map(pathNodesRaw.map((node) => [node.id, node]));
    const orderedNodes = pathNodeIds
      .map((id) => nodeMap.get(id))
      .filter((node): node is SelectedNode => node !== undefined);

    return {
      scopeId,
      found: true,
      depth: pathEdges.length,
      truncated,
      nodes: orderedNodes,
      edges: pathEdges,
    };
  }
}
