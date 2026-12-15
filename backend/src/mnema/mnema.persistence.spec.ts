import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { persistCompleteDocument, persistVersion } from './mnema.persistence.ts';

describe('Mnema persistence safeguards', () => {
  it('refuses incomplete document content before any database write', async () => {
    let writes = 0;
    const fake = {
      mnemaDocument: {
        findUnique: async () => null,
        upsert: async () => { writes += 1; return {}; },
      },
      mnemaDocumentVersion: { upsert: async () => ({}) },
    };
    await assert.rejects(
      persistCompleteDocument(fake as never, {
        projectId: 'project-db-id', externalId: 'doc-1', title: 'Runbook',
        markdown: undefined as unknown as string, metadata: {},
      }),
      /incomplete_document/,
    );
    assert.equal(writes, 0);
  });

  it('keeps an existing newer document when the incoming version is older or has no timestamp', async () => {
    let writes = 0;
    const newer = { id: 'local-doc', remoteUpdatedAt: new Date('2026-01-02T00:00:00Z') };
    const fake = {
      mnemaDocument: {
        findUnique: async () => newer,
        upsert: async () => { writes += 1; return {}; },
      },
      mnemaDocumentVersion: { upsert: async () => ({}) },
    };
    const result = await persistCompleteDocument(fake as never, {
      projectId: 'project-db-id', externalId: 'doc-1', title: 'Older title',
      markdown: 'older full content', remoteUpdatedAt: new Date('2026-01-01T00:00:00Z'), metadata: {},
    });
    assert.equal(result.updated, false);
    assert.equal(result.record, newer);
    assert.equal(writes, 0);
  });

  it('deduplicates versions with the same external version ID', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const fake = {
      mnemaDocument: { findUnique: async () => null, upsert: async () => ({}) },
      mnemaDocumentVersion: { upsert: async (args: Record<string, unknown>) => { calls.push(args); return {}; } },
    };
    await persistVersion(fake as never, {
      documentId: 'local-doc', externalId: 'version-4', markdown: 'v4', metadata: { version_id: 'version-4' },
    });
    assert.equal(calls[0].where && (calls[0].where as Record<string, unknown>).documentId_fingerprint !== undefined, true);
  });
});
