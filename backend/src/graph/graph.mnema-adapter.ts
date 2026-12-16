import type { PrismaService } from '../prisma/prisma.service.js';
import {
  canonicalEdgeKey,
  canonicalMnemaDocumentKey,
  canonicalMnemaFolderKey,
  canonicalMnemaProjectKey,
  sanitizeGraphMetadata,
} from './graph.identity.js';
import type {
  GraphJsonObject,
  GraphNodeKind,
  MnemaAdapterResult,
  MnemaDocumentContext,
  NormalizedGraphEdge,
  NormalizedGraphNode,
  SourceScopeSyncPlan,
} from './graph.types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function explicitDocumentNodeType(metadata: Record<string, unknown>): GraphNodeKind {
  const raw = metadata['kind'] ?? metadata['type'] ?? metadata['documentType'];
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'decision' || lower === 'adr') return 'DECISION';
    if (lower === 'workflow') return 'WORKFLOW';
  }
  return 'DOCUMENT';
}

function stringList(value: unknown): string[] {
  if (typeof value === 'string' && value.trim().length > 0) return [value.trim()];
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim());
  }
  return [];
}

function extractExplicitInternalDocRefs(markdown: string): string[] {
  const refs = new Set<string>();
  for (const match of markdown.matchAll(/\[\[([A-Za-z0-9_.:-]{2,128})\]\]/g)) {
    if (match[1]) refs.add(match[1]);
  }
  for (const match of markdown.matchAll(/\bmnema:\/\/(?:doc|document)\/([A-Za-z0-9_.:-]{2,128})\b/gi)) {
    if (match[1]) refs.add(match[1]);
  }
  return [...refs];
}

export class MnemaGraphAdapter {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = prisma;
  }

  async extractPlans(scopeId: string): Promise<MnemaAdapterResult> {
    const [projects, latestSyncRun] = await Promise.all([
      this.prisma.mnemaProject.findMany({
        orderBy: { externalId: 'asc' },
      }),
      this.prisma.mnemaSyncRun.findFirst({
        orderBy: { startedAt: 'desc' },
        select: { runKey: true, status: true, finishedAt: true },
      }),
    ]);

    if (projects.length === 0) {
      const failed = latestSyncRun?.status === 'failed';
      return {
        plans: [
          {
            scopeId,
            source: 'MNEMA',
            sourceScopeId: 'global',
            repositoryId: null,
            projectId: null,
            healthStatus: failed ? 'FAILED' : 'UNAVAILABLE',
            reconciliationMode: 'preserve',
            sourceRevision: null,
            errorCategory: failed ? 'mnema_sync_failed' : 'mnema_projects_unavailable',
            errorMessage: failed
              ? 'Latest Mnema synchronization run failed with no persisted projects.'
              : 'No Mnema projects are persisted in Neon yet.',
            metadata: {
              projectCount: 0,
              latestMnemaRunStatus: latestSyncRun?.status ?? null,
            },
            nodes: [],
            edges: [],
          },
        ],
        documentContexts: [],
      };
    }

    const plans: SourceScopeSyncPlan[] = [];
    const documentContexts: MnemaDocumentContext[] = [];

    for (const project of projects) {
      const [folders, documents] = await Promise.all([
        this.prisma.mnemaFolder.findMany({
          where: { projectId: project.id },
          orderBy: { externalId: 'asc' },
        }),
        this.prisma.mnemaDocument.findMany({
          where: { projectId: project.id },
          orderBy: { externalId: 'asc' },
          include: {
            _count: { select: { versions: true } },
            versions: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: {
                id: true,
                externalId: true,
                label: true,
                contentHash: true,
                remoteCreatedAt: true,
              },
            },
          },
        }),
      ]);

      const projectKey = canonicalMnemaProjectKey(project.id);
      const maxDocSyncMs = documents.reduce(
        (max, doc) => Math.max(max, doc.syncedAt.getTime()),
        project.syncedAt.getTime(),
      );
      const sourceRevision = `${project.syncedAt.toISOString()}:${folders.length}:${documents.length}:${maxDocSyncMs}`;

      const nodes: NormalizedGraphNode[] = [
        {
          scopeId,
          nodeType: 'PROJECT',
          source: 'MNEMA',
          sourceEntityId: project.id,
          externalId: project.externalId,
          repositoryId: null,
          projectId: project.id,
          canonicalKey: projectKey,
          displayName: project.name,
          description: null,
          metadata: {
            ...sanitizeGraphMetadata(project.metadata),
            projectId: project.id,
            externalId: project.externalId,
            repository: project.repository,
            syncedAt: project.syncedAt.toISOString(),
          },
          sourceRevision,
        },
      ];
      const edgesByKey = new Map<string, NormalizedGraphEdge>();
      const folderKeyByExternalId = new Map<string, string>();

      for (const folder of folders) {
        const folderKey = canonicalMnemaFolderKey(project.id, folder.externalId);
        folderKeyByExternalId.set(folder.externalId, folderKey);
        nodes.push({
          scopeId,
          nodeType: 'FOLDER',
          source: 'MNEMA',
          sourceEntityId: folder.id,
          externalId: folder.externalId,
          repositoryId: null,
          projectId: project.id,
          canonicalKey: folderKey,
          displayName: folder.name,
          description: folder.path,
          metadata: {
            ...sanitizeGraphMetadata(folder.metadata),
            folderId: folder.id,
            externalId: folder.externalId,
            parentExternalId: folder.parentExternalId,
            path: folder.path,
          },
          sourceRevision: folder.syncedAt.toISOString(),
        });
      }

      for (const folder of folders) {
        const childKey = canonicalMnemaFolderKey(project.id, folder.externalId);
        const parentKey = folder.parentExternalId
          ? (folderKeyByExternalId.get(folder.parentExternalId) ?? projectKey)
          : projectKey;
        const edgeKey = canonicalEdgeKey({
          edgeCategory: 'ORGANIZATIONAL',
          relationshipType: 'CONTAINS',
          sourceCanonicalKey: parentKey,
          targetCanonicalKey: childKey,
          evidenceType: 'mnema_folder_hierarchy',
        });
        edgesByKey.set(edgeKey, {
          scopeId,
          sourceCanonicalKey: parentKey,
          targetCanonicalKey: childKey,
          relationshipType: 'CONTAINS',
          edgeCategory: 'ORGANIZATIONAL',
          source: 'MNEMA',
          repositoryId: null,
          canonicalKey: edgeKey,
          evidenceType: 'mnema_folder_hierarchy',
          evidence: {
            projectId: project.id,
            folderExternalId: folder.externalId,
            parentExternalId: folder.parentExternalId,
          },
          confidence: 1.0,
          resolutionStatus: 'RESOLVED',
          metadata: {},
          sourceRevision: folder.syncedAt.toISOString(),
        });
      }

      const docKeyByExternalId = new Map<string, string>();
      for (const doc of documents) {
        const docKey = canonicalMnemaDocumentKey(project.id, doc.externalId);
        docKeyByExternalId.set(doc.externalId, docKey);
      }

      for (const doc of documents) {
        const docKey = canonicalMnemaDocumentKey(project.id, doc.externalId);
        const rawMeta = isRecord(doc.metadata) ? doc.metadata : {};
        const nodeType = explicitDocumentNodeType(rawMeta);
        const latestVersion = doc.versions[0] ?? null;
        const metadata: GraphJsonObject = {
          ...sanitizeGraphMetadata(rawMeta),
          documentId: doc.id,
          externalId: doc.externalId,
          contentHash: doc.contentHash,
          sourceReference: doc.sourceReference,
          folderExternalId: doc.folderExternalId,
          remoteUpdatedAt: doc.remoteUpdatedAt?.toISOString() ?? null,
          versionCount: doc._count.versions,
          ...(latestVersion ? {
            latestVersionId: latestVersion.id,
            latestVersionExternalId: latestVersion.externalId,
            latestVersionLabel: latestVersion.label,
            latestVersionContentHash: latestVersion.contentHash,
          } : {}),
        };

        nodes.push({
          scopeId,
          nodeType,
          source: 'MNEMA',
          sourceEntityId: doc.id,
          externalId: doc.externalId,
          repositoryId: null,
          projectId: project.id,
          canonicalKey: docKey,
          displayName: doc.title,
          description: null,
          metadata,
          sourceRevision: doc.contentHash,
        });

        const containerKey = doc.folderExternalId
          ? (folderKeyByExternalId.get(doc.folderExternalId) ?? projectKey)
          : projectKey;
        const hierarchyEdgeKey = canonicalEdgeKey({
          edgeCategory: 'ORGANIZATIONAL',
          relationshipType: 'CONTAINS',
          sourceCanonicalKey: containerKey,
          targetCanonicalKey: docKey,
          evidenceType: 'mnema_document_hierarchy',
        });
        edgesByKey.set(hierarchyEdgeKey, {
          scopeId,
          sourceCanonicalKey: containerKey,
          targetCanonicalKey: docKey,
          relationshipType: 'CONTAINS',
          edgeCategory: 'ORGANIZATIONAL',
          source: 'MNEMA',
          repositoryId: null,
          canonicalKey: hierarchyEdgeKey,
          evidenceType: 'mnema_document_hierarchy',
          evidence: {
            projectId: project.id,
            documentExternalId: doc.externalId,
            folderExternalId: doc.folderExternalId,
          },
          confidence: 1.0,
          resolutionStatus: 'RESOLVED',
          metadata: {},
          sourceRevision: doc.contentHash,
        });

        const addDocRefEdge = (
          targetExternalId: string,
          relationshipType: 'REFERENCES' | 'DEPENDS_ON' | 'RELATES_TO',
          evidenceType: string,
        ) => {
          const targetKey = docKeyByExternalId.get(targetExternalId);
          if (!targetKey || targetKey === docKey) return;
          const edgeKey = canonicalEdgeKey({
            edgeCategory: 'ORGANIZATIONAL',
            relationshipType,
            sourceCanonicalKey: docKey,
            targetCanonicalKey: targetKey,
            evidenceType,
          });
          edgesByKey.set(edgeKey, {
            scopeId,
            sourceCanonicalKey: docKey,
            targetCanonicalKey: targetKey,
            relationshipType,
            edgeCategory: 'ORGANIZATIONAL',
            source: 'MNEMA',
            repositoryId: null,
            canonicalKey: edgeKey,
            evidenceType,
            evidence: {
              sourceDocumentExternalId: doc.externalId,
              targetDocumentExternalId: targetExternalId,
            },
            confidence: 0.95,
            resolutionStatus: 'RESOLVED',
            metadata: {},
            sourceRevision: doc.contentHash,
          });
        };

        for (const targetId of stringList(rawMeta['dependsOnDocumentIds'])) {
          addDocRefEdge(targetId, 'DEPENDS_ON', 'mnema_metadata_dependency');
        }
        for (const targetId of stringList(rawMeta['relatedDocumentIds'])) {
          addDocRefEdge(targetId, 'RELATES_TO', 'mnema_metadata_relation');
        }
        for (const targetId of stringList(rawMeta['parentDocumentId'])) {
          addDocRefEdge(targetId, 'REFERENCES', 'mnema_metadata_reference');
        }
        for (const targetId of extractExplicitInternalDocRefs(doc.markdown)) {
          addDocRefEdge(targetId, 'REFERENCES', 'mnema_explicit_doc_link');
        }

        documentContexts.push({
          nodeCanonicalKey: docKey,
          projectId: project.id,
          projectCanonicalKey: projectKey,
          projectRepository: project.repository,
          externalId: doc.externalId,
          title: doc.title,
          sourceReference: doc.sourceReference,
          metadata: rawMeta,
          markdown: doc.markdown,
        });
      }

      const isPartial = latestSyncRun?.status === 'partial';
      plans.push({
        scopeId,
        source: 'MNEMA',
        sourceScopeId: `project:${project.id}`,
        repositoryId: null,
        projectId: project.id,
        healthStatus: isPartial ? 'PARTIAL' : 'SYNCED',
        reconciliationMode: isPartial ? 'partial' : 'complete',
        sourceRevision,
        errorCategory: isPartial ? 'mnema_partial_sync' : null,
        errorMessage: null,
        metadata: {
          projectExternalId: project.externalId,
          projectName: project.name,
          folders: folders.length,
          documents: documents.length,
          latestMnemaRunStatus: latestSyncRun?.status ?? null,
        },
        nodes,
        edges: [...edgesByKey.values()],
      });
    }

    return { plans, documentContexts };
  }
}
