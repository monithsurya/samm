import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { GitHubAdminGuard } from '../github/github.admin.guard.js';
import { GraphIntegrationError } from './graph.errors.js';
import { GraphExceptionFilter } from './graph.exception-filter.js';
import {
  DEFAULT_GRAPH_SCOPE,
  isValidScopeId,
  parseGraphEdgeCategory,
  parseGraphNodeKind,
  parseGraphRecordStatus,
  parseGraphRelationshipKind,
  parseGraphResolutionStatus,
  parseGraphSource,
} from './graph.identity.js';
import { GraphQueryService } from './graph.query.service.js';
import { GraphSyncService } from './graph.sync.service.js';
import type {
  GraphEdgeCategoryKind,
  GraphNodeKind,
  GraphRecordStatusKind,
  GraphRelationshipKind,
  GraphResolutionKind,
  GraphSourceKind,
  GraphSyncSource,
} from './graph.types.js';

function parseScope(raw: string | string[] | undefined): string {
  if (raw === undefined) return DEFAULT_GRAPH_SCOPE;
  if (typeof raw !== 'string' || !isValidScopeId(raw)) {
    throw new GraphIntegrationError('invalid_graph_request');
  }
  return raw;
}

function parseId(raw: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new GraphIntegrationError('invalid_graph_request');
  }
  return raw;
}

function parseCursor(raw: string | string[] | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw new GraphIntegrationError('invalid_graph_request');
  }
  return raw;
}

function parseBoundedInt(
  raw: string | string[] | undefined,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (raw === undefined) return defaultValue;
  if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw)) {
    throw new GraphIntegrationError('invalid_graph_request');
  }
  const value = Number(raw);
  if (value < min || value > max) throw new GraphIntegrationError('invalid_graph_request');
  return value;
}

function parseBooleanFlag(raw: string | string[] | undefined): boolean {
  if (raw === undefined || raw === 'false') return false;
  if (raw === 'true') return true;
  throw new GraphIntegrationError('invalid_graph_request');
}

function parseOptionalExternalRepoId(raw: unknown): bigint | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !/^\d{1,19}$/.test(raw)) {
    throw new GraphIntegrationError('invalid_graph_request');
  }
  const id = BigInt(raw);
  if (id < 1n || id > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new GraphIntegrationError('invalid_graph_request');
  }
  return id;
}

function parseOptionalFilter(
  raw: string | string[] | undefined,
  maxLength = 128,
): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > maxLength || raw.includes('\0')) {
    throw new GraphIntegrationError('invalid_graph_request');
  }
  return raw;
}

function parseOptionalConfidence(raw: string | string[] | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(raw)) {
    throw new GraphIntegrationError('invalid_graph_request');
  }
  const val = Number(raw);
  if (!Number.isFinite(val) || val < 0 || val > 1) {
    throw new GraphIntegrationError('invalid_graph_request');
  }
  return val;
}

function parseEnum<T>(
  raw: string | string[] | undefined,
  parser: (val: string) => T | null,
): T | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') throw new GraphIntegrationError('invalid_graph_request');
  const parsed = parser(raw);
  if (parsed === null) throw new GraphIntegrationError('invalid_graph_request');
  return parsed;
}

function parseDirection(raw: string | string[] | undefined): 'in' | 'out' | 'both' {
  if (raw === undefined) return 'both';
  if (raw === 'in' || raw === 'out' || raw === 'both') return raw;
  throw new GraphIntegrationError('invalid_graph_request');
}

function parseSyncBody(
  body: unknown,
  querySources: string | string[] | undefined,
  queryRepositoryId: string | string[] | undefined,
  queryForce: string | string[] | undefined,
): {
  sources?: GraphSyncSource[];
  externalRepositoryId?: bigint;
  force: boolean;
} {
  let bodyObj: Record<string, unknown> = {};
  if (body !== undefined) {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new GraphIntegrationError('invalid_graph_request');
    }
    bodyObj = Object.fromEntries(Object.entries(body));
  }

  let sources: GraphSyncSource[] | undefined;
  const rawSources = querySources ?? bodyObj['sources'];
  if (rawSources !== undefined) {
    const items = typeof rawSources === 'string'
      ? rawSources.split(',').map((s) => s.trim()).filter(Boolean)
      : Array.isArray(rawSources)
        ? rawSources.filter((item): item is string => typeof item === 'string')
        : null;
    if (!items || items.length === 0) throw new GraphIntegrationError('invalid_graph_request');
    const parsed: GraphSyncSource[] = [];
    for (const item of items) {
      const source = parseGraphSource(item);
      if (source !== 'GITHUB' && source !== 'MNEMA') {
        throw new GraphIntegrationError('invalid_graph_request');
      }
      parsed.push(source);
    }
    sources = [...new Set(parsed)];
  }

  const externalRepositoryId = parseOptionalExternalRepoId(
    typeof queryRepositoryId === 'string' ? queryRepositoryId : bodyObj['repositoryId'],
  );
  if (Array.isArray(queryRepositoryId)) throw new GraphIntegrationError('invalid_graph_request');

  const force = queryForce !== undefined
    ? parseBooleanFlag(queryForce)
    : bodyObj['force'] === true;
  if (bodyObj['force'] !== undefined && typeof bodyObj['force'] !== 'boolean') {
    throw new GraphIntegrationError('invalid_graph_request');
  }

  return { sources, externalRepositoryId, force };
}

@Controller('graph')
@UseGuards(GitHubAdminGuard)
@UseFilters(GraphExceptionFilter)
export class GraphController {
  constructor(
    private readonly syncService: GraphSyncService,
    private readonly queryService: GraphQueryService,
  ) {}

  @Post('sync')
  startSync(
    @Headers('idempotency-key') idempotencyKey?: string | string[],
    @Query('scopeId') rawScopeId?: string | string[],
    @Query('sources') rawSources?: string | string[],
    @Query('repositoryId') rawRepositoryId?: string | string[],
    @Query('force') rawForce?: string | string[],
    @Body() body?: unknown,
  ) {
    if (idempotencyKey !== undefined && typeof idempotencyKey !== 'string') {
      throw new GraphIntegrationError('invalid_graph_request');
    }
    const parsed = parseSyncBody(body, rawSources, rawRepositoryId, rawForce);
    return this.syncService.startSync({
      scopeId: parseScope(rawScopeId),
      sources: parsed.sources,
      externalRepositoryId: parsed.externalRepositoryId,
      idempotencyKey: idempotencyKey ?? null,
      force: parsed.force,
    });
  }

  @Post('sync/github')
  startGitHubSync(
    @Headers('idempotency-key') idempotencyKey?: string | string[],
    @Query('scopeId') rawScopeId?: string | string[],
    @Query('repositoryId') rawRepositoryId?: string | string[],
    @Query('force') rawForce?: string | string[],
    @Body() body?: unknown,
  ) {
    if (idempotencyKey !== undefined && typeof idempotencyKey !== 'string') {
      throw new GraphIntegrationError('invalid_graph_request');
    }
    const parsed = parseSyncBody(body, undefined, rawRepositoryId, rawForce);
    return this.syncService.startSync({
      scopeId: parseScope(rawScopeId),
      sources: ['GITHUB'],
      externalRepositoryId: parsed.externalRepositoryId,
      idempotencyKey: idempotencyKey ?? null,
      force: parsed.force,
    });
  }

  @Post('sync/mnema')
  startMnemaSync(
    @Headers('idempotency-key') idempotencyKey?: string | string[],
    @Query('scopeId') rawScopeId?: string | string[],
    @Query('force') rawForce?: string | string[],
    @Body() body?: unknown,
  ) {
    if (idempotencyKey !== undefined && typeof idempotencyKey !== 'string') {
      throw new GraphIntegrationError('invalid_graph_request');
    }
    const parsed = parseSyncBody(body, undefined, undefined, rawForce);
    return this.syncService.startSync({
      scopeId: parseScope(rawScopeId),
      sources: ['MNEMA'],
      idempotencyKey: idempotencyKey ?? null,
      force: parsed.force,
    });
  }

  @Get('sync/:jobId')
  getSyncJob(
    @Param('jobId') rawJobId: string,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    return this.syncService.getJob(parseScope(rawScopeId), parseId(rawJobId));
  }

  @Get('summary')
  getSummary(@Query('scopeId') rawScopeId?: string | string[]) {
    return this.queryService.getSummary(parseScope(rawScopeId));
  }

  @Get('nodes')
  searchNodes(
    @Query('scopeId') rawScopeId?: string | string[],
    @Query('q') rawQ?: string | string[],
    @Query('canonicalKey') rawCanonicalKey?: string | string[],
    @Query('nodeType') rawNodeType?: string | string[],
    @Query('source') rawSource?: string | string[],
    @Query('repositoryId') rawRepositoryId?: string | string[],
    @Query('status') rawStatus?: string | string[],
    @Query('cursor') rawCursor?: string | string[],
    @Query('limit') rawLimit?: string | string[],
  ) {
    return this.queryService.searchNodes(parseScope(rawScopeId), {
      q: parseOptionalFilter(rawQ, 128),
      canonicalKey: parseOptionalFilter(rawCanonicalKey, 256),
      nodeType: parseEnum<GraphNodeKind>(rawNodeType, parseGraphNodeKind),
      source: parseEnum<GraphSourceKind>(rawSource, parseGraphSource),
      repositoryRef: parseOptionalFilter(rawRepositoryId, 64),
      status: parseEnum<GraphRecordStatusKind>(rawStatus, parseGraphRecordStatus),
      cursor: parseCursor(rawCursor),
      limit: parseBoundedInt(rawLimit, 100, 1, 500),
    });
  }

  @Get('nodes/:nodeId')
  getNode(
    @Param('nodeId') rawNodeId: string,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    return this.queryService.getNode(parseScope(rawScopeId), parseId(rawNodeId));
  }

  @Get('nodes/:nodeId/relationships')
  getNodeRelationships(
    @Param('nodeId') rawNodeId: string,
    @Query('scopeId') rawScopeId?: string | string[],
    @Query('direction') rawDirection?: string | string[],
    @Query('relationshipType') rawRelationshipType?: string | string[],
    @Query('edgeCategory') rawEdgeCategory?: string | string[],
    @Query('resolutionStatus') rawResolutionStatus?: string | string[],
    @Query('status') rawStatus?: string | string[],
    @Query('cursor') rawCursor?: string | string[],
    @Query('limit') rawLimit?: string | string[],
  ) {
    return this.queryService.getNodeRelationships(parseScope(rawScopeId), parseId(rawNodeId), {
      direction: parseDirection(rawDirection),
      relationshipType: parseEnum<GraphRelationshipKind>(rawRelationshipType, parseGraphRelationshipKind),
      edgeCategory: parseEnum<GraphEdgeCategoryKind>(rawEdgeCategory, parseGraphEdgeCategory),
      resolutionStatus: parseEnum<GraphResolutionKind>(rawResolutionStatus, parseGraphResolutionStatus),
      status: parseEnum<GraphRecordStatusKind>(rawStatus, parseGraphRecordStatus),
      cursor: parseCursor(rawCursor),
      limit: parseBoundedInt(rawLimit, 100, 1, 500),
    });
  }

  @Get('nodes/:nodeId/neighborhood')
  getNodeNeighborhood(
    @Param('nodeId') rawNodeId: string,
    @Query('scopeId') rawScopeId?: string | string[],
    @Query('depth') rawDepth?: string | string[],
    @Query('limit') rawLimit?: string | string[],
    @Query('edgeCategory') rawEdgeCategory?: string | string[],
    @Query('relationshipType') rawRelationshipType?: string | string[],
    @Query('resolutionStatus') rawResolutionStatus?: string | string[],
    @Query('repositoryId') rawRepositoryId?: string | string[],
    @Query('status') rawStatus?: string | string[],
  ) {
    return this.queryService.getNeighborhood(parseScope(rawScopeId), parseId(rawNodeId), {
      depth: parseBoundedInt(rawDepth, 1, 1, 3),
      limit: parseBoundedInt(rawLimit, 200, 1, 500),
      edgeCategory: parseEnum<GraphEdgeCategoryKind>(rawEdgeCategory, parseGraphEdgeCategory),
      relationshipType: parseEnum<GraphRelationshipKind>(rawRelationshipType, parseGraphRelationshipKind),
      resolutionStatus: parseEnum<GraphResolutionKind>(rawResolutionStatus, parseGraphResolutionStatus),
      repositoryRef: parseOptionalFilter(rawRepositoryId, 64),
      status: parseEnum<GraphRecordStatusKind>(rawStatus, parseGraphRecordStatus),
    });
  }

  @Get('edges')
  searchEdges(
    @Query('scopeId') rawScopeId?: string | string[],
    @Query('relationshipType') rawRelationshipType?: string | string[],
    @Query('edgeCategory') rawEdgeCategory?: string | string[],
    @Query('source') rawSource?: string | string[],
    @Query('resolutionStatus') rawResolutionStatus?: string | string[],
    @Query('repositoryId') rawRepositoryId?: string | string[],
    @Query('sourceNodeId') rawSourceNodeId?: string | string[],
    @Query('targetNodeId') rawTargetNodeId?: string | string[],
    @Query('minConfidence') rawMinConfidence?: string | string[],
    @Query('status') rawStatus?: string | string[],
    @Query('cursor') rawCursor?: string | string[],
    @Query('limit') rawLimit?: string | string[],
  ) {
    return this.queryService.searchEdges(parseScope(rawScopeId), {
      relationshipType: parseEnum<GraphRelationshipKind>(rawRelationshipType, parseGraphRelationshipKind),
      edgeCategory: parseEnum<GraphEdgeCategoryKind>(rawEdgeCategory, parseGraphEdgeCategory),
      source: parseEnum<GraphSourceKind>(rawSource, parseGraphSource),
      resolutionStatus: parseEnum<GraphResolutionKind>(rawResolutionStatus, parseGraphResolutionStatus),
      repositoryRef: parseOptionalFilter(rawRepositoryId, 64),
      sourceNodeId: rawSourceNodeId === undefined
        ? undefined
        : parseId(typeof rawSourceNodeId === 'string' ? rawSourceNodeId : ''),
      targetNodeId: rawTargetNodeId === undefined
        ? undefined
        : parseId(typeof rawTargetNodeId === 'string' ? rawTargetNodeId : ''),
      minConfidence: parseOptionalConfidence(rawMinConfidence),
      status: parseEnum<GraphRecordStatusKind>(rawStatus, parseGraphRecordStatus),
      cursor: parseCursor(rawCursor),
      limit: parseBoundedInt(rawLimit, 100, 1, 500),
    });
  }

  @Get('path')
  findPath(
    @Query('scopeId') rawScopeId?: string | string[],
    @Query('fromNodeId') rawFrom?: string | string[],
    @Query('toNodeId') rawTo?: string | string[],
    @Query('maxDepth') rawMaxDepth?: string | string[],
    @Query('limit') rawLimit?: string | string[],
    @Query('edgeCategory') rawEdgeCategory?: string | string[],
    @Query('status') rawStatus?: string | string[],
  ) {
    if (typeof rawFrom !== 'string' || typeof rawTo !== 'string') {
      throw new GraphIntegrationError('invalid_graph_request');
    }
    return this.queryService.findBoundedPath(parseScope(rawScopeId), {
      fromNodeId: parseId(rawFrom),
      toNodeId: parseId(rawTo),
      maxDepth: parseBoundedInt(rawMaxDepth, 4, 1, 5),
      limit: parseBoundedInt(rawLimit, 50, 1, 200),
      edgeCategory: parseEnum<GraphEdgeCategoryKind>(rawEdgeCategory, parseGraphEdgeCategory),
      status: parseEnum<GraphRecordStatusKind>(rawStatus, parseGraphRecordStatus),
    });
  }
}
