import type { PrismaService } from '../prisma/prisma.service.js';
import { GraphIntegrationError } from './graph.errors.js';
import {
  canonicalEdgeKey,
  canonicalGitHubCodeEntityKey,
  canonicalGitHubRepositoryKey,
  mapCodeEntityTypeToGraphNodeType,
  mapCodeRelationshipTypeToGraphRelationshipType,
  sanitizeGraphMetadata,
} from './graph.identity.js';
import type {
  GraphJsonObject,
  NormalizedGraphEdge,
  NormalizedGraphNode,
  SourceScopeSyncPlan,
} from './graph.types.js';

const PAGE_SIZE = 500;
const SYMBOL_PARENT_ELIGIBLE = new Set([
  'CLASS',
  'STRUCT',
  'FUNCTION',
  'CONSTRUCTOR',
  'METHOD',
  'INTERFACE',
  'TRAIT',
  'TYPE_ALIAS',
  'ENUM',
  'MODULE',
  'NAMESPACE',
  'DATABASE_MODEL',
  'DATABASE_ENUM',
  'API_SCHEMA',
]);

export class GitHubGraphAdapter {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = prisma;
  }

  async extractPlans(
    scopeId: string,
    targetExternalRepositoryId?: bigint,
  ): Promise<SourceScopeSyncPlan[]> {
    const repositories = await this.prisma.gitHubRepository.findMany({
      where: targetExternalRepositoryId !== undefined
        ? { externalId: targetExternalRepositoryId }
        : undefined,
      orderBy: { externalId: 'asc' },
      include: {
        owner: { select: { externalId: true, login: true, accountType: true } },
        ingestion: {
          select: {
            activeJobId: true,
            lastSuccessfulCommitSha: true,
            lastJobStatus: true,
            lastErrorCategory: true,
          },
        },
        codeAnalysisPromotion: {
          include: {
            run: true,
          },
        },
      },
    });

    if (targetExternalRepositoryId !== undefined && repositories.length === 0) {
      throw new GraphIntegrationError('graph_repository_not_found');
    }

    if (repositories.length === 0) {
      return [
        {
          scopeId,
          source: 'GITHUB',
          sourceScopeId: 'global',
          repositoryId: null,
          projectId: null,
          healthStatus: 'UNAVAILABLE',
          reconciliationMode: 'preserve',
          sourceRevision: null,
          errorCategory: 'github_repositories_unavailable',
          errorMessage: 'No discovered GitHub repositories are stored in Neon.',
          metadata: { repositoryCount: 0 },
          nodes: [],
          edges: [],
        },
      ];
    }

    const plans: SourceScopeSyncPlan[] = [];
    for (const repo of repositories) {
      const repoCanonicalKey = canonicalGitHubRepositoryKey(repo.id);
      const promotedRun = repo.codeAnalysisPromotion?.run ?? null;
      const hasUsableRun = Boolean(
        promotedRun && (promotedRun.status === 'COMPLETED' || promotedRun.status === 'PARTIAL'),
      );
      const sourceRevision = promotedRun && hasUsableRun
        ? `${promotedRun.id}:${promotedRun.commitSha}:${repo.remoteUpdatedAt?.toISOString() ?? '0'}`
        : `repo-only:${repo.pushedAt?.toISOString() ?? repo.discoveredAt.toISOString()}`;

      const repoNode: NormalizedGraphNode = {
        scopeId,
        nodeType: 'REPOSITORY',
        source: 'GITHUB',
        sourceEntityId: repo.id,
        externalId: repo.externalId.toString(),
        repositoryId: repo.id,
        projectId: null,
        canonicalKey: repoCanonicalKey,
        displayName: repo.fullName,
        description: repo.description,
        metadata: {
          repositoryId: repo.id,
          externalId: repo.externalId.toString(),
          name: repo.name,
          fullName: repo.fullName,
          ownerLogin: repo.owner.login,
          ownerAccountType: repo.owner.accountType,
          defaultBranch: repo.defaultBranch,
          primaryLanguage: repo.primaryLanguage,
          visibility: repo.visibility,
          private: repo.isPrivate,
          htmlUrl: repo.htmlUrl,
          archived: repo.archived,
          disabled: repo.disabled,
          codeIntelligenceAvailable: hasUsableRun,
          ...(promotedRun && hasUsableRun ? {
            commitSha: promotedRun.commitSha,
            analysisRunId: promotedRun.id,
            analysisStatus: promotedRun.status,
          } : {}),
        },
        sourceRevision: promotedRun && hasUsableRun ? promotedRun.commitSha : null,
      };

      if (!promotedRun || !hasUsableRun) {
        const latestRun = await this.prisma.codeAnalysisRun.findFirst({
          where: { repositoryId: repo.id },
          orderBy: { createdAt: 'desc' },
          select: { status: true, failureCategory: true },
        });
        const isFailed = latestRun?.status === 'FAILED' || repo.ingestion?.lastJobStatus === 'failed';
        const errorCategory = isFailed
          ? (latestRun?.failureCategory ?? repo.ingestion?.lastErrorCategory ?? 'phase3_analysis_unavailable')
          : 'phase3_analysis_pending';

        plans.push({
          scopeId,
          source: 'GITHUB',
          sourceScopeId: `repo:${repo.id}`,
          repositoryId: repo.id,
          projectId: null,
          healthStatus: isFailed ? 'UNAVAILABLE' : 'PENDING',
          reconciliationMode: 'preserve',
          sourceRevision,
          errorCategory,
          errorMessage: isFailed
            ? 'Code intelligence is unavailable because upstream ingestion or code analysis did not succeed.'
            : 'Phase 3 code analysis has not completed for this repository yet.',
          metadata: {
            repositoryFullName: repo.fullName,
            phase1RepositorySynced: true,
            phase3AnalysisAvailable: false,
            ingestionStatus: repo.ingestion?.lastJobStatus ?? null,
          },
          nodes: [repoNode],
          edges: [],
        });
        continue;
      }

      const nodes: NormalizedGraphNode[] = [repoNode];
      const edgesByKey = new Map<string, NormalizedGraphEdge>();
      const entityIdToCanonicalKey = new Map<string, string>();
      const fileKeyByPath = new Map<string, string>();
      const deferredFileSymbols: Array<{ path: string; symbolKey: string; entityType: string }> = [];

      let entityCursor: string | undefined;
      while (true) {
        const batch = await this.prisma.codeEntity.findMany({
          where: {
            runId: promotedRun.id,
            repositoryId: repo.id,
            ...(entityCursor ? { id: { gt: entityCursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: PAGE_SIZE,
          select: {
            id: true,
            identityKey: true,
            entityType: true,
            name: true,
            qualifiedName: true,
            path: true,
            startLine: true,
            endLine: true,
            language: true,
            visibility: true,
            extractorName: true,
            extractorVersion: true,
            metadata: true,
          },
        });
        if (batch.length === 0) break;
        entityCursor = batch[batch.length - 1]?.id;

        for (const entity of batch) {
          const canonicalKey = canonicalGitHubCodeEntityKey(repo.id, entity.identityKey);
          entityIdToCanonicalKey.set(entity.id, canonicalKey);
          const nodeType = mapCodeEntityTypeToGraphNodeType(entity.entityType);
          const sanitizedEntityMeta = sanitizeGraphMetadata(entity.metadata);
          const metadata: GraphJsonObject = {
            ...sanitizedEntityMeta,
            codeEntityId: entity.id,
            identityKey: entity.identityKey,
            originalEntityType: entity.entityType,
            qualifiedName: entity.qualifiedName ?? entity.name,
            path: entity.path,
            startLine: entity.startLine,
            endLine: entity.endLine,
            language: entity.language,
            visibility: entity.visibility,
            commitSha: promotedRun.commitSha,
            analysisRunId: promotedRun.id,
            extractorName: entity.extractorName,
            extractorVersion: entity.extractorVersion,
          };

          nodes.push({
            scopeId,
            nodeType,
            source: 'GITHUB',
            sourceEntityId: `${repo.id}:${entity.identityKey}`,
            externalId: entity.id,
            repositoryId: repo.id,
            projectId: null,
            canonicalKey,
            displayName: entity.qualifiedName ?? entity.name,
            description: null,
            metadata,
            sourceRevision: promotedRun.commitSha,
          });

          if (entity.entityType === 'FILE') {
            fileKeyByPath.set(entity.path, canonicalKey);
            const edgeKey = canonicalEdgeKey({
              edgeCategory: 'TECHNICAL',
              relationshipType: 'CONTAINS',
              sourceCanonicalKey: repoCanonicalKey,
              targetCanonicalKey: canonicalKey,
              evidenceType: 'repository_file_containment',
            });
            edgesByKey.set(edgeKey, {
              scopeId,
              sourceCanonicalKey: repoCanonicalKey,
              targetCanonicalKey: canonicalKey,
              relationshipType: 'CONTAINS',
              edgeCategory: 'TECHNICAL',
              source: 'GITHUB',
              repositoryId: repo.id,
              canonicalKey: edgeKey,
              evidenceType: 'repository_file_containment',
              evidence: {
                repositoryFullName: repo.fullName,
                filePath: entity.path,
                commitSha: promotedRun.commitSha,
              },
              confidence: 1.0,
              resolutionStatus: 'RESOLVED',
              metadata: { analysisRunId: promotedRun.id },
              sourceRevision: promotedRun.commitSha,
            });
          } else if (SYMBOL_PARENT_ELIGIBLE.has(entity.entityType)) {
            deferredFileSymbols.push({ path: entity.path, symbolKey: canonicalKey, entityType: entity.entityType });
          }
        }
        if (batch.length < PAGE_SIZE) break;
      }

      for (const item of deferredFileSymbols) {
        const fileKey = fileKeyByPath.get(item.path);
        if (!fileKey) continue;
        const edgeKey = canonicalEdgeKey({
          edgeCategory: 'TECHNICAL',
          relationshipType: 'DEFINES',
          sourceCanonicalKey: fileKey,
          targetCanonicalKey: item.symbolKey,
          evidenceType: 'file_symbol_definition',
        });
        edgesByKey.set(edgeKey, {
          scopeId,
          sourceCanonicalKey: fileKey,
          targetCanonicalKey: item.symbolKey,
          relationshipType: 'DEFINES',
          edgeCategory: 'TECHNICAL',
          source: 'GITHUB',
          repositoryId: repo.id,
          canonicalKey: edgeKey,
          evidenceType: 'file_symbol_definition',
          evidence: {
            filePath: item.path,
            originalEntityType: item.entityType,
            commitSha: promotedRun.commitSha,
          },
          confidence: 1.0,
          resolutionStatus: 'RESOLVED',
          metadata: { analysisRunId: promotedRun.id },
          sourceRevision: promotedRun.commitSha,
        });
      }

      let externalRelationships = 0;
      let unresolvedRelationships = 0;
      let ambiguousRelationships = 0;

      let relCursor: string | undefined;
      while (true) {
        const batch = await this.prisma.codeRelationship.findMany({
          where: {
            runId: promotedRun.id,
            repositoryId: repo.id,
            ...(relCursor ? { id: { gt: relCursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: PAGE_SIZE,
          select: {
            id: true,
            identityKey: true,
            sourceEntityId: true,
            targetEntityId: true,
            relationshipType: true,
            resolutionState: true,
            evidenceFilePath: true,
            evidenceStartLine: true,
            evidenceEndLine: true,
            extractorName: true,
            extractorVersion: true,
            metadata: true,
          },
        });
        if (batch.length === 0) break;
        relCursor = batch[batch.length - 1]?.id;

        for (const rel of batch) {
          if (rel.resolutionState === 'EXTERNAL') {
            externalRelationships += 1;
            continue;
          }
          if (rel.resolutionState === 'UNRESOLVED') {
            unresolvedRelationships += 1;
            continue;
          }
          if (rel.resolutionState === 'AMBIGUOUS') {
            ambiguousRelationships += 1;
            continue;
          }
          if (!rel.targetEntityId) continue;

          const sourceKey = entityIdToCanonicalKey.get(rel.sourceEntityId);
          const targetKey = entityIdToCanonicalKey.get(rel.targetEntityId);
          if (!sourceKey || !targetKey) continue;

          const mappedType = mapCodeRelationshipTypeToGraphRelationshipType(rel.relationshipType);
          const edgeKey = canonicalEdgeKey({
            edgeCategory: 'TECHNICAL',
            relationshipType: mappedType,
            sourceCanonicalKey: sourceKey,
            targetCanonicalKey: targetKey,
            evidenceType: 'code_analysis_relationship',
            discriminator: rel.identityKey,
          });
          edgesByKey.set(edgeKey, {
            scopeId,
            sourceCanonicalKey: sourceKey,
            targetCanonicalKey: targetKey,
            relationshipType: mappedType,
            edgeCategory: 'TECHNICAL',
            source: 'GITHUB',
            repositoryId: repo.id,
            canonicalKey: edgeKey,
            evidenceType: 'code_analysis_relationship',
            evidence: {
              filePath: rel.evidenceFilePath,
              startLine: rel.evidenceStartLine,
              endLine: rel.evidenceEndLine,
              originalRelationshipType: rel.relationshipType,
              extractorName: rel.extractorName,
              extractorVersion: rel.extractorVersion,
            },
            confidence: 1.0,
            resolutionStatus: 'RESOLVED',
            metadata: {
              ...sanitizeGraphMetadata(rel.metadata),
              codeRelationshipId: rel.id,
              commitSha: promotedRun.commitSha,
              analysisRunId: promotedRun.id,
            },
            sourceRevision: promotedRun.commitSha,
          });
        }
        if (batch.length < PAGE_SIZE) break;
      }

      const isPartial = promotedRun.status === 'PARTIAL';
      plans.push({
        scopeId,
        source: 'GITHUB',
        sourceScopeId: `repo:${repo.id}`,
        repositoryId: repo.id,
        projectId: null,
        healthStatus: isPartial ? 'PARTIAL' : 'SYNCED',
        reconciliationMode: isPartial ? 'partial' : 'complete',
        sourceRevision,
        errorCategory: isPartial ? 'phase3_partial_analysis' : null,
        errorMessage: null,
        metadata: {
          repositoryFullName: repo.fullName,
          commitSha: promotedRun.commitSha,
          analysisRunId: promotedRun.id,
          analysisStatus: promotedRun.status,
          externalRelationships,
          unresolvedRelationships,
          ambiguousRelationships,
        },
        nodes,
        edges: [...edgesByKey.values()],
      });
    }

    return plans;
  }
}
