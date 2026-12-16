import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { GraphIntegrationError } from './graph.errors.js';
import {
  deterministicGraphEdgeId,
  deterministicGraphNodeId,
  parseGraphNodeKind,
  sanitizeGraphMetadata,
} from './graph.identity.js';
import type {
  CrossDomainGitHubNode,
  CrossDomainMnemaProject,
} from './graph.cross-domain-resolver.js';
import type {
  GraphJsonObject,
  GraphSyncSource,
  MnemaDocumentContext,
  NormalizedGraphEdge,
  NormalizedGraphNode,
  SourceScopeSyncPlan,
} from './graph.types.js';

const WORKER_LOCK_ID = 'unified-graph';
const LEASE_SECONDS = 90;
const UPSERT_BATCH_SIZE = 200;
const QUERY_BATCH_SIZE = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class GraphSyncPersistence {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = prisma;
  }

  async enqueueSyncJob(params: {
    scopeId: string;
    requestedSources: readonly GraphSyncSource[];
    externalRepositoryId?: bigint;
    idempotencyKey: string | null;
    force?: boolean;
  }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(hashtext(${`graph-sync:${params.scopeId}`}))
        `;

        let internalRepositoryId: string | null = null;
        if (params.externalRepositoryId !== undefined) {
          const repo = await tx.gitHubRepository.findUnique({
            where: { externalId: params.externalRepositoryId },
            select: { id: true },
          });
          if (!repo) throw new GraphIntegrationError('graph_repository_not_found');
          internalRepositoryId = repo.id;
        }

        if (params.idempotencyKey) {
          const prior = await tx.graphSyncJob.findUnique({
            where: {
              scopeId_idempotencyKey: {
                scopeId: params.scopeId,
                idempotencyKey: params.idempotencyKey,
              },
            },
          });
          if (prior) return { job: prior, created: false };
        }

        const active = await tx.graphSyncJob.findFirst({
          where: { scopeId: params.scopeId, status: { in: ['QUEUED', 'RUNNING'] } },
          orderBy: { createdAt: 'desc' },
        });
        if (active) return { job: active, created: false };

        const job = await tx.graphSyncJob.create({
          data: {
            scopeId: params.scopeId,
            idempotencyKey: params.idempotencyKey ?? `auto:${randomUUID()}`,
            requestedSources: [...params.requestedSources],
            repositoryId: internalRepositoryId,
            status: 'QUEUED',
            currentPhase: 'prepare',
            diagnostics: params.force ? { force: true } : Prisma.DbNull,
          },
        });
        return { job, created: true };
      });
    } catch (error) {
      if (error instanceof GraphIntegrationError) throw error;
      throw new GraphIntegrationError('graph_persistence_error');
    }
  }

  async claimNextJob(workerId: string): Promise<string | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO "GraphSyncWorkerLock" ("id", "leaseOwner", "leaseExpiresAt", "updatedAt")
          VALUES (${WORKER_LOCK_ID}, NULL, NULL, CURRENT_TIMESTAMP)
          ON CONFLICT ("id") DO NOTHING
        `;
        const lockRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "GraphSyncWorkerLock"
          WHERE "id" = ${WORKER_LOCK_ID} FOR UPDATE
        `;
        if (lockRows.length === 0) throw new GraphIntegrationError('graph_persistence_error');

        const lock = await tx.graphSyncWorkerLock.findUnique({
          where: { id: WORKER_LOCK_ID },
          select: { leaseOwner: true, leaseExpiresAt: true },
        });
        const now = new Date();
        if (lock?.leaseExpiresAt && lock.leaseExpiresAt > now && lock.leaseOwner !== workerId) {
          return null;
        }
        await tx.graphSyncWorkerLock.update({
          where: { id: WORKER_LOCK_ID },
          data: {
            leaseOwner: workerId,
            leaseExpiresAt: new Date(now.getTime() + LEASE_SECONDS * 1_000),
          },
        });

        const claimed = await tx.$queryRaw<Array<{ id: string }>>`
          WITH candidate AS (
            SELECT "id"
            FROM "GraphSyncJob"
            WHERE ("status" = 'QUEUED'::"GraphSyncStatus" AND ("retryAt" IS NULL OR "retryAt" <= CURRENT_TIMESTAMP))
               OR ("status" = 'RUNNING'::"GraphSyncStatus" AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= CURRENT_TIMESTAMP))
            ORDER BY "createdAt" ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 1
          )
          UPDATE "GraphSyncJob" AS job
          SET "status" = 'RUNNING'::"GraphSyncStatus",
              "startedAt" = COALESCE(job."startedAt", CURRENT_TIMESTAMP),
              "attemptCount" = job."attemptCount" + 1,
              "retryAt" = NULL,
              "leaseOwner" = ${workerId},
              "leaseExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '90 seconds',
              "heartbeatAt" = CURRENT_TIMESTAMP,
              "errorCategory" = NULL
          FROM candidate
          WHERE job."id" = candidate."id"
          RETURNING job."id"
        `;

        if (claimed.length === 0) {
          await tx.graphSyncWorkerLock.updateMany({
            where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
            data: { leaseOwner: null, leaseExpiresAt: null },
          });
          return null;
        }
        return claimed[0]?.id ?? null;
      });
    } catch (error) {
      if (error instanceof GraphIntegrationError) throw error;
      throw new GraphIntegrationError('graph_persistence_error');
    }
  }

  async heartbeat(jobId: string, workerId: string): Promise<boolean> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        const lock = await tx.graphSyncWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseExpiresAt: new Date(now.getTime() + LEASE_SECONDS * 1_000) },
        });
        if (lock.count !== 1) return false;
        const job = await tx.graphSyncJob.updateMany({
          where: { id: jobId, status: 'RUNNING', leaseOwner: workerId },
          data: {
            heartbeatAt: now,
            leaseExpiresAt: new Date(now.getTime() + LEASE_SECONDS * 1_000),
          },
        });
        return job.count === 1;
      });
    } catch {
      throw new GraphIntegrationError('graph_persistence_error');
    }
  }

  async getJobForWorker(jobId: string, workerId: string) {
    const job = await this.prisma.graphSyncJob.findFirst({
      where: { id: jobId, status: 'RUNNING', leaseOwner: workerId },
    });
    if (!job) throw new GraphIntegrationError('graph_sync_conflict');
    return job;
  }

  async getJob(scopeId: string, jobId: string) {
    const job = await this.prisma.graphSyncJob.findFirst({
      where: { id: jobId, scopeId },
    });
    if (!job) throw new GraphIntegrationError('graph_sync_job_not_found');
    return job;
  }

  async repositoryExternalId(repositoryId: string): Promise<bigint | undefined> {
    const repo = await this.prisma.gitHubRepository.findUnique({
      where: { id: repositoryId },
      select: { externalId: true },
    });
    return repo?.externalId;
  }

  async applySourceScopePlan(
    jobId: string,
    workerId: string,
    plan: SourceScopeSyncPlan,
    force: boolean,
  ): Promise<{
    processedNodes: number;
    processedEdges: number;
    staleNodes: number;
    staleEdges: number;
    deletedNodes: number;
    deletedEdges: number;
    skippedUnchanged: boolean;
  }> {
    try {
      const now = new Date();
      const existingSync = await this.prisma.graphSourceSync.findUnique({
        where: {
          scopeId_source_sourceScopeId: {
            scopeId: plan.scopeId,
            source: plan.source,
            sourceScopeId: plan.sourceScopeId,
          },
        },
      });

      if (
        !force &&
        plan.reconciliationMode !== 'preserve' &&
        existingSync &&
        existingSync.status === plan.healthStatus &&
        existingSync.sourceRevision !== null &&
        existingSync.sourceRevision === plan.sourceRevision
      ) {
        await this.prisma.graphSourceSync.update({
          where: { id: existingSync.id },
          data: {
            lastJobId: jobId,
            completedAt: now,
            lastSuccessfulSyncAt: now,
          },
        });
        return {
          processedNodes: 0,
          processedEdges: 0,
          staleNodes: 0,
          staleEdges: 0,
          deletedNodes: 0,
          deletedEdges: 0,
          skippedUnchanged: true,
        };
      }

      const nodeIdByCanonicalKey = new Map<string, string>();
      if (plan.nodes.length > 0) {
        await this.upsertNodesBatch(jobId, workerId, plan.nodes, now);
        const fetchedIds = await this.fetchNodeIdsByCanonicalKeys(
          plan.scopeId,
          plan.nodes.map((node) => node.canonicalKey),
        );
        for (const [key, id] of fetchedIds) nodeIdByCanonicalKey.set(key, id);
      }

      if (plan.reconciliationMode === 'preserve') {
        await this.prisma.graphSourceSync.upsert({
          where: {
            scopeId_source_sourceScopeId: {
              scopeId: plan.scopeId,
              source: plan.source,
              sourceScopeId: plan.sourceScopeId,
            },
          },
          create: {
            scopeId: plan.scopeId,
            source: plan.source,
            sourceScopeId: plan.sourceScopeId,
            repositoryId: plan.repositoryId,
            projectId: plan.projectId,
            status: plan.healthStatus,
            lastJobId: jobId,
            startedAt: now,
            completedAt: now,
            processedNodes: plan.nodes.length,
            processedEdges: 0,
            errorCategory: plan.errorCategory,
            errorMessage: plan.errorMessage,
            sourceRevision: plan.sourceRevision,
            metadata: plan.metadata,
          },
          update: {
            status: plan.healthStatus,
            lastJobId: jobId,
            completedAt: now,
            processedNodes: plan.nodes.length,
            errorCategory: plan.errorCategory,
            errorMessage: plan.errorMessage,
            sourceRevision: plan.sourceRevision,
            metadata: plan.metadata,
          },
        });
        return {
          processedNodes: plan.nodes.length,
          processedEdges: 0,
          staleNodes: 0,
          staleEdges: 0,
          deletedNodes: 0,
          deletedEdges: 0,
          skippedUnchanged: false,
        };
      }

      if (plan.edges.length > 0) {
        await this.upsertEdgesBatch(jobId, workerId, plan.edges, nodeIdByCanonicalKey, now);
      }

      const presentNodeKeys = new Set(plan.nodes.map((node) => node.canonicalKey));
      const presentEdgeKeys = new Set(plan.edges.map((edge) => edge.canonicalKey));

      const reconcileStatus = plan.reconciliationMode === 'complete' ? 'DELETED' : 'STALE';
      let staleNodes = 0;
      let deletedNodes = 0;
      let staleEdges = 0;
      let deletedEdges = 0;

      const scopeNodeWhere: Prisma.GraphNodeWhereInput = {
        scopeId: plan.scopeId,
        source: plan.source,
        ...(plan.source === 'GITHUB' && plan.repositoryId ? { repositoryId: plan.repositoryId } : {}),
        ...(plan.source === 'MNEMA' && plan.projectId ? { projectId: plan.projectId } : {}),
        status: { in: ['ACTIVE', 'STALE'] },
      };

      const existingNodes = await this.prisma.graphNode.findMany({
        where: scopeNodeWhere,
        select: { id: true, canonicalKey: true },
      });
      const absentNodeIds = existingNodes
        .filter((node) => !presentNodeKeys.has(node.canonicalKey))
        .map((node) => node.id);

      for (let i = 0; i < absentNodeIds.length; i += QUERY_BATCH_SIZE) {
        const chunk = absentNodeIds.slice(i, i + QUERY_BATCH_SIZE);
        const updatedNodes = await this.prisma.graphNode.updateMany({
          where: { id: { in: chunk }, scopeId: plan.scopeId },
          data: { status: reconcileStatus, lastSyncJobId: jobId },
        });
        const updatedIncidentEdges = await this.prisma.graphEdge.updateMany({
          where: {
            scopeId: plan.scopeId,
            status: { in: ['ACTIVE', 'STALE'] },
            OR: [{ sourceNodeId: { in: chunk } }, { targetNodeId: { in: chunk } }],
          },
          data: { status: reconcileStatus, lastSyncJobId: jobId },
        });
        if (reconcileStatus === 'DELETED') {
          deletedNodes += updatedNodes.count;
          deletedEdges += updatedIncidentEdges.count;
        } else {
          staleNodes += updatedNodes.count;
          staleEdges += updatedIncidentEdges.count;
        }
      }

      const scopeEdgeWhere: Prisma.GraphEdgeWhereInput = {
        scopeId: plan.scopeId,
        source: plan.source,
        edgeCategory: plan.source === 'GITHUB' ? 'TECHNICAL' : 'ORGANIZATIONAL',
        ...(plan.source === 'GITHUB' && plan.repositoryId ? { repositoryId: plan.repositoryId } : {}),
        ...(plan.source === 'MNEMA' && plan.projectId ? { sourceNode: { projectId: plan.projectId } } : {}),
        status: { in: ['ACTIVE', 'STALE'] },
      };
      const existingEdges = await this.prisma.graphEdge.findMany({
        where: scopeEdgeWhere,
        select: { id: true, canonicalKey: true },
      });
      const absentEdgeIds = existingEdges
        .filter((edge) => !presentEdgeKeys.has(edge.canonicalKey))
        .map((edge) => edge.id);

      for (let i = 0; i < absentEdgeIds.length; i += QUERY_BATCH_SIZE) {
        const chunk = absentEdgeIds.slice(i, i + QUERY_BATCH_SIZE);
        const updatedEdges = await this.prisma.graphEdge.updateMany({
          where: { id: { in: chunk }, scopeId: plan.scopeId },
          data: { status: reconcileStatus, lastSyncJobId: jobId },
        });
        if (reconcileStatus === 'DELETED') deletedEdges += updatedEdges.count;
        else staleEdges += updatedEdges.count;
      }

      await this.prisma.graphSourceSync.upsert({
        where: {
          scopeId_source_sourceScopeId: {
            scopeId: plan.scopeId,
            source: plan.source,
            sourceScopeId: plan.sourceScopeId,
          },
        },
        create: {
          scopeId: plan.scopeId,
          source: plan.source,
          sourceScopeId: plan.sourceScopeId,
          repositoryId: plan.repositoryId,
          projectId: plan.projectId,
          status: plan.healthStatus,
          lastJobId: jobId,
          startedAt: now,
          completedAt: now,
          lastSuccessfulSyncAt: now,
          processedNodes: plan.nodes.length,
          processedEdges: plan.edges.length,
          staleNodes,
          staleEdges,
          deletedNodes,
          deletedEdges,
          errorCategory: plan.errorCategory,
          errorMessage: plan.errorMessage,
          sourceRevision: plan.sourceRevision,
          metadata: plan.metadata,
        },
        update: {
          status: plan.healthStatus,
          lastJobId: jobId,
          completedAt: now,
          lastSuccessfulSyncAt: now,
          processedNodes: plan.nodes.length,
          processedEdges: plan.edges.length,
          staleNodes,
          staleEdges,
          deletedNodes,
          deletedEdges,
          errorCategory: plan.errorCategory,
          errorMessage: plan.errorMessage,
          sourceRevision: plan.sourceRevision,
          metadata: plan.metadata,
        },
      });

      return {
        processedNodes: plan.nodes.length,
        processedEdges: plan.edges.length,
        staleNodes,
        staleEdges,
        deletedNodes,
        deletedEdges,
        skippedUnchanged: false,
      };
    } catch (error) {
      if (error instanceof GraphIntegrationError) throw error;
      throw new GraphIntegrationError('graph_persistence_error');
    }
  }

  async loadCrossDomainInputs(scopeId: string): Promise<{
    mnemaProjects: CrossDomainMnemaProject[];
    documentContexts: MnemaDocumentContext[];
    githubNodes: CrossDomainGitHubNode[];
  }> {
    const [activeMnemaNodes, activeGitHubNodes] = await Promise.all([
      this.prisma.graphNode.findMany({
        where: { scopeId, source: 'MNEMA', status: 'ACTIVE' },
        select: {
          canonicalKey: true,
          nodeType: true,
          projectId: true,
          externalId: true,
          displayName: true,
          metadata: true,
        },
      }),
      this.prisma.graphNode.findMany({
        where: {
          scopeId,
          source: 'GITHUB',
          status: 'ACTIVE',
          nodeType: {
            in: ['REPOSITORY', 'SOURCE_FILE', 'API_ENDPOINT', 'DATABASE_MODEL', 'DATABASE_TABLE', 'CLASS', 'INTERFACE', 'FUNCTION', 'MODULE'],
          },
        },
        select: {
          canonicalKey: true,
          nodeType: true,
          repositoryId: true,
          displayName: true,
          metadata: true,
          repository: { select: { fullName: true } },
        },
      }),
    ]);

    const mnemaProjects: CrossDomainMnemaProject[] = [];
    const projectById = new Map<string, CrossDomainMnemaProject>();
    for (const node of activeMnemaNodes) {
      if (node.nodeType !== 'PROJECT' || !node.projectId) continue;
      const meta = isRecord(node.metadata) ? node.metadata : {};
      const entry: CrossDomainMnemaProject = {
        canonicalKey: node.canonicalKey,
        projectId: node.projectId,
        name: node.displayName,
        repository: typeof meta['repository'] === 'string' ? meta['repository'] : null,
      };
      mnemaProjects.push(entry);
      projectById.set(node.projectId, entry);
    }

    const docIds = activeMnemaNodes
      .filter((node) => node.nodeType === 'DOCUMENT' || node.nodeType === 'DECISION' || node.nodeType === 'WORKFLOW')
      .map((node) => ({ node, docId: isRecord(node.metadata) && typeof node.metadata['documentId'] === 'string' ? node.metadata['documentId'] : null }))
      .filter((item): item is { node: typeof activeMnemaNodes[number]; docId: string } => item.docId !== null);

    const dbDocs = docIds.length > 0
      ? await this.prisma.mnemaDocument.findMany({
          where: { id: { in: docIds.map((item) => item.docId) } },
          select: {
            id: true,
            projectId: true,
            externalId: true,
            title: true,
            sourceReference: true,
            metadata: true,
            markdown: true,
          },
        })
      : [];
    const docById = new Map(dbDocs.map((doc) => [doc.id, doc]));

    const documentContexts: MnemaDocumentContext[] = [];
    for (const { node, docId } of docIds) {
      const dbDoc = docById.get(docId);
      const proj = node.projectId ? projectById.get(node.projectId) : undefined;
      if (!dbDoc || !proj) continue;
      documentContexts.push({
        nodeCanonicalKey: node.canonicalKey,
        projectId: dbDoc.projectId,
        projectCanonicalKey: proj.canonicalKey,
        projectRepository: proj.repository,
        externalId: dbDoc.externalId,
        title: dbDoc.title,
        sourceReference: dbDoc.sourceReference,
        metadata: isRecord(dbDoc.metadata) ? dbDoc.metadata : {},
        markdown: dbDoc.markdown,
      });
    }

    const githubNodes: CrossDomainGitHubNode[] = [];
    for (const node of activeGitHubNodes) {
      const nodeType = parseGraphNodeKind(node.nodeType);
      if (!nodeType) continue;
      const meta = isRecord(node.metadata) ? node.metadata : {};
      githubNodes.push({
        canonicalKey: node.canonicalKey,
        nodeType,
        repositoryId: node.repositoryId,
        displayName: node.displayName,
        path: typeof meta['path'] === 'string' ? meta['path'] : null,
        repositoryFullName: node.repository?.fullName ?? null,
      });
    }

    return { mnemaProjects, documentContexts, githubNodes };
  }

  async areBothSourcesComplete(scopeId: string): Promise<boolean> {
    const syncs = await this.prisma.graphSourceSync.findMany({
      where: { scopeId, source: { in: ['GITHUB', 'MNEMA'] } },
      select: { source: true, status: true },
    });
    const githubSyncs = syncs.filter((s) => s.source === 'GITHUB');
    const mnemaSyncs = syncs.filter((s) => s.source === 'MNEMA');
    if (githubSyncs.length === 0 || mnemaSyncs.length === 0) return false;
    return githubSyncs.every((s) => s.status === 'SYNCED') &&
      mnemaSyncs.every((s) => s.status === 'SYNCED');
  }

  async reconcileCrossDomainEdges(params: {
    jobId: string;
    workerId: string;
    scopeId: string;
    edges: readonly NormalizedGraphEdge[];
    resolvedCount: number;
    candidateCount: number;
    ambiguousCount: number;
    unresolvedReferenceCount: number;
    bothSourcesComplete: boolean;
  }): Promise<{
    processedEdges: number;
    staleEdges: number;
    deletedEdges: number;
  }> {
    try {
      const now = new Date();
      const canonicalKeys = [
        ...new Set(params.edges.flatMap((edge) => [edge.sourceCanonicalKey, edge.targetCanonicalKey])),
      ];
      const nodeIdByKey = await this.fetchNodeIdsByCanonicalKeys(params.scopeId, canonicalKeys);
      if (params.edges.length > 0) {
        await this.upsertEdgesBatch(params.jobId, params.workerId, params.edges, nodeIdByKey, now);
      }

      const presentKeys = new Set(params.edges.map((edge) => edge.canonicalKey));
      const existingEdges = await this.prisma.graphEdge.findMany({
        where: {
          scopeId: params.scopeId,
          edgeCategory: 'CROSS_DOMAIN',
          status: { in: ['ACTIVE', 'STALE'] },
        },
        select: { id: true, canonicalKey: true },
      });
      const absentIds = existingEdges
        .filter((edge) => !presentKeys.has(edge.canonicalKey))
        .map((edge) => edge.id);

      const reconcileStatus = params.bothSourcesComplete ? 'DELETED' : 'STALE';
      let staleEdges = 0;
      let deletedEdges = 0;

      for (let i = 0; i < absentIds.length; i += QUERY_BATCH_SIZE) {
        const chunk = absentIds.slice(i, i + QUERY_BATCH_SIZE);
        const updated = await this.prisma.graphEdge.updateMany({
          where: { id: { in: chunk }, scopeId: params.scopeId },
          data: { status: reconcileStatus, lastSyncJobId: params.jobId },
        });
        if (reconcileStatus === 'DELETED') deletedEdges += updated.count;
        else staleEdges += updated.count;
      }

      const hasPartial = params.ambiguousCount > 0 || params.unresolvedReferenceCount > 0 || !params.bothSourcesComplete;
      await this.prisma.graphSourceSync.upsert({
        where: {
          scopeId_source_sourceScopeId: {
            scopeId: params.scopeId,
            source: 'CROSS_DOMAIN',
            sourceScopeId: 'cross-domain',
          },
        },
        create: {
          scopeId: params.scopeId,
          source: 'CROSS_DOMAIN',
          sourceScopeId: 'cross-domain',
          status: hasPartial ? 'PARTIAL' : 'SYNCED',
          lastJobId: params.jobId,
          startedAt: now,
          completedAt: now,
          lastSuccessfulSyncAt: now,
          processedEdges: params.edges.length,
          staleEdges,
          deletedEdges,
          metadata: {
            resolvedCount: params.resolvedCount,
            candidateCount: params.candidateCount,
            ambiguousCount: params.ambiguousCount,
            unresolvedReferenceCount: params.unresolvedReferenceCount,
          },
        },
        update: {
          status: hasPartial ? 'PARTIAL' : 'SYNCED',
          lastJobId: jobIdOrNull(params.jobId),
          completedAt: now,
          lastSuccessfulSyncAt: now,
          processedEdges: params.edges.length,
          staleEdges,
          deletedEdges,
          metadata: {
            resolvedCount: params.resolvedCount,
            candidateCount: params.candidateCount,
            ambiguousCount: params.ambiguousCount,
            unresolvedReferenceCount: params.unresolvedReferenceCount,
          },
        },
      });

      return { processedEdges: params.edges.length, staleEdges, deletedEdges };
    } catch (error) {
      if (error instanceof GraphIntegrationError) throw error;
      throw new GraphIntegrationError('graph_persistence_error');
    }
  }

  async setPhase(jobId: string, workerId: string, currentPhase: string): Promise<void> {
    const updated = await this.prisma.graphSyncJob.updateMany({
      where: { id: jobId, status: 'RUNNING', leaseOwner: workerId },
      data: { currentPhase },
    });
    if (updated.count !== 1) throw new GraphIntegrationError('graph_sync_conflict');
  }

  async finalizeJob(
    jobId: string,
    workerId: string,
    summary: {
      status: 'COMPLETED' | 'PARTIAL';
      processedNodes: number;
      processedEdges: number;
      staleNodes: number;
      staleEdges: number;
      deletedNodes: number;
      deletedEdges: number;
      crossDomainResolved: number;
      crossDomainCandidate: number;
      crossDomainAmbiguous: number;
      crossDomainUnresolved: number;
      diagnostics: GraphJsonObject;
    },
  ): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.graphSyncJob.updateMany({
          where: { id: jobId, status: 'RUNNING', leaseOwner: workerId },
          data: {
            status: summary.status,
            currentPhase: 'finalize',
            processedNodes: summary.processedNodes,
            processedEdges: summary.processedEdges,
            staleNodes: summary.staleNodes,
            staleEdges: summary.staleEdges,
            deletedNodes: summary.deletedNodes,
            deletedEdges: summary.deletedEdges,
            crossDomainResolved: summary.crossDomainResolved,
            crossDomainCandidate: summary.crossDomainCandidate,
            crossDomainAmbiguous: summary.crossDomainAmbiguous,
            crossDomainUnresolved: summary.crossDomainUnresolved,
            diagnostics: summary.diagnostics,
            completedAt: new Date(),
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        if (owned.count !== 1) throw new GraphIntegrationError('graph_sync_conflict');
        await tx.graphSyncWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseOwner: null, leaseExpiresAt: null },
        });
      });
    } catch (error) {
      if (error instanceof GraphIntegrationError) throw error;
      throw new GraphIntegrationError('graph_persistence_error');
    }
  }

  async retryJob(jobId: string, workerId: string, retryAt: Date, category: string): Promise<void> {
    try {
      const job = await this.getJobForWorker(jobId, workerId);
      if (job.attemptCount >= 3) {
        await this.failJob(jobId, workerId, category);
        return;
      }
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.graphSyncJob.updateMany({
          where: { id: jobId, status: 'RUNNING', leaseOwner: workerId },
          data: {
            status: 'QUEUED',
            retryAt,
            errorCategory: category,
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        if (owned.count !== 1) throw new GraphIntegrationError('graph_sync_conflict');
        await tx.graphSyncWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseOwner: null, leaseExpiresAt: null },
        });
      });
    } catch (error) {
      if (error instanceof GraphIntegrationError) throw error;
      throw new GraphIntegrationError('graph_persistence_error');
    }
  }

  async failJob(jobId: string, workerId: string, category: string): Promise<void> {
    try {
      await this.getJobForWorker(jobId, workerId);
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.graphSyncJob.updateMany({
          where: { id: jobId, status: 'RUNNING', leaseOwner: workerId },
          data: {
            status: 'FAILED',
            errorCategory: category,
            completedAt: new Date(),
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        if (owned.count !== 1) throw new GraphIntegrationError('graph_sync_conflict');
        await tx.graphSyncWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseOwner: null, leaseExpiresAt: null },
        });
      });
    } catch (error) {
      if (error instanceof GraphIntegrationError) throw error;
      throw new GraphIntegrationError('graph_persistence_error');
    }
  }

  private async upsertNodesBatch(
    jobId: string,
    workerId: string,
    nodes: readonly NormalizedGraphNode[],
    now: Date,
  ): Promise<void> {
    for (let i = 0; i < nodes.length; i += UPSERT_BATCH_SIZE) {
      if (!(await this.heartbeat(jobId, workerId))) {
        throw new GraphIntegrationError('graph_sync_conflict');
      }
      const batch = nodes.slice(i, i + UPSERT_BATCH_SIZE);
      const values = batch.map((node) => {
        const id = deterministicGraphNodeId(node.scopeId, node.canonicalKey);
        const safeMeta = JSON.stringify(sanitizeGraphMetadata(node.metadata));
        return Prisma.sql`(
          ${id},
          ${node.scopeId},
          CAST(${node.nodeType} AS "GraphNodeType"),
          CAST(${node.source} AS "GraphSource"),
          ${node.sourceEntityId},
          ${node.externalId},
          ${node.repositoryId},
          ${node.projectId},
          ${node.canonicalKey},
          ${node.displayName},
          ${node.description},
          CAST(${safeMeta} AS jsonb),
          ${node.sourceRevision},
          'ACTIVE'::"GraphRecordStatus",
          ${jobId},
          ${now},
          ${now},
          ${now},
          ${now}
        )`;
      });
      await this.prisma.$executeRaw`
        INSERT INTO "GraphNode" (
          "id", "scopeId", "nodeType", "source", "sourceEntityId", "externalId",
          "repositoryId", "projectId", "canonicalKey", "displayName", "description",
          "metadata", "sourceRevision", "status", "lastSyncJobId",
          "firstSeenAt", "lastSeenAt", "createdAt", "updatedAt"
        )
        VALUES ${Prisma.join(values)}
        ON CONFLICT ("scopeId", "canonicalKey") DO UPDATE SET
          "nodeType" = EXCLUDED."nodeType",
          "sourceEntityId" = EXCLUDED."sourceEntityId",
          "externalId" = EXCLUDED."externalId",
          "repositoryId" = EXCLUDED."repositoryId",
          "projectId" = EXCLUDED."projectId",
          "displayName" = EXCLUDED."displayName",
          "description" = EXCLUDED."description",
          "metadata" = EXCLUDED."metadata",
          "sourceRevision" = EXCLUDED."sourceRevision",
          "status" = 'ACTIVE'::"GraphRecordStatus",
          "lastSyncJobId" = EXCLUDED."lastSyncJobId",
          "lastSeenAt" = EXCLUDED."lastSeenAt",
          "updatedAt" = EXCLUDED."updatedAt"
      `;
    }
  }

  private async upsertEdgesBatch(
    jobId: string,
    workerId: string,
    edges: readonly NormalizedGraphEdge[],
    nodeIdByCanonicalKey: ReadonlyMap<string, string>,
    now: Date,
  ): Promise<void> {
    const validEdges = edges.filter(
      (edge) => nodeIdByCanonicalKey.has(edge.sourceCanonicalKey) && nodeIdByCanonicalKey.has(edge.targetCanonicalKey),
    );
    for (let i = 0; i < validEdges.length; i += UPSERT_BATCH_SIZE) {
      if (!(await this.heartbeat(jobId, workerId))) {
        throw new GraphIntegrationError('graph_sync_conflict');
      }
      const batch = validEdges.slice(i, i + UPSERT_BATCH_SIZE);
      const values = batch.map((edge) => {
        const sourceId = nodeIdByCanonicalKey.get(edge.sourceCanonicalKey) ?? '';
        const targetId = nodeIdByCanonicalKey.get(edge.targetCanonicalKey) ?? '';
        const id = deterministicGraphEdgeId(edge.scopeId, edge.canonicalKey);
        const safeEvidence = JSON.stringify(sanitizeGraphMetadata(edge.evidence));
        const safeMeta = JSON.stringify(sanitizeGraphMetadata(edge.metadata));
        const confidence = Math.max(0, Math.min(1, edge.confidence));
        return Prisma.sql`(
          ${id},
          ${edge.scopeId},
          ${sourceId},
          ${targetId},
          CAST(${edge.relationshipType} AS "GraphRelationshipType"),
          CAST(${edge.edgeCategory} AS "GraphEdgeCategory"),
          CAST(${edge.source} AS "GraphSource"),
          ${edge.repositoryId},
          ${edge.canonicalKey},
          ${edge.evidenceType},
          CAST(${safeEvidence} AS jsonb),
          ${confidence},
          CAST(${edge.resolutionStatus} AS "GraphResolutionStatus"),
          CAST(${safeMeta} AS jsonb),
          ${edge.sourceRevision},
          'ACTIVE'::"GraphRecordStatus",
          ${jobId},
          ${now},
          ${now},
          ${now},
          ${now}
        )`;
      });
      await this.prisma.$executeRaw`
        INSERT INTO "GraphEdge" (
          "id", "scopeId", "sourceNodeId", "targetNodeId", "relationshipType",
          "edgeCategory", "source", "repositoryId", "canonicalKey", "evidenceType",
          "evidence", "confidence", "resolutionStatus", "metadata", "sourceRevision",
          "status", "lastSyncJobId", "firstSeenAt", "lastSeenAt", "createdAt", "updatedAt"
        )
        VALUES ${Prisma.join(values)}
        ON CONFLICT ("scopeId", "canonicalKey") DO UPDATE SET
          "sourceNodeId" = EXCLUDED."sourceNodeId",
          "targetNodeId" = EXCLUDED."targetNodeId",
          "relationshipType" = EXCLUDED."relationshipType",
          "edgeCategory" = EXCLUDED."edgeCategory",
          "source" = EXCLUDED."source",
          "repositoryId" = EXCLUDED."repositoryId",
          "evidenceType" = EXCLUDED."evidenceType",
          "evidence" = EXCLUDED."evidence",
          "confidence" = EXCLUDED."confidence",
          "resolutionStatus" = EXCLUDED."resolutionStatus",
          "metadata" = EXCLUDED."metadata",
          "sourceRevision" = EXCLUDED."sourceRevision",
          "status" = 'ACTIVE'::"GraphRecordStatus",
          "lastSyncJobId" = EXCLUDED."lastSyncJobId",
          "lastSeenAt" = EXCLUDED."lastSeenAt",
          "updatedAt" = EXCLUDED."updatedAt"
      `;
    }
  }

  private async fetchNodeIdsByCanonicalKeys(
    scopeId: string,
    canonicalKeys: readonly string[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (let i = 0; i < canonicalKeys.length; i += QUERY_BATCH_SIZE) {
      const chunk = canonicalKeys.slice(i, i + QUERY_BATCH_SIZE);
      const rows = await this.prisma.graphNode.findMany({
        where: { scopeId, canonicalKey: { in: chunk } },
        select: { id: true, canonicalKey: true },
      });
      for (const row of rows) map.set(row.canonicalKey, row.id);
    }
    return map;
  }
}

function jobIdOrNull(jobId: string): string {
  return jobId;
}
