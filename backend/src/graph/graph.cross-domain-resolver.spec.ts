import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveCrossDomainRelationships } from './graph.cross-domain-resolver.ts';

describe('Graph cross-domain relationship resolver (fixture-based)', () => {
  it('resolves explicit repository, sourceReference, file path, endpoint, and candidate/ambiguous symbol edges', () => {
    const output = resolveCrossDomainRelationships({
      scopeId: 'default',
      mnemaProjects: [
        {
          canonicalKey: 'mnema:project:p1',
          projectId: 'p1',
          name: 'Y',
          repository: 'https://github.com/monithsurya/samm',
        },
      ],
      documentContexts: [
        {
          nodeCanonicalKey: 'mnema:document:p1:d1',
          projectId: 'p1',
          projectCanonicalKey: 'mnema:project:p1',
          projectRepository: 'monithsurya/samm',
          externalId: 'd1',
          title: 'Code Intelligence Architecture',
          sourceReference: 'backend/src/github/github.controller.ts',
          metadata: { models: ['CodeAnalysisRun'] },
          markdown: [
            'Exposes `GET /github/repositories/:repositoryId/code-entities`.',
            'See `backend/src/github/github.code-analysis.service.ts` and `CodeEntity`.',
            'Also mentions ambiguous `SharedHelper` and missing `src/does/not/exist.ts`.',
          ].join('\n'),
        },
        {
          nodeCanonicalKey: 'mnema:document:p1:d2',
          projectId: 'p1',
          projectCanonicalKey: 'mnema:project:p1',
          projectRepository: 'monithsurya/samm',
          externalId: 'd2',
          title: 'Unrelated Governance Note',
          sourceReference: null,
          metadata: {},
          markdown: 'This prose discusses architecture, controllers, and ingestion concepts without explicit identifiers.',
        },
      ],
      githubNodes: [
        {
          canonicalKey: 'github:repository:r1',
          nodeType: 'REPOSITORY',
          repositoryId: 'r1',
          displayName: 'monithsurya/samm',
          path: null,
          repositoryFullName: 'monithsurya/samm',
        },
        {
          canonicalKey: 'github:code:r1:f-ctrl',
          nodeType: 'SOURCE_FILE',
          repositoryId: 'r1',
          displayName: 'backend/src/github/github.controller.ts',
          path: 'backend/src/github/github.controller.ts',
          repositoryFullName: 'monithsurya/samm',
        },
        {
          canonicalKey: 'github:code:r1:f-svc',
          nodeType: 'SOURCE_FILE',
          repositoryId: 'r1',
          displayName: 'backend/src/github/github.code-analysis.service.ts',
          path: 'backend/src/github/github.code-analysis.service.ts',
          repositoryFullName: 'monithsurya/samm',
        },
        {
          canonicalKey: 'github:code:r1:ep-1',
          nodeType: 'API_ENDPOINT',
          repositoryId: 'r1',
          displayName: 'GET /github/repositories/:repositoryId/code-entities',
          path: 'backend/src/github/github.controller.ts',
          repositoryFullName: 'monithsurya/samm',
        },
        {
          canonicalKey: 'github:code:r1:m-1',
          nodeType: 'DATABASE_MODEL',
          repositoryId: 'r1',
          displayName: 'CodeAnalysisRun',
          path: 'backend/prisma/schema.prisma',
          repositoryFullName: 'monithsurya/samm',
        },
        {
          canonicalKey: 'github:code:r1:m-2',
          nodeType: 'DATABASE_MODEL',
          repositoryId: 'r1',
          displayName: 'CodeEntity',
          path: 'backend/prisma/schema.prisma',
          repositoryFullName: 'monithsurya/samm',
        },
        {
          canonicalKey: 'github:code:r1:sym-a',
          nodeType: 'CLASS',
          repositoryId: 'r1',
          displayName: 'SharedHelper',
          path: 'backend/src/a.ts',
          repositoryFullName: 'monithsurya/samm',
        },
        {
          canonicalKey: 'github:code:r1:sym-b',
          nodeType: 'CLASS',
          repositoryId: 'r1',
          displayName: 'SharedHelper',
          path: 'backend/src/b.ts',
          repositoryFullName: 'monithsurya/samm',
        },
      ],
    });

    const repoImplements = output.edges.find(
      (e) => e.sourceCanonicalKey === 'github:repository:r1' && e.targetCanonicalKey === 'mnema:project:p1',
    );
    assert.equal(repoImplements?.relationshipType, 'IMPLEMENTS');
    assert.equal(repoImplements?.resolutionStatus, 'RESOLVED');
    assert.equal(repoImplements?.confidence, 1.0);

    const fileDoc = output.edges.find(
      (e) => e.targetCanonicalKey === 'github:code:r1:f-svc' && e.evidenceType === 'explicit_file_path',
    );
    assert.equal(fileDoc?.resolutionStatus, 'RESOLVED');

    const endpointDoc = output.edges.find(
      (e) => e.targetCanonicalKey === 'github:code:r1:ep-1' && e.evidenceType === 'explicit_endpoint_reference',
    );
    assert.equal(endpointDoc?.resolutionStatus, 'RESOLVED');

    const modelCandidate = output.edges.find(
      (e) => e.targetCanonicalKey === 'github:code:r1:m-2' && e.evidenceType === 'explicit_model_reference',
    );
    assert.equal(modelCandidate?.resolutionStatus, 'CANDIDATE');

    const ambiguousEdges = output.edges.filter((e) => e.resolutionStatus === 'AMBIGUOUS');
    assert.equal(ambiguousEdges.length, 2);

    assert.equal(
      output.edges.some((e) => e.sourceCanonicalKey === 'mnema:document:p1:d2'),
      false,
    );
    assert.equal(output.unresolvedReferenceCount, 1);
  });
});
