import {
  canonicalEdgeKey,
  normalizeRepositoryFullName,
} from './graph.identity.js';
import type {
  GraphNodeKind,
  MnemaDocumentContext,
  NormalizedGraphEdge,
} from './graph.types.js';

export interface CrossDomainGitHubNode {
  canonicalKey: string;
  nodeType: GraphNodeKind;
  repositoryId: string | null;
  displayName: string;
  path: string | null;
  repositoryFullName: string | null;
}

export interface CrossDomainMnemaProject {
  canonicalKey: string;
  projectId: string;
  name: string;
  repository: string | null;
}

export interface CrossDomainResolutionOutput {
  edges: NormalizedGraphEdge[];
  resolvedCount: number;
  candidateCount: number;
  ambiguousCount: number;
  unresolvedReferenceCount: number;
}

const FILE_PATH_PATTERN = /\b([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.@()-]+)+\.[A-Za-z0-9]{1,12})\b/g;
const ENDPOINT_PATTERN = /\b(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\s+(\/[A-Za-z0-9_/:.?&=-]*)/g;
const GITHUB_URL_REPO_PATTERN = /github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/gi;
const BACKTICK_TOKEN_PATTERN = /`([^`\n]{2,200})`/g;

function stringValues(value: unknown): string[] {
  if (typeof value === 'string' && value.trim().length > 0) return [value.trim()];
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim());
  }
  return [];
}

function normalizePathRef(raw: string): string {
  return raw.trim().replace(/^\.\//, '').replace(/^\/+/, '').replace(/#L\d+.*$/, '');
}

export function resolveCrossDomainRelationships(params: {
  scopeId: string;
  mnemaProjects: readonly CrossDomainMnemaProject[];
  documentContexts: readonly MnemaDocumentContext[];
  githubNodes: readonly CrossDomainGitHubNode[];
}): CrossDomainResolutionOutput {
  const { scopeId, mnemaProjects, documentContexts, githubNodes } = params;
  const edgesByKey = new Map<string, NormalizedGraphEdge>();

  const repoByFullName = new Map<string, CrossDomainGitHubNode>();
  const repoFullNameById = new Map<string, string>();
  const filesByExactPath = new Map<string, CrossDomainGitHubNode[]>();
  const allFileNodes: CrossDomainGitHubNode[] = [];
  const endpointsBySignature = new Map<string, CrossDomainGitHubNode[]>();
  const modelsByName = new Map<string, CrossDomainGitHubNode[]>();
  const symbolsByName = new Map<string, CrossDomainGitHubNode[]>();

  for (const node of githubNodes) {
    if (node.nodeType === 'REPOSITORY') {
      const normalized = normalizeRepositoryFullName(node.displayName);
      if (normalized) {
        repoByFullName.set(normalized, node);
        if (node.repositoryId) repoFullNameById.set(node.repositoryId, normalized);
      }
      continue;
    }
    if (node.nodeType === 'SOURCE_FILE' && node.path) {
      allFileNodes.push(node);
      const list = filesByExactPath.get(node.path) ?? [];
      list.push(node);
      filesByExactPath.set(node.path, list);
      continue;
    }
    if (node.nodeType === 'API_ENDPOINT') {
      const sig = node.displayName.trim().toUpperCase();
      const list = endpointsBySignature.get(sig) ?? [];
      list.push(node);
      endpointsBySignature.set(sig, list);
      continue;
    }
    if (node.nodeType === 'DATABASE_MODEL' || node.nodeType === 'DATABASE_TABLE') {
      const list = modelsByName.get(node.displayName) ?? [];
      list.push(node);
      modelsByName.set(node.displayName, list);
      continue;
    }
    if (
      node.nodeType === 'CLASS' ||
      node.nodeType === 'INTERFACE' ||
      node.nodeType === 'FUNCTION' ||
      node.nodeType === 'MODULE'
    ) {
      const shortName = node.displayName.split('.').at(-1) ?? node.displayName;
      if (shortName.length >= 4) {
        const list = symbolsByName.get(shortName) ?? [];
        list.push(node);
        symbolsByName.set(shortName, list);
      }
    }
  }

  const addEdge = (edge: NormalizedGraphEdge) => {
    const existing = edgesByKey.get(edge.canonicalKey);
    if (!existing || edge.confidence > existing.confidence) {
      edgesByKey.set(edge.canonicalKey, edge);
    }
  };

  for (const project of mnemaProjects) {
    if (!project.repository) continue;
    const normalizedRepo = normalizeRepositoryFullName(project.repository);
    if (!normalizedRepo) continue;
    const repoNode = repoByFullName.get(normalizedRepo);
    if (!repoNode) continue;

    const key = canonicalEdgeKey({
      edgeCategory: 'CROSS_DOMAIN',
      relationshipType: 'IMPLEMENTS',
      sourceCanonicalKey: repoNode.canonicalKey,
      targetCanonicalKey: project.canonicalKey,
      evidenceType: 'explicit_project_repository',
    });
    addEdge({
      scopeId,
      sourceCanonicalKey: repoNode.canonicalKey,
      targetCanonicalKey: project.canonicalKey,
      relationshipType: 'IMPLEMENTS',
      edgeCategory: 'CROSS_DOMAIN',
      source: 'CROSS_DOMAIN',
      repositoryId: repoNode.repositoryId,
      canonicalKey: key,
      evidenceType: 'explicit_project_repository',
      evidence: {
        projectName: project.name,
        declaredRepository: project.repository,
        matchedRepository: repoNode.displayName,
        resolutionMethod: 'exact_repository_name',
      },
      confidence: 1.0,
      resolutionStatus: 'RESOLVED',
      metadata: {
        projectId: project.projectId,
      },
      sourceRevision: null,
    });
  }

  let unresolvedReferenceCount = 0;

  const filterByProjectRepo = (
    candidates: readonly CrossDomainGitHubNode[],
    projectRepository: string | null,
  ): CrossDomainGitHubNode[] => {
    if (!projectRepository || candidates.length <= 1) return [...candidates];
    const normalized = normalizeRepositoryFullName(projectRepository);
    if (!normalized) return [...candidates];
    const scoped = candidates.filter((node) => {
      const fullName = node.repositoryFullName ?? (node.repositoryId ? repoFullNameById.get(node.repositoryId) : null);
      return fullName === normalized;
    });
    return scoped.length > 0 ? scoped : [...candidates];
  };

  const matchFilePath = (
    rawPath: string,
    projectRepository: string | null,
  ): CrossDomainGitHubNode[] => {
    const cleaned = normalizePathRef(rawPath);
    if (!cleaned || cleaned.includes('..')) return [];
    const exact = filterByProjectRepo(filesByExactPath.get(cleaned) ?? [], projectRepository);
    if (exact.length > 0) return exact;

    const suffixMatches = allFileNodes.filter(
      (node) => node.path !== null && node.path.endsWith(`/${cleaned}`),
    );
    return filterByProjectRepo(suffixMatches, projectRepository);
  };

  const emitDocMatches = (params: {
    doc: MnemaDocumentContext;
    matches: readonly CrossDomainGitHubNode[];
    evidenceType: string;
    matchedIdentifier: string;
    resolutionMethod: string;
    resolvedConfidence: number;
    singleAsCandidate?: boolean;
  }) => {
    if (params.matches.length === 0) {
      unresolvedReferenceCount += 1;
      return;
    }
    if (params.matches.length === 1 && params.matches[0]) {
      const target = params.matches[0];
      const status = params.singleAsCandidate ? 'CANDIDATE' : 'RESOLVED';
      const key = canonicalEdgeKey({
        edgeCategory: 'CROSS_DOMAIN',
        relationshipType: 'DOCUMENTS',
        sourceCanonicalKey: params.doc.nodeCanonicalKey,
        targetCanonicalKey: target.canonicalKey,
        evidenceType: params.evidenceType,
        discriminator: params.matchedIdentifier,
      });
      addEdge({
        scopeId,
        sourceCanonicalKey: params.doc.nodeCanonicalKey,
        targetCanonicalKey: target.canonicalKey,
        relationshipType: 'DOCUMENTS',
        edgeCategory: 'CROSS_DOMAIN',
        source: 'CROSS_DOMAIN',
        repositoryId: target.repositoryId,
        canonicalKey: key,
        evidenceType: params.evidenceType,
        evidence: {
          documentExternalId: params.doc.externalId,
          matchedIdentifier: params.matchedIdentifier,
          targetDisplayName: target.displayName,
          resolutionMethod: params.resolutionMethod,
          candidateCount: 1,
        },
        confidence: params.resolvedConfidence,
        resolutionStatus: status,
        metadata: { projectId: params.doc.projectId },
        sourceRevision: null,
      });
      return;
    }

    for (const target of params.matches.slice(0, 5)) {
      const key = canonicalEdgeKey({
        edgeCategory: 'CROSS_DOMAIN',
        relationshipType: 'DOCUMENTS',
        sourceCanonicalKey: params.doc.nodeCanonicalKey,
        targetCanonicalKey: target.canonicalKey,
        evidenceType: params.evidenceType,
        discriminator: `${params.matchedIdentifier}:ambiguous`,
      });
      addEdge({
        scopeId,
        sourceCanonicalKey: params.doc.nodeCanonicalKey,
        targetCanonicalKey: target.canonicalKey,
        relationshipType: 'DOCUMENTS',
        edgeCategory: 'CROSS_DOMAIN',
        source: 'CROSS_DOMAIN',
        repositoryId: target.repositoryId,
        canonicalKey: key,
        evidenceType: params.evidenceType,
        evidence: {
          documentExternalId: params.doc.externalId,
          matchedIdentifier: params.matchedIdentifier,
          targetDisplayName: target.displayName,
          resolutionMethod: params.resolutionMethod,
          candidateCount: params.matches.length,
        },
        confidence: 0.45,
        resolutionStatus: 'AMBIGUOUS',
        metadata: { projectId: params.doc.projectId },
        sourceRevision: null,
      });
    }
  };

  for (const doc of documentContexts) {
    if (doc.sourceReference) {
      const repoRef = normalizeRepositoryFullName(doc.sourceReference);
      if (repoRef && repoByFullName.has(repoRef)) {
        const repoNode = repoByFullName.get(repoRef);
        if (repoNode) {
          emitDocMatches({
            doc,
            matches: [repoNode],
            evidenceType: 'mnema_source_reference',
            matchedIdentifier: doc.sourceReference,
            resolutionMethod: 'explicit_source_reference_repository',
            resolvedConfidence: 0.95,
          });
        }
      } else {
        const fileMatches = matchFilePath(doc.sourceReference, doc.projectRepository);
        emitDocMatches({
          doc,
          matches: fileMatches,
          evidenceType: 'mnema_source_reference',
          matchedIdentifier: doc.sourceReference,
          resolutionMethod: 'explicit_source_reference_path',
          resolvedConfidence: 0.95,
        });
      }
    }

    for (const rawRepo of [
      ...stringValues(doc.metadata['repository']),
      ...stringValues(doc.metadata['repositories']),
    ]) {
      const normalized = normalizeRepositoryFullName(rawRepo);
      const repoNode = normalized ? repoByFullName.get(normalized) : undefined;
      emitDocMatches({
        doc,
        matches: repoNode ? [repoNode] : [],
        evidenceType: 'explicit_document_metadata',
        matchedIdentifier: rawRepo,
        resolutionMethod: 'metadata_repository',
        resolvedConfidence: 0.95,
      });
    }

    for (const rawPath of [
      ...stringValues(doc.metadata['files']),
      ...stringValues(doc.metadata['filePaths']),
      ...stringValues(doc.metadata['paths']),
    ]) {
      emitDocMatches({
        doc,
        matches: matchFilePath(rawPath, doc.projectRepository),
        evidenceType: 'explicit_document_metadata',
        matchedIdentifier: rawPath,
        resolutionMethod: 'metadata_file_path',
        resolvedConfidence: 0.95,
      });
    }

    for (const rawEndpoint of [
      ...stringValues(doc.metadata['endpoints']),
      ...stringValues(doc.metadata['routes']),
    ]) {
      const matches = filterByProjectRepo(
        endpointsBySignature.get(rawEndpoint.trim().toUpperCase()) ?? [],
        doc.projectRepository,
      );
      emitDocMatches({
        doc,
        matches,
        evidenceType: 'explicit_document_metadata',
        matchedIdentifier: rawEndpoint,
        resolutionMethod: 'metadata_endpoint',
        resolvedConfidence: 0.95,
      });
    }

    for (const rawModel of [
      ...stringValues(doc.metadata['models']),
      ...stringValues(doc.metadata['tables']),
    ]) {
      const matches = filterByProjectRepo(modelsByName.get(rawModel) ?? [], doc.projectRepository);
      emitDocMatches({
        doc,
        matches,
        evidenceType: 'explicit_document_metadata',
        matchedIdentifier: rawModel,
        resolutionMethod: 'metadata_model',
        resolvedConfidence: 0.95,
      });
    }

    const text = `${doc.title}\n${doc.markdown}`;
    const seenRepoMatches = new Set<string>();
    for (const match of text.matchAll(GITHUB_URL_REPO_PATTERN)) {
      const normalized = match[1] ? normalizeRepositoryFullName(match[1]) : null;
      if (!normalized || seenRepoMatches.has(normalized)) continue;
      seenRepoMatches.add(normalized);
      const repoNode = repoByFullName.get(normalized);
      emitDocMatches({
        doc,
        matches: repoNode ? [repoNode] : [],
        evidenceType: 'explicit_repository_reference',
        matchedIdentifier: normalized,
        resolutionMethod: 'github_url_reference',
        resolvedConfidence: 0.9,
      });
    }

    const seenEndpoints = new Set<string>();
    for (const match of text.matchAll(ENDPOINT_PATTERN)) {
      const signature = `${(match[1] ?? '').toUpperCase()} ${match[2] ?? ''}`.trim();
      if (seenEndpoints.has(signature)) continue;
      seenEndpoints.add(signature);
      const matches = filterByProjectRepo(
        endpointsBySignature.get(signature) ?? [],
        doc.projectRepository,
      );
      emitDocMatches({
        doc,
        matches,
        evidenceType: 'explicit_endpoint_reference',
        matchedIdentifier: signature,
        resolutionMethod: 'explicit_http_route_signature',
        resolvedConfidence: 0.9,
      });
    }

    const seenBackticks = new Set<string>();
    for (const match of text.matchAll(BACKTICK_TOKEN_PATTERN)) {
      const token = (match[1] ?? '').trim();
      if (!token || seenBackticks.has(token)) continue;
      seenBackticks.add(token);

      const repoName = normalizeRepositoryFullName(token);
      if (repoName && repoByFullName.has(repoName)) {
        const repoNode = repoByFullName.get(repoName);
        if (repoNode) {
          emitDocMatches({
            doc,
            matches: [repoNode],
            evidenceType: 'explicit_repository_reference',
            matchedIdentifier: token,
            resolutionMethod: 'backtick_repository_name',
            resolvedConfidence: 0.9,
          });
        }
        continue;
      }

      if (FILE_PATH_PATTERN.test(token)) {
        FILE_PATH_PATTERN.lastIndex = 0;
        if (!token.startsWith('http://') && !token.startsWith('https://')) {
          emitDocMatches({
            doc,
            matches: matchFilePath(token, doc.projectRepository),
            evidenceType: 'explicit_file_path',
            matchedIdentifier: token,
            resolutionMethod: 'backtick_file_path',
            resolvedConfidence: 0.85,
          });
        }
        continue;
      }

      if (/^[A-Z][A-Za-z0-9_]{3,80}$/.test(token)) {
        const modelMatches = filterByProjectRepo(modelsByName.get(token) ?? [], doc.projectRepository);
        if (modelMatches.length > 0) {
          emitDocMatches({
            doc,
            matches: modelMatches,
            evidenceType: 'explicit_model_reference',
            matchedIdentifier: token,
            resolutionMethod: 'backtick_database_model',
            resolvedConfidence: 0.7,
            singleAsCandidate: true,
          });
          continue;
        }
        const symbolMatches = filterByProjectRepo(symbolsByName.get(token) ?? [], doc.projectRepository);
        if (symbolMatches.length > 0) {
          emitDocMatches({
            doc,
            matches: symbolMatches,
            evidenceType: 'explicit_symbol_reference',
            matchedIdentifier: token,
            resolutionMethod: 'backtick_code_symbol',
            resolvedConfidence: 0.65,
            singleAsCandidate: true,
          });
        }
      }
    }
  }

  let resolvedCount = 0;
  let candidateCount = 0;
  let ambiguousCount = 0;
  for (const edge of edgesByKey.values()) {
    if (edge.resolutionStatus === 'RESOLVED') resolvedCount += 1;
    else if (edge.resolutionStatus === 'CANDIDATE') candidateCount += 1;
    else if (edge.resolutionStatus === 'AMBIGUOUS') ambiguousCount += 1;
  }

  return {
    edges: [...edgesByKey.values()],
    resolvedCount,
    candidateCount,
    ambiguousCount,
    unresolvedReferenceCount,
  };
}
