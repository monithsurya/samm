import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { GitHubAdminGuard } from '../github/github.admin.guard.ts';
import type { PrismaService } from '../prisma/prisma.service.ts';
import { GraphController } from './graph.controller.ts';
import { GraphIntegrationError } from './graph.errors.ts';
import { GraphQueryService } from './graph.query.service.ts';
import type { GraphSyncService } from './graph.sync.service.ts';

describe('Graph query engine and protected controller APIs (fixture-based)', () => {
  it('enforces GitHubAdminGuard on GraphController and validates all query and body parameters', async () => {
    const guards: unknown = Reflect.getMetadata(GUARDS_METADATA, GraphController);
    assert.ok(Array.isArray(guards) && guards.includes(GitHubAdminGuard));

    const controller = new GraphController(
      {
        startSync: async (args: { sources?: string[] }) => ({
          jobId: 'gsj-1',
          scopeId: 'default',
          status: 'QUEUED',
          currentPhase: 'prepare',
          requestedSources: args.sources ?? ['GITHUB', 'MNEMA'],
          created: true,
          createdAt: new Date(0),
        }),
      } as unknown as GraphSyncService,
      {
        getSummary: async (scopeId: string) => ({ scopeId, complete: false }),
      } as unknown as GraphQueryService,
    );

    const ghSync = await controller.startGitHubSync('k-1', undefined, '123', 'false', undefined);
    assert.deepEqual(ghSync.requestedSources, ['GITHUB']);

    const summary = await controller.getSummary(undefined);
    assert.equal(summary.complete, false);

    assert.throws(
      () => controller.searchNodes('invalid scope!'),
      (error: unknown) => error instanceof GraphIntegrationError && error.category === 'invalid_graph_request',
    );
    assert.throws(
      () => controller.getNodeNeighborhood('gn_1', undefined, '9', '100'),
      (error: unknown) => error instanceof GraphIntegrationError && error.category === 'invalid_graph_request',
    );
    assert.throws(
      () => controller.findPath(undefined, 'gn_1', 'gn_2', '99'),
      (error: unknown) => error instanceof GraphIntegrationError && error.category === 'invalid_graph_request',
    );
    assert.throws(
      () => controller.searchEdges(undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, '1.5'),
      (error: unknown) => error instanceof GraphIntegrationError && error.category === 'invalid_graph_request',
    );
  });

  it('computes honest graph summary completeness and rejects cross-scope cursors', async () => {
    const prisma = {
      graphNode: {
        groupBy: async (args: { by: string[] }) => {
          if (args.by.includes('source')) {
            return [{ source: 'MNEMA', status: 'ACTIVE', _count: { _all: 4 } }];
          }
          return [{ nodeType: 'DOCUMENT', status: 'ACTIVE', _count: { _all: 3 } }];
        },
        findMany: async () => [],
      },
      graphEdge: {
        groupBy: async () => [
          {
            relationshipType: 'DOCUMENTS',
            edgeCategory: 'CROSS_DOMAIN',
            resolutionStatus: 'CANDIDATE',
            status: 'ACTIVE',
            _count: { _all: 2 },
          },
        ],
      },
      graphSourceSync: {
        findMany: async () => [
          {
            source: 'MNEMA',
            sourceScopeId: 'project:p1',
            repositoryId: null,
            projectId: 'p1',
            status: 'SYNCED',
            lastJobId: 'j1',
            lastSuccessfulSyncAt: new Date(0),
            sourceRevision: 'r1',
            processedNodes: 4,
            processedEdges: 3,
            staleNodes: 0,
            staleEdges: 0,
            deletedNodes: 0,
            deletedEdges: 0,
            errorCategory: null,
            errorMessage: null,
            metadata: {},
          },
          {
            source: 'GITHUB',
            sourceScopeId: 'repo:r1',
            repositoryId: 'r1',
            projectId: null,
            status: 'UNAVAILABLE',
            lastJobId: 'j1',
            lastSuccessfulSyncAt: null,
            sourceRevision: null,
            processedNodes: 1,
            processedEdges: 0,
            staleNodes: 0,
            staleEdges: 0,
            deletedNodes: 0,
            deletedEdges: 0,
            errorCategory: 'rate_limited',
            errorMessage: 'rate limited',
            metadata: {},
          },
        ],
      },
    } as unknown as PrismaService;

    const queryService = new GraphQueryService(prisma);
    const summary = await queryService.getSummary('default');
    assert.equal(summary.complete, false);
    assert.equal(summary.partial, true);
    assert.equal(summary.crossDomain.candidate, 2);
    assert.equal(summary.unavailableSources.length, 1);
    assert.equal(summary.unavailableSources[0]?.errorCategory, 'rate_limited');

    const foreignCursor = Buffer.from('other-scope\0gn_1', 'utf8').toString('base64url');
    await assert.rejects(
      queryService.searchNodes('default', { cursor: foreignCursor, limit: 10 }),
      (error: unknown) => error instanceof GraphIntegrationError && error.category === 'graph_sync_conflict',
    );
  });

  it('performs bounded neighborhood traversal and shortest bounded path search scoped to scopeId', async () => {
    const nodeMap = new Map<string, {
      id: string;
      scopeId: string;
      nodeType: string;
      source: string;
      sourceEntityId: string;
      externalId: string | null;
      repositoryId: string | null;
      projectId: string | null;
      canonicalKey: string;
      displayName: string;
      description: string | null;
      metadata: Record<string, unknown>;
      sourceRevision: string | null;
      status: string;
      firstSeenAt: Date;
      lastSeenAt: Date;
    }>([
      ['n1', {
        id: 'n1', scopeId: 'default', nodeType: 'DOCUMENT', source: 'MNEMA',
        sourceEntityId: 'd1', externalId: 'd1', repositoryId: null, projectId: 'p1',
        canonicalKey: 'mnema:document:p1:d1', displayName: 'API Spec', description: null,
        metadata: {}, sourceRevision: 'h1', status: 'ACTIVE', firstSeenAt: new Date(0), lastSeenAt: new Date(0),
      }],
      ['n2', {
        id: 'n2', scopeId: 'default', nodeType: 'SOURCE_FILE', source: 'GITHUB',
        sourceEntityId: 'r1:f1', externalId: 'ce1', repositoryId: 'r1', projectId: null,
        canonicalKey: 'github:code:r1:f1', displayName: 'src/api.ts', description: null,
        metadata: {}, sourceRevision: 'sha1', status: 'ACTIVE', firstSeenAt: new Date(0), lastSeenAt: new Date(0),
      }],
      ['n3', {
        id: 'n3', scopeId: 'default', nodeType: 'API_ENDPOINT', source: 'GITHUB',
        sourceEntityId: 'r1:e1', externalId: 'ce2', repositoryId: 'r1', projectId: null,
        canonicalKey: 'github:code:r1:e1', displayName: 'GET /api', description: null,
        metadata: {}, sourceRevision: 'sha1', status: 'ACTIVE', firstSeenAt: new Date(0), lastSeenAt: new Date(0),
      }],
    ]);

    const edges = [
      {
        id: 'e1',
        sourceNodeId: 'n1',
        targetNodeId: 'n2',
        relationshipType: 'DOCUMENTS',
        edgeCategory: 'CROSS_DOMAIN',
        source: 'CROSS_DOMAIN',
        repositoryId: 'r1',
        evidenceType: 'explicit_file_path',
        evidence: { matchedIdentifier: 'src/api.ts' },
        confidence: 0.85,
        resolutionStatus: 'RESOLVED',
        status: 'ACTIVE',
      },
      {
        id: 'e2',
        sourceNodeId: 'n2',
        targetNodeId: 'n3',
        relationshipType: 'DEFINES',
        edgeCategory: 'TECHNICAL',
        source: 'GITHUB',
        repositoryId: 'r1',
        evidenceType: 'file_symbol_definition',
        evidence: {},
        confidence: 1.0,
        resolutionStatus: 'RESOLVED',
        status: 'ACTIVE',
      },
    ];

    const capturedEdgeWhere: Array<Record<string, unknown>> = [];
    const prisma = {
      graphNode: {
        findFirst: async (args: { where: { id: string; scopeId: string } }) =>
          args.where.scopeId === 'default' ? (nodeMap.get(args.where.id) ?? null) : null,
        findMany: async (args: { where: { id: { in: string[] } } }) =>
          args.where.id.in.map((id) => nodeMap.get(id)).filter((item): item is NonNullable<typeof item> => item !== undefined),
      },
      graphEdge: {
        findMany: async (args: { where: Record<string, unknown> }) => {
          capturedEdgeWhere.push(args.where);
          const or = args.where['OR'] as Array<{ sourceNodeId?: { in: string[] }; targetNodeId?: { in: string[] } }>;
          const frontier = new Set([
            ...(or[0]?.sourceNodeId?.in ?? []),
            ...(or[1]?.targetNodeId?.in ?? []),
          ]);
          return edges.filter((edge) => frontier.has(edge.sourceNodeId) || frontier.has(edge.targetNodeId));
        },
      },
    } as unknown as PrismaService;

    const service = new GraphQueryService(prisma);
    const neighborhood = await service.getNeighborhood('default', 'n1', { depth: 2, limit: 50 });
    assert.equal(neighborhood.nodes.length, 3);
    assert.equal(neighborhood.edges.length, 2);
    assert.equal(capturedEdgeWhere[0]?.['scopeId'], 'default');

    const path = await service.findBoundedPath('default', { fromNodeId: 'n1', toNodeId: 'n3', maxDepth: 4, limit: 50 });
    assert.equal(path.found, true);
    assert.equal(path.depth, 2);
    assert.deepEqual(path.nodes.map((n) => n.id), ['n1', 'n2', 'n3']);
  });
});
