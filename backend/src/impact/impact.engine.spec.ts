import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ImpactEngine, type ImpactGraphReader } from './impact.engine.ts';
import type {
  ImpactGraphEdge,
  ImpactGraphNode,
  ImpactSourceFreshness,
} from './impact.types.ts';

function node(overrides: Partial<ImpactGraphNode> & Pick<ImpactGraphNode, 'id' | 'nodeType' | 'displayName'>): ImpactGraphNode {
  return {
    scopeId: 'default',
    source: 'GITHUB',
    repositoryId: 'repo-1',
    projectId: null,
    canonicalKey: `fixture:${overrides.id}`,
    sourceRevision: 'commit-1',
    status: 'ACTIVE',
    lastSeenAt: new Date('2026-12-16T00:00:00Z'),
    ...overrides,
  };
}

function edge(
  overrides: Partial<ImpactGraphEdge> &
    Pick<ImpactGraphEdge, 'id' | 'sourceNodeId' | 'targetNodeId' | 'relationshipType' | 'edgeCategory'>,
): ImpactGraphEdge {
  return {
    scopeId: 'default',
    source: overrides.edgeCategory === 'CROSS_DOMAIN'
      ? 'CROSS_DOMAIN'
      : overrides.edgeCategory === 'ORGANIZATIONAL'
        ? 'MNEMA'
        : 'GITHUB',
    repositoryId: overrides.edgeCategory === 'ORGANIZATIONAL' ? null : 'repo-1',
    evidenceType: 'fixture_evidence',
    evidence: { fixture: true },
    confidence: 1.0,
    resolutionStatus: 'RESOLVED',
    status: 'ACTIVE',
    sourceRevision: 'commit-1',
    ...overrides,
  };
}

function memoryReader(
  nodes: readonly ImpactGraphNode[],
  edges: readonly ImpactGraphEdge[],
): ImpactGraphReader {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  return {
    fetchIncidentEdges: async ({ scopeId, frontierNodeIds, includeStale, limit }) => {
      const frontier = new Set(frontierNodeIds);
      const matching = edges
        .filter((e) =>
          e.scopeId === scopeId &&
          e.status !== 'DELETED' &&
          (includeStale || e.status === 'ACTIVE') &&
          (frontier.has(e.sourceNodeId) || frontier.has(e.targetNodeId)),
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      const truncated = matching.length > limit;
      return {
        edges: truncated ? matching.slice(0, limit) : matching,
        truncated,
      };
    },
    fetchNodesByIds: async ({ scopeId, nodeIds, includeStale }) =>
      nodeIds
        .map((id) => nodeMap.get(id))
        .filter((n): n is ImpactGraphNode =>
          Boolean(n && n.scopeId === scopeId && n.status !== 'DELETED' && (includeStale || n.status === 'ACTIVE')),
        ),
    resolveSourceFreshnessBatch: async ({ nodes: targetNodes }) => {
      const out = new Map<string, ImpactSourceFreshness>();
      for (const item of targetNodes) {
        out.set(item.id, {
          source: item.source,
          sourceScopeId: item.repositoryId ? `repo:${item.repositoryId}` : 'project:p1',
          syncStatus: 'SYNCED',
          lastSuccessfulSyncAt: '2026-12-16T00:00:00.000Z',
          sourceRevision: item.sourceRevision,
          nodeStatus: item.status,
        });
      }
      return out;
    },
  };
}

describe('Phase 5 deterministic impact policy & traversal engine (synthetic fixtures)', () => {
  it('discovers direct and indirect impacts across technical and cross-domain edges with conservative min confidence', async () => {
    const model = node({ id: 'n-model', nodeType: 'DATABASE_MODEL', displayName: 'User' });
    const field = node({ id: 'n-field', nodeType: 'DATABASE_FIELD', displayName: 'User.email' });
    const serviceFn = node({ id: 'n-fn', nodeType: 'FUNCTION', displayName: 'createUser' });
    const endpoint = node({ id: 'n-ep', nodeType: 'API_ENDPOINT', displayName: 'POST /users' });
    const doc = node({
      id: 'n-doc',
      nodeType: 'DOCUMENT',
      source: 'MNEMA',
      repositoryId: null,
      projectId: 'proj-1',
      displayName: 'User API Spec',
    });

    const edges = [
      edge({ id: 'e1', sourceNodeId: 'n-model', targetNodeId: 'n-field', relationshipType: 'CONTAINS', edgeCategory: 'TECHNICAL', confidence: 1.0 }),
      edge({ id: 'e2', sourceNodeId: 'n-fn', targetNodeId: 'n-model', relationshipType: 'REFERENCES', edgeCategory: 'TECHNICAL', confidence: 0.9 }),
      edge({ id: 'e3', sourceNodeId: 'n-ep', targetNodeId: 'n-fn', relationshipType: 'EXPOSES', edgeCategory: 'TECHNICAL', confidence: 0.95 }),
      edge({ id: 'e4', sourceNodeId: 'n-doc', targetNodeId: 'n-ep', relationshipType: 'DOCUMENTS', edgeCategory: 'CROSS_DOMAIN', confidence: 0.8 }),
    ];

    const engine = new ImpactEngine();
    const result = await engine.analyze({
      scopeId: 'default',
      rootNode: model,
      changeType: 'MODIFY',
      maxDepth: 4,
      maxNodes: 100,
      includeStale: true,
      includeCandidateEdges: true,
      reader: memoryReader([model, field, serviceFn, endpoint, doc], edges),
    });

    assert.equal(result.directAffectedCount, 2);
    assert.equal(result.indirectAffectedCount, 2);
    assert.equal(result.findings.length, 4);

    const docFinding = result.findings.find((f) => f.affectedNode.id === 'n-doc');
    assert.ok(docFinding);
    assert.equal(docFinding.isDirect, false);
    assert.equal(docFinding.depth, 3);
    assert.equal(docFinding.confidence, 0.8);
    assert.equal(docFinding.classification, 'DOCUMENTATION_IMPACT');
    assert.equal(docFinding.relationshipPath.length, 3);
  });

  it('enforces edge direction and blocks non-propagating, unresolved, external, and sibling-bounce edges', async () => {
    const fnTarget = node({ id: 'n-fn', nodeType: 'FUNCTION', displayName: 'targetFn' });
    const caller = node({ id: 'n-caller', nodeType: 'FUNCTION', displayName: 'callerFn' });
    const callee = node({ id: 'n-callee', nodeType: 'FUNCTION', displayName: 'helperFn' });
    const doc = node({
      id: 'n-doc',
      nodeType: 'DOCUMENT',
      source: 'MNEMA',
      repositoryId: null,
      projectId: 'p1',
      displayName: 'Target Doc',
    });
    const unrelatedDoc = node({
      id: 'n-unrelated-doc',
      nodeType: 'DOCUMENT',
      source: 'MNEMA',
      repositoryId: null,
      projectId: 'p1',
      displayName: 'Related Note',
    });
    const otherCode = node({ id: 'n-other-code', nodeType: 'FUNCTION', displayName: 'otherFn' });
    const unresolvedNode = node({ id: 'n-unres', nodeType: 'FUNCTION', displayName: 'unresolvedTarget' });

    const edges = [
      edge({ id: 'e-in', sourceNodeId: 'n-caller', targetNodeId: 'n-fn', relationshipType: 'CALLS', edgeCategory: 'TECHNICAL' }),
      // Outgoing CALLS from root (n-fn -> n-callee): changing n-fn does not break n-callee
      edge({ id: 'e-out', sourceNodeId: 'n-fn', targetNodeId: 'n-callee', relationshipType: 'CALLS', edgeCategory: 'TECHNICAL' }),
      edge({ id: 'e-doc', sourceNodeId: 'n-doc', targetNodeId: 'n-fn', relationshipType: 'DOCUMENTS', edgeCategory: 'CROSS_DOMAIN' }),
      // RELATES_TO must not propagate
      edge({ id: 'e-relates', sourceNodeId: 'n-unrelated-doc', targetNodeId: 'n-doc', relationshipType: 'RELATES_TO', edgeCategory: 'ORGANIZATIONAL' }),
      // Sibling bounce: n-doc -> n-other-code via outgoing DOCUMENTS must not fire after entering n-doc via incoming DOCUMENTS
      edge({ id: 'e-sibling', sourceNodeId: 'n-doc', targetNodeId: 'n-other-code', relationshipType: 'DOCUMENTS', edgeCategory: 'CROSS_DOMAIN' }),
      // UNRESOLVED must not propagate
      edge({
        id: 'e-unres',
        sourceNodeId: 'n-unres',
        targetNodeId: 'n-fn',
        relationshipType: 'CALLS',
        edgeCategory: 'TECHNICAL',
        resolutionStatus: 'UNRESOLVED',
      }),
    ];

    const result = await new ImpactEngine().analyze({
      scopeId: 'default',
      rootNode: fnTarget,
      changeType: 'REMOVE',
      maxDepth: 4,
      maxNodes: 100,
      includeStale: true,
      includeCandidateEdges: true,
      reader: memoryReader([fnTarget, caller, callee, doc, unrelatedDoc, otherCode, unresolvedNode], edges),
    });

    const ids = result.findings.map((f) => f.affectedNode.id).sort();
    assert.deepEqual(ids, ['n-caller', 'n-doc']);
    assert.equal(result.findings.find((f) => f.affectedNode.id === 'n-caller')?.classification, 'BREAKING_DEPENDENCY');
    assert.ok(result.skippedNonPropagatingEdges >= 3);
  });

  it('handles cycles safely, preserves alternate paths, and prefers higher-confidence resolved paths at equal depth', async () => {
    const a = node({ id: 'n-a', nodeType: 'MODULE', displayName: 'ModuleA' });
    const b = node({ id: 'n-b', nodeType: 'MODULE', displayName: 'ModuleB' });
    const c = node({ id: 'n-c', nodeType: 'MODULE', displayName: 'ModuleC' });
    const d = node({ id: 'n-d', nodeType: 'MODULE', displayName: 'ModuleD' });

    const edges = [
      // Cycle A <-> B
      edge({ id: 'e1', sourceNodeId: 'n-b', targetNodeId: 'n-a', relationshipType: 'IMPORTS', edgeCategory: 'TECHNICAL', confidence: 0.9 }),
      edge({ id: 'e2', sourceNodeId: 'n-a', targetNodeId: 'n-b', relationshipType: 'IMPORTS', edgeCategory: 'TECHNICAL', confidence: 0.9 }),
      // Path 1 to D via B (confidence 0.5)
      edge({ id: 'e3', sourceNodeId: 'n-d', targetNodeId: 'n-b', relationshipType: 'IMPORTS', edgeCategory: 'TECHNICAL', confidence: 0.5 }),
      // Path 2 to D via C (confidence 0.95)
      edge({ id: 'e4', sourceNodeId: 'n-c', targetNodeId: 'n-a', relationshipType: 'IMPORTS', edgeCategory: 'TECHNICAL', confidence: 1.0 }),
      edge({ id: 'e5', sourceNodeId: 'n-d', targetNodeId: 'n-c', relationshipType: 'IMPORTS', edgeCategory: 'TECHNICAL', confidence: 0.95 }),
    ];

    const result = await new ImpactEngine().analyze({
      scopeId: 'default',
      rootNode: a,
      changeType: 'MODIFY',
      maxDepth: 5,
      maxNodes: 100,
      includeStale: true,
      includeCandidateEdges: true,
      reader: memoryReader([a, b, c, d], edges),
    });

    const dFinding = result.findings.find((f) => f.affectedNode.id === 'n-d');
    assert.ok(dFinding);
    assert.equal(dFinding.depth, 2);
    assert.equal(dFinding.confidence, 0.95);
    assert.equal(dFinding.alternatePathCount, 1);
    assert.equal(dFinding.alternatePaths.length, 1);
  });

  it('flags ambiguous, low-confidence candidate, and stale findings for manual review without cascading through ambiguous edges', async () => {
    const root = node({ id: 'n-root', nodeType: 'DATABASE_MODEL', displayName: 'Order' });
    const docAmbig = node({
      id: 'n-doc-ambig',
      nodeType: 'DOCUMENT',
      source: 'MNEMA',
      repositoryId: null,
      projectId: 'p1',
      displayName: 'Order Spec',
    });
    const downstream = node({
      id: 'n-downstream',
      nodeType: 'PROJECT',
      source: 'MNEMA',
      repositoryId: null,
      projectId: 'p1',
      displayName: 'Core Project',
    });
    const staleCaller = node({
      id: 'n-stale',
      nodeType: 'FUNCTION',
      displayName: 'legacyOrderFn',
      status: 'STALE',
    });
    const candDoc = node({
      id: 'n-cand',
      nodeType: 'DOCUMENT',
      source: 'MNEMA',
      repositoryId: null,
      projectId: 'p1',
      displayName: 'Candidate Note',
    });

    const edges = [
      edge({
        id: 'e-ambig',
        sourceNodeId: 'n-doc-ambig',
        targetNodeId: 'n-root',
        relationshipType: 'DOCUMENTS',
        edgeCategory: 'CROSS_DOMAIN',
        confidence: 0.45,
        resolutionStatus: 'AMBIGUOUS',
      }),
      edge({
        id: 'e-after-ambig',
        sourceNodeId: 'n-downstream',
        targetNodeId: 'n-doc-ambig',
        relationshipType: 'CONTAINS',
        edgeCategory: 'ORGANIZATIONAL',
      }),
      edge({
        id: 'e-stale',
        sourceNodeId: 'n-stale',
        targetNodeId: 'n-root',
        relationshipType: 'REFERENCES',
        edgeCategory: 'TECHNICAL',
        confidence: 0.9,
      }),
      edge({
        id: 'e-cand',
        sourceNodeId: 'n-cand',
        targetNodeId: 'n-root',
        relationshipType: 'DOCUMENTS',
        edgeCategory: 'CROSS_DOMAIN',
        confidence: 0.65,
        resolutionStatus: 'CANDIDATE',
      }),
    ];

    const result = await new ImpactEngine().analyze({
      scopeId: 'default',
      rootNode: root,
      changeType: 'MODIFY',
      maxDepth: 3,
      maxNodes: 100,
      includeStale: true,
      includeCandidateEdges: true,
      reader: memoryReader([root, docAmbig, downstream, staleCaller, candDoc], edges),
    });

    assert.equal(result.findings.some((f) => f.affectedNode.id === 'n-downstream'), false);
    assert.equal(result.ambiguousCount, 1);
    assert.equal(result.staleCount, 1);
    assert.equal(result.manualReviewCount, 3);

    const ambigFinding = result.findings.find((f) => f.affectedNode.id === 'n-doc-ambig');
    assert.equal(ambigFinding?.classification, 'AMBIGUOUS_REVIEW');
    assert.equal(ambigFinding?.triageBand, 'REVIEW');

    const candFinding = result.findings.find((f) => f.affectedNode.id === 'n-cand');
    assert.equal(candFinding?.classification, 'CANDIDATE_IMPACT');
    assert.equal(candFinding?.triageBand, 'REVIEW');
  });

  it('enforces maxDepth, maxNodes, and deterministic ordering across repeated runs', async () => {
    const nodes: ImpactGraphNode[] = [node({ id: 'n0', nodeType: 'CLASS', displayName: 'RootClass' })];
    const edges: ImpactGraphEdge[] = [];
    for (let i = 1; i <= 6; i += 1) {
      nodes.push(node({ id: `n${i}`, nodeType: 'CLASS', displayName: `SubClass${i}` }));
      edges.push(edge({
        id: `e${i}`,
        sourceNodeId: `n${i}`,
        targetNodeId: `n${i - 1}`,
        relationshipType: 'EXTENDS',
        edgeCategory: 'TECHNICAL',
      }));
    }

    const engine = new ImpactEngine();
    const reader = memoryReader(nodes, edges);
    const runA = await engine.analyze({
      scopeId: 'default',
      rootNode: nodes[0]!,
      changeType: 'MODIFY',
      maxDepth: 2,
      maxNodes: 10,
      includeStale: true,
      includeCandidateEdges: true,
      reader,
    });
    assert.deepEqual(runA.findings.map((f) => f.affectedNode.id), ['n1', 'n2']);

    const capped = await engine.analyze({
      scopeId: 'default',
      rootNode: nodes[0]!,
      changeType: 'MODIFY',
      maxDepth: 5,
      maxNodes: 3,
      includeStale: true,
      includeCandidateEdges: true,
      reader,
    });
    assert.equal(capped.findings.length, 3);
    assert.equal(capped.truncated, true);

    const runB = await engine.analyze({
      scopeId: 'default',
      rootNode: nodes[0]!,
      changeType: 'MODIFY',
      maxDepth: 5,
      maxNodes: 3,
      includeStale: true,
      includeCandidateEdges: true,
      reader,
    });
    assert.deepEqual(
      runA.findings.map((f) => [f.sortRank, f.affectedNode.id]),
      (await engine.analyze({
        scopeId: 'default',
        rootNode: nodes[0]!,
        changeType: 'MODIFY',
        maxDepth: 2,
        maxNodes: 10,
        includeStale: true,
        includeCandidateEdges: true,
        reader,
      })).findings.map((f) => [f.sortRank, f.affectedNode.id]),
    );
    assert.deepEqual(
      capped.findings.map((f) => [f.sortRank, f.affectedNode.id]),
      runB.findings.map((f) => [f.sortRank, f.affectedNode.id]),
    );
  });
});
