import { Injectable } from '@nestjs/common';
import { resolveCrossDomainRelationships } from './graph.cross-domain-resolver.js';
import { GraphIntegrationError } from './graph.errors.js';
import { GitHubGraphAdapter } from './graph.github-adapter.js';
import { DEFAULT_GRAPH_SCOPE, isValidScopeId, parseGraphSource } from './graph.identity.js';
import { MnemaGraphAdapter } from './graph.mnema-adapter.js';
import { GraphSyncPersistence } from './graph.sync.persistence.js';
import type { GraphJsonObject, GraphSyncSource } from './graph.types.js';

const MAX_RETRY_DELAY_MS = 5 * 60 * 1_000;

function parseSources(value: unknown): GraphSyncSource[] {
  if (!Array.isArray(value) || value.length === 0) return ['GITHUB', 'MNEMA'];
  const parsed: GraphSyncSource[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const source = parseGraphSource(item);
    if (source === 'GITHUB' || source === 'MNEMA') parsed.push(source);
  }
  return parsed.length > 0 ? [...new Set(parsed)] : ['GITHUB', 'MNEMA'];
}

function isForceFlag(diagnostics: unknown): boolean {
  return typeof diagnostics === 'object' && diagnostics !== null && !Array.isArray(diagnostics) &&
    'force' in diagnostics && diagnostics.force === true;
}

function isFatalError(error: unknown): boolean {
  return error instanceof GraphIntegrationError && [
    'invalid_graph_request',
    'graph_sync_conflict',
    'graph_repository_not_found',
  ].includes(error.category);
}

@Injectable()
export class GraphSyncService {
  private readonly persistence: GraphSyncPersistence;
  private readonly githubAdapter: GitHubGraphAdapter;
  private readonly mnemaAdapter: MnemaGraphAdapter;

  constructor(
    persistence: GraphSyncPersistence,
    githubAdapter: GitHubGraphAdapter,
    mnemaAdapter: MnemaGraphAdapter,
  ) {
    this.persistence = persistence;
    this.githubAdapter = githubAdapter;
    this.mnemaAdapter = mnemaAdapter;
  }

  async startSync(params: {
    scopeId?: string;
    sources?: readonly GraphSyncSource[];
    externalRepositoryId?: bigint;
    idempotencyKey: string | null;
    force?: boolean;
  }) {
    const scopeId = params.scopeId ?? DEFAULT_GRAPH_SCOPE;
    if (!isValidScopeId(scopeId)) {
      throw new GraphIntegrationError('invalid_graph_request');
    }
    if (
      params.idempotencyKey !== null &&
      (params.idempotencyKey.length < 1 || params.idempotencyKey.length > 128 || /[\r\n]/.test(params.idempotencyKey))
    ) {
      throw new GraphIntegrationError('invalid_graph_request');
    }

    const requestedSources = params.sources && params.sources.length > 0
      ? [...new Set(params.sources)]
      : (['GITHUB', 'MNEMA'] satisfies GraphSyncSource[]);

    const queued = await this.persistence.enqueueSyncJob({
      scopeId,
      requestedSources,
      externalRepositoryId: params.externalRepositoryId,
      idempotencyKey: params.idempotencyKey,
      force: params.force,
    });

    return {
      jobId: queued.job.id,
      scopeId: queued.job.scopeId,
      status: queued.job.status,
      currentPhase: queued.job.currentPhase,
      requestedSources: parseSources(queued.job.requestedSources),
      created: queued.created,
      createdAt: queued.job.createdAt,
    };
  }

  async getJob(scopeId: string, jobId: string) {
    if (!isValidScopeId(scopeId)) {
      throw new GraphIntegrationError('invalid_graph_request');
    }
    const job = await this.persistence.getJob(scopeId, jobId);
    return {
      jobId: job.id,
      scopeId: job.scopeId,
      status: job.status,
      currentPhase: job.currentPhase,
      requestedSources: parseSources(job.requestedSources),
      repositoryId: job.repositoryId,
      processedNodes: job.processedNodes,
      processedEdges: job.processedEdges,
      staleNodes: job.staleNodes,
      staleEdges: job.staleEdges,
      deletedNodes: job.deletedNodes,
      deletedEdges: job.deletedEdges,
      crossDomainResolved: job.crossDomainResolved,
      crossDomainCandidate: job.crossDomainCandidate,
      crossDomainAmbiguous: job.crossDomainAmbiguous,
      crossDomainUnresolved: job.crossDomainUnresolved,
      attemptCount: job.attemptCount,
      retryAt: job.retryAt,
      errorCategory: job.errorCategory,
      diagnostics: job.diagnostics,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      createdAt: job.createdAt,
    };
  }

  async processJob(jobId: string, workerId: string): Promise<void> {
    const job = await this.persistence.getJobForWorker(jobId, workerId);
    const sources = parseSources(job.requestedSources);
    const force = isForceFlag(job.diagnostics);

    let processedNodes = 0;
    let processedEdges = 0;
    let staleNodes = 0;
    let staleEdges = 0;
    let deletedNodes = 0;
    let deletedEdges = 0;
    let hasUnavailableOrPartial = false;
    const sourceSummaries: GraphJsonObject = {};

    if (sources.includes('GITHUB')) {
      await this.persistence.setPhase(job.id, workerId, 'sync_github');
      const externalRepoId = job.repositoryId
        ? await this.persistence.repositoryExternalId(job.repositoryId)
        : undefined;
      const plans = await this.githubAdapter.extractPlans(job.scopeId, externalRepoId);
      const statuses: string[] = [];
      for (const plan of plans) {
        const applied = await this.persistence.applySourceScopePlan(job.id, workerId, plan, force);
        processedNodes += applied.processedNodes;
        processedEdges += applied.processedEdges;
        staleNodes += applied.staleNodes;
        staleEdges += applied.staleEdges;
        deletedNodes += applied.deletedNodes;
        deletedEdges += applied.deletedEdges;
        if (plan.healthStatus !== 'SYNCED') hasUnavailableOrPartial = true;
        statuses.push(`${plan.sourceScopeId}:${plan.healthStatus}`);
      }
      sourceSummaries['github'] = statuses;
    }

    if (sources.includes('MNEMA')) {
      await this.persistence.setPhase(job.id, workerId, 'sync_mnema');
      const mnema = await this.mnemaAdapter.extractPlans(job.scopeId);
      const statuses: string[] = [];
      for (const plan of mnema.plans) {
        const applied = await this.persistence.applySourceScopePlan(job.id, workerId, plan, force);
        processedNodes += applied.processedNodes;
        processedEdges += applied.processedEdges;
        staleNodes += applied.staleNodes;
        staleEdges += applied.staleEdges;
        deletedNodes += applied.deletedNodes;
        deletedEdges += applied.deletedEdges;
        if (plan.healthStatus !== 'SYNCED') hasUnavailableOrPartial = true;
        statuses.push(`${plan.sourceScopeId}:${plan.healthStatus}`);
      }
      sourceSummaries['mnema'] = statuses;
    }

    await this.persistence.setPhase(job.id, workerId, 'resolve_cross_domain');
    const crossDomainInputs = await this.persistence.loadCrossDomainInputs(job.scopeId);
    const crossDomain = resolveCrossDomainRelationships({
      scopeId: job.scopeId,
      mnemaProjects: crossDomainInputs.mnemaProjects,
      documentContexts: crossDomainInputs.documentContexts,
      githubNodes: crossDomainInputs.githubNodes,
    });
    const bothSourcesComplete = await this.persistence.areBothSourcesComplete(job.scopeId);
    const crossApplied = await this.persistence.reconcileCrossDomainEdges({
      jobId: job.id,
      workerId,
      scopeId: job.scopeId,
      edges: crossDomain.edges,
      resolvedCount: crossDomain.resolvedCount,
      candidateCount: crossDomain.candidateCount,
      ambiguousCount: crossDomain.ambiguousCount,
      unresolvedReferenceCount: crossDomain.unresolvedReferenceCount,
      bothSourcesComplete,
    });
    processedEdges += crossApplied.processedEdges;
    staleEdges += crossApplied.staleEdges;
    deletedEdges += crossApplied.deletedEdges;

    const finalStatus = hasUnavailableOrPartial ? 'PARTIAL' : 'COMPLETED';
    await this.persistence.finalizeJob(job.id, workerId, {
      status: finalStatus,
      processedNodes,
      processedEdges,
      staleNodes,
      staleEdges,
      deletedNodes,
      deletedEdges,
      crossDomainResolved: crossDomain.resolvedCount,
      crossDomainCandidate: crossDomain.candidateCount,
      crossDomainAmbiguous: crossDomain.ambiguousCount,
      crossDomainUnresolved: crossDomain.unresolvedReferenceCount,
      diagnostics: sourceSummaries,
    });
  }

  async retryOrFail(jobId: string, workerId: string, error: unknown): Promise<void> {
    const category = error instanceof GraphIntegrationError ? error.category : 'graph_persistence_error';
    if (!isFatalError(error)) {
      const job = await this.persistence.getJobForWorker(jobId, workerId);
      const delay = Math.min(2_000 * 2 ** Math.max(job.attemptCount - 1, 0), MAX_RETRY_DELAY_MS);
      await this.persistence.retryJob(jobId, workerId, new Date(Date.now() + delay), category);
      return;
    }
    await this.persistence.failJob(jobId, workerId, category);
  }
}
