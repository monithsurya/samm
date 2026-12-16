import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GitHubIntegrationError } from './github.errors.ts';
import { GitHubIngestionPersistence } from './github.ingestion.persistence.ts';
import { GitHubIngestionService } from './github.ingestion.service.ts';
import { GitHubApiClient } from './github.api-client.ts';

const context = {
  repositoryId: 'repository-internal-id',
  externalId: 123n,
  fullName: 'acme/service',
  owner: 'acme',
  name: 'service',
  installationId: 456,
};

function serviceFor(client: Record<string, unknown>, persistence: Record<string, unknown>): GitHubIngestionService {
  return new GitHubIngestionService(
    client as unknown as GitHubApiClient,
    persistence as unknown as GitHubIngestionPersistence,
  );
}

describe('GitHub source ingestion service', () => {
  it('returns an existing idempotent job without enqueueing a duplicate', async () => {
    const previousKey = process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
    process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = Buffer.alloc(32, 9).toString('base64');
    try {
      let enqueueCalls = 0;
      const service = serviceFor({}, {
        repositoryContext: async () => context,
        enqueue: async (_context: unknown, key: string) => {
          enqueueCalls += 1;
          assert.equal(key, 'request-1');
          return {
            job: {
              id: 'job-1', status: 'queued', phase: 'resolve_head', commitSha: null,
              totalFiles: 0, eligibleFiles: 0, processedFiles: 0,
              ingestedFiles: 0, skippedFiles: 0, failedFiles: 0,
            },
            created: false,
          };
        },
      });
      const result = await service.start(123n, 'request-1');
      assert.equal(enqueueCalls, 1);
      assert.equal(result.created, false);
      assert.equal(result.jobId, 'job-1');
    } finally {
      if (previousKey === undefined) delete process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
      else process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = previousKey;
    }
  });

  it('finishes unchanged commits without traversing the tree or downloading blobs', async () => {
    const calls: string[] = [];
    const job = {
      id: 'job-2', repositoryId: context.repositoryId, phase: 'resolve_head',
      baseCommitSha: 'same-commit', commitSha: null, attemptCount: 1,
    };
    const client = {
      getRepositoryHead: async () => ({
        defaultBranch: 'main', commitSha: 'same-commit', treeSha: 'tree-1',
      }),
      getTree: async () => { calls.push('tree'); throw new Error('unexpected tree request'); },
      getBlob: async () => { calls.push('blob'); throw new Error('unexpected blob request'); },
    };
    const persistence = {
      getJobForWorker: async () => job,
      repositoryContextById: async () => context,
      setHead: async () => { calls.push('head'); job.phase = 'discover_tree'; },
      completeUnchangedJob: async () => { calls.push('unchanged'); },
    };

    await serviceFor(client, persistence).processJob('job-2', 'worker-1');
    assert.deepEqual(calls, ['head', 'unchanged']);
  });

  it('reuses a safely scanned repository-scoped blob and updates progress without fetching it again', async () => {
    const previousKey = process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
    process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = Buffer.alloc(32, 11).toString('base64');
    try {
      const calls: string[] = [];
      const job = {
        id: 'job-3', repositoryId: context.repositoryId, phase: 'ingest_files',
        failedFiles: 0, attemptCount: 1,
      };
      let pendingBatch = true;
      const service = serviceFor({
        getBlob: async () => { calls.push('download'); throw new Error('cached blob must not be downloaded'); },
      }, {
        getJobForWorker: async () => job,
        repositoryContextById: async () => context,
        heartbeat: async () => true,
        pendingFiles: async () => {
          if (!pendingBatch) return [];
          pendingBatch = false;
          return [{
            id: 'file-1', path: 'src/index.ts', mode: '100644', entryType: 'blob',
            blobSha: 'existing-blob-sha', size: 20, attemptCount: 0, sourceBlobId: null,
          }];
        },
        sourceBlob: async () => ({
          id: 'source-blob-1', scannerVersion: 1, scanStatus: 'safe',
          ciphertext: Buffer.from('encrypted'), iv: Buffer.alloc(12), authTag: Buffer.alloc(16),
        }),
        completeFile: async (_jobId: string, _workerId: string, fileId: string, result: { status: string }) => {
          calls.push(`complete:${fileId}:${result.status}`);
        },
        setPhase: async (_jobId: string, _workerId: string, phase: string) => {
          calls.push(`phase:${phase}`);
          job.phase = phase;
        },
        markDeletedFiles: async () => { calls.push('deleted-check'); },
        finalizeJob: async () => { calls.push('finalized'); },
      });

      await service.processJob('job-3', 'worker-1');
      assert.deepEqual(calls, [
        'complete:file-1:ingested', 'phase:finalize', 'deleted-check', 'finalized',
      ]);
    } finally {
      if (previousKey === undefined) delete process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
      else process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = previousKey;
    }
  });

  it('reports persisted job progress and schedules rate-limited retries without exposing raw errors', async () => {
    const retries: Array<{ date: Date; category: string }> = [];
    const persistedJob = {
      id: 'job-4', repositoryId: 'repository-internal-id', status: 'queued', phase: 'ingest_files',
      repository: { externalId: 123n },
      outcome: null, defaultBranch: 'main', commitSha: 'head', baseCommitSha: 'base',
      treeTruncatedFallback: true, totalFiles: 20, eligibleFiles: 12, processedFiles: 4,
      ingestedFiles: 3, skippedFiles: 1, failedFiles: 0, deletedFiles: 2,
      attemptCount: 2, retryAt: null, errorCategory: null, createdAt: new Date(0),
      startedAt: new Date(1), completedAt: null,
    };
    const persistence = {
      getJob: async () => persistedJob,
      getJobForWorker: async () => ({ ...persistedJob, status: 'running', leaseOwner: 'worker-1' }),
      retryJob: async (_jobId: string, _workerId: string, date: Date, category: string) => {
        retries.push({ date, category });
      },
    };
    const service = serviceFor({}, persistence);
    const progress = await service.getJob('job-4');
    assert.equal(progress.totalFiles, 20);
    assert.equal(progress.eligibleFiles, 12);
    assert.equal(progress.processedFiles, 4);
    assert.equal(progress.deletedFiles, 2);

    const start = Date.now();
    await service.retryOrFail('job-4', 'worker-1', new GitHubIntegrationError('rate_limited', 45_000));
    const retry = retries[0];
    assert.ok(retry);
    assert.equal(retry.category, 'rate_limited');
    assert.ok(retry.date.getTime() - start >= 45_000);
    assert.ok(retry.date.getTime() - start <= 45_050);
  });

  it('marks non-retryable permission failures with a sanitized category', async () => {
    let failedCategory = '';
    const service = serviceFor({}, {
      failJob: async (_jobId: string, _workerId: string, category: string) => {
        failedCategory = category;
      },
    });
    await service.retryOrFail('job-5', 'worker-1', new GitHubIntegrationError('forbidden'));
    assert.equal(failedCategory, 'forbidden');
  });
});
