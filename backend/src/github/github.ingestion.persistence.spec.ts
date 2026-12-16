import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service.ts';
import { GitHubIntegrationError } from './github.errors.ts';
import { GitHubIngestionPersistence } from './github.ingestion.persistence.ts';

const repositoryContext = {
  repositoryId: 'repository-1',
  externalId: 123n,
  fullName: 'acme/service',
  owner: 'acme',
  name: 'service',
  installationId: 456,
};

describe('GitHub ingestion persistence job coordination', () => {
  it('uses the repository lock and returns a prior idempotent job instead of creating another', async () => {
    const priorJob = { id: 'job-prior', status: 'queued', phase: 'resolve_head' };
    const queries: string[] = [];
    let createCalls = 0;
    const tx = {
      $executeRaw: async () => 1,
      $queryRaw: async (query: TemplateStringsArray) => {
        queries.push(query.join('?'));
        return [{ repositoryId: repositoryContext.repositoryId }];
      },
      gitHubIngestionJob: {
        findFirst: async (args: { where: { idempotencyKey?: string } }) =>
          args.where.idempotencyKey === 'request-1' ? priorJob : null,
        create: async () => { createCalls += 1; throw new Error('unexpected job creation'); },
      },
      gitHubRepositoryIngestion: {
        findUnique: async () => ({ lastSuccessfulCommitSha: null }),
        update: async () => undefined,
      },
    };
    const prisma = {
      $transaction: async (operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx),
    } as unknown as PrismaService;
    const persistence = new GitHubIngestionPersistence(prisma);

    const result = await persistence.enqueue(repositoryContext, 'request-1');
    assert.equal(result.job.id, 'job-prior');
    assert.equal(result.created, false);
    assert.equal(createCalls, 0);
    assert.ok(queries[0]?.includes('FOR UPDATE'));
  });

  it('deduplicates active jobs for a repository and rejects stale worker ownership', async () => {
    const activeJob = { id: 'job-active', status: 'running', phase: 'ingest_files' };
    let createCalls = 0;
    const tx = {
      $executeRaw: async () => 1,
      $queryRaw: async () => [{ repositoryId: repositoryContext.repositoryId }],
      gitHubIngestionJob: {
        findFirst: async () => activeJob,
        create: async () => { createCalls += 1; throw new Error('unexpected job creation'); },
      },
      gitHubRepositoryIngestion: {
        findUnique: async () => ({ lastSuccessfulCommitSha: 'base' }),
        update: async () => undefined,
      },
    };
    const prisma = {
      $transaction: async (operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx),
      gitHubIngestionJob: { findFirst: async () => null },
    } as unknown as PrismaService;
    const persistence = new GitHubIngestionPersistence(prisma);

    const result = await persistence.enqueue(repositoryContext, null);
    assert.equal(result.job.id, 'job-active');
    assert.equal(result.created, false);
    assert.equal(createCalls, 0);
    await assert.rejects(
      persistence.getJobForWorker('job-active', 'expired-worker'),
      (error: unknown) => error instanceof GitHubIntegrationError && error.category === 'ingestion_conflict',
    );
  });
});
