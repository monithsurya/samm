import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service.ts';
import { GitHubGraphAdapter } from './graph.github-adapter.ts';
import {
  canonicalEdgeKey,
  canonicalGitHubCodeEntityKey,
  canonicalGitHubRepositoryKey,
  deterministicGraphEdgeId,
  deterministicGraphNodeId,
  normalizeRepositoryFullName,
  sanitizeGraphMetadata,
} from './graph.identity.ts';
import { MnemaGraphAdapter } from './graph.mnema-adapter.ts';

describe('Graph source adapters and canonical identity (fixture-based)', () => {
  it('normalizes canonical keys, deterministic IDs, and strips secret fields from metadata', () => {
    assert.equal(
      deterministicGraphNodeId('default', 'github:repository:repo-1'),
      deterministicGraphNodeId('default', 'github:repository:repo-1'),
    );
    assert.notEqual(
      deterministicGraphNodeId('scope-a', 'github:repository:repo-1'),
      deterministicGraphNodeId('scope-b', 'github:repository:repo-1'),
    );
    assert.equal(
      deterministicGraphEdgeId('default', canonicalEdgeKey({
        edgeCategory: 'CROSS_DOMAIN',
        relationshipType: 'DOCUMENTS',
        sourceCanonicalKey: 'mnema:document:p1:d1',
        targetCanonicalKey: 'github:repository:r1',
        evidenceType: 'explicit_repository_reference',
      })),
      deterministicGraphEdgeId('default', canonicalEdgeKey({
        edgeCategory: 'CROSS_DOMAIN',
        relationshipType: 'DOCUMENTS',
        sourceCanonicalKey: 'mnema:document:p1:d1',
        targetCanonicalKey: 'github:repository:r1',
        evidenceType: 'explicit_repository_reference',
      })),
    );
    assert.equal(normalizeRepositoryFullName('https://github.com/MonithSurya/samm.git/'), 'monithsurya/samm');
    const sanitized = sanitizeGraphMetadata({
      safeField: 'ok',
      apiToken: 'should-be-stripped',
      ciphertext: 'secret-bytes',
      nested: { privateKey: 'pem', branch: 'main' },
    });
    assert.equal(sanitized['safeField'], 'ok');
    assert.equal('apiToken' in sanitized, false);
    assert.equal('ciphertext' in sanitized, false);
    const nested = sanitized['nested'];
    assert.ok(typeof nested === 'object' && nested !== null && !Array.isArray(nested));
    assert.equal('privateKey' in nested, false);
    assert.equal(nested['branch'], 'main');
  });

  it('normalizes promoted GitHub Phase 3 entities and relationships without re-fetching GitHub', async () => {
    let entityServed = false;
    let relServed = false;
    const prisma = {
      gitHubRepository: {
        findMany: async () => [
          {
            id: 'repo-1',
            externalId: 101n,
            name: 'samm',
            fullName: 'monithsurya/samm',
            description: 'Fixture repository',
            defaultBranch: 'main',
            primaryLanguage: 'TypeScript',
            visibility: 'private',
            isPrivate: true,
            htmlUrl: 'https://github.com/monithsurya/samm',
            archived: false,
            disabled: false,
            remoteUpdatedAt: new Date('2026-12-16T00:00:00Z'),
            pushedAt: new Date('2026-12-16T00:00:00Z'),
            discoveredAt: new Date('2026-12-16T00:00:00Z'),
            owner: { externalId: 1n, login: 'monithsurya', accountType: 'User' },
            ingestion: { activeJobId: 'ing-1', lastSuccessfulCommitSha: 'abc1234', lastJobStatus: 'completed', lastErrorCategory: null },
            codeAnalysisPromotion: {
              run: { id: 'run-1', commitSha: 'abc1234', status: 'COMPLETED' },
            },
          },
        ],
      },
      codeEntity: {
        findMany: async () => {
          if (entityServed) return [];
          entityServed = true;
          return [
            {
              id: 'ce-file',
              identityKey: 'id-file',
              entityType: 'FILE',
              name: 'users.controller.ts',
              qualifiedName: 'backend/src/users.controller.ts',
              path: 'backend/src/users.controller.ts',
              startLine: null,
              endLine: null,
              language: 'typescript',
              visibility: null,
              extractorName: 'ts',
              extractorVersion: '6',
              metadata: null,
            },
            {
              id: 'ce-endpoint',
              identityKey: 'id-endpoint',
              entityType: 'API_ENDPOINT',
              name: 'GET /users',
              qualifiedName: 'GET /users',
              path: 'backend/src/users.controller.ts',
              startLine: 10,
              endLine: 10,
              language: 'typescript',
              visibility: null,
              extractorName: 'framework',
              extractorVersion: '1',
              metadata: { httpMethod: 'GET', routePath: '/users' },
            },
          ];
        },
      },
      codeRelationship: {
        findMany: async () => {
          if (relServed) return [];
          relServed = true;
          return [
            {
              id: 'cr-1',
              identityKey: 'rel-1',
              sourceEntityId: 'ce-file',
              targetEntityId: 'ce-endpoint',
              relationshipType: 'DECLARES_ENDPOINT',
              resolutionState: 'RESOLVED',
              evidenceFilePath: 'backend/src/users.controller.ts',
              evidenceStartLine: 10,
              evidenceEndLine: 10,
              extractorName: 'framework',
              extractorVersion: '1',
              metadata: null,
            },
            {
              id: 'cr-ext',
              identityKey: 'rel-ext',
              sourceEntityId: 'ce-file',
              targetEntityId: null,
              relationshipType: 'IMPORTS_FILE',
              resolutionState: 'EXTERNAL',
              evidenceFilePath: 'backend/src/users.controller.ts',
              evidenceStartLine: 1,
              evidenceEndLine: 1,
              extractorName: 'ts',
              extractorVersion: '6',
              metadata: null,
            },
          ];
        },
      },
    } as unknown as PrismaService;

    const plans = await new GitHubGraphAdapter(prisma).extractPlans('default');
    assert.equal(plans.length, 1);
    const plan = plans[0];
    assert.ok(plan);
    assert.equal(plan.healthStatus, 'SYNCED');
    assert.equal(plan.reconciliationMode, 'complete');
    assert.equal(plan.nodes.length, 3);
    assert.ok(plan.nodes.some((n) => n.canonicalKey === canonicalGitHubRepositoryKey('repo-1') && n.nodeType === 'REPOSITORY'));
    assert.ok(plan.nodes.some((n) => n.canonicalKey === canonicalGitHubCodeEntityKey('repo-1', 'id-endpoint') && n.nodeType === 'API_ENDPOINT'));
    assert.equal(plan.edges.some((e) => e.relationshipType === 'CONTAINS'), true);
    assert.equal(plan.edges.some((e) => e.relationshipType === 'DEFINES'), true);
    assert.equal(plan.metadata['externalRelationships'], 1);
  });

  it('records GitHub repository as UNAVAILABLE/preserve when rate-limited ingestion left Phase 3 incomplete', async () => {
    const prisma = {
      gitHubRepository: {
        findMany: async () => [
          {
            id: 'repo-rate-limited',
            externalId: 202n,
            name: 'samm',
            fullName: 'monithsurya/samm',
            description: null,
            defaultBranch: 'main',
            primaryLanguage: 'TypeScript',
            visibility: 'private',
            isPrivate: true,
            htmlUrl: 'https://github.com/monithsurya/samm',
            archived: false,
            disabled: false,
            remoteUpdatedAt: null,
            pushedAt: null,
            discoveredAt: new Date('2026-12-16T00:00:00Z'),
            owner: { externalId: 1n, login: 'monithsurya', accountType: 'User' },
            ingestion: { activeJobId: null, lastSuccessfulCommitSha: null, lastJobStatus: 'failed', lastErrorCategory: 'rate_limited' },
            codeAnalysisPromotion: null,
          },
        ],
      },
      codeAnalysisRun: {
        findFirst: async () => null,
      },
    } as unknown as PrismaService;

    const plans = await new GitHubGraphAdapter(prisma).extractPlans('default');
    assert.equal(plans.length, 1);
    assert.equal(plans[0]?.healthStatus, 'UNAVAILABLE');
    assert.equal(plans[0]?.reconciliationMode, 'preserve');
    assert.equal(plans[0]?.errorCategory, 'rate_limited');
    assert.equal(plans[0]?.nodes.length, 1);
    assert.equal(plans[0]?.nodes[0]?.nodeType, 'REPOSITORY');
    assert.equal(plans[0]?.edges.length, 0);
  });

  it('normalizes Mnema projects, nested folders, documents, explicit doc refs, and never stores raw markdown', async () => {
    const prisma = {
      mnemaProject: {
        findMany: async () => [
          {
            id: 'proj-1',
            externalId: 'mnema-p1',
            name: 'Y',
            repository: 'monithsurya/samm',
            metadata: { owner: 'platform' },
            syncedAt: new Date('2026-12-16T01:00:00Z'),
          },
        ],
      },
      mnemaSyncRun: {
        findFirst: async () => ({ runKey: 'run-1', status: 'complete', finishedAt: new Date('2026-12-16T01:05:00Z') }),
      },
      mnemaFolder: {
        findMany: async () => [
          {
            id: 'f-1',
            externalId: 'folder-arch',
            projectId: 'proj-1',
            parentExternalId: null,
            name: 'Architecture',
            path: '/Architecture',
            metadata: {},
            syncedAt: new Date('2026-12-16T01:00:00Z'),
          },
        ],
      },
      mnemaDocument: {
        findMany: async () => [
          {
            id: 'd-1',
            externalId: 'doc-api',
            projectId: 'proj-1',
            folderId: 'f-1',
            folderExternalId: 'folder-arch',
            title: 'API Design',
            markdown: 'See [[doc-adr]] and secret=super-secret-value',
            contentHash: 'hash-1',
            sourceReference: 'backend/src/users.controller.ts',
            metadata: { relatedDocumentIds: ['doc-adr'] },
            remoteUpdatedAt: new Date('2026-12-16T01:00:00Z'),
            syncedAt: new Date('2026-12-16T01:00:00Z'),
            _count: { versions: 1 },
            versions: [{ id: 'v-1', externalId: 'ver-1', label: 'v1', contentHash: 'hash-1', remoteCreatedAt: null }],
          },
          {
            id: 'd-2',
            externalId: 'doc-adr',
            projectId: 'proj-1',
            folderId: 'f-1',
            folderExternalId: 'folder-arch',
            title: 'ADR 001',
            markdown: 'Decision record text',
            contentHash: 'hash-2',
            sourceReference: null,
            metadata: { kind: 'decision' },
            remoteUpdatedAt: null,
            syncedAt: new Date('2026-12-16T01:00:00Z'),
            _count: { versions: 0 },
            versions: [],
          },
        ],
      },
    } as unknown as PrismaService;

    const result = await new MnemaGraphAdapter(prisma).extractPlans('default');
    assert.equal(result.plans.length, 1);
    const plan = result.plans[0];
    assert.ok(plan);
    assert.equal(plan.healthStatus, 'SYNCED');
    assert.ok(plan.nodes.some((n) => n.nodeType === 'PROJECT'));
    assert.ok(plan.nodes.some((n) => n.nodeType === 'FOLDER'));
    assert.ok(plan.nodes.some((n) => n.nodeType === 'DOCUMENT' && n.externalId === 'doc-api'));
    assert.ok(plan.nodes.some((n) => n.nodeType === 'DECISION' && n.externalId === 'doc-adr'));
    assert.equal(JSON.stringify(plan.nodes).includes('super-secret-value'), false);
    assert.ok(plan.edges.some((e) => e.relationshipType === 'REFERENCES' && e.evidenceType === 'mnema_explicit_doc_link'));
    assert.ok(plan.edges.some((e) => e.relationshipType === 'RELATES_TO' && e.evidenceType === 'mnema_metadata_relation'));
  });
});
