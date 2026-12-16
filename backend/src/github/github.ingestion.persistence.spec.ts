import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service.ts';
import { GitHubIntegrationError } from './github.errors.ts';
import { GitHubIngestionPersistence } from './github.ingestion.persistence.ts';
import type { EncryptedSourceContent } from './github.source-crypto.ts';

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

  it('copies ciphertext, IV and authentication tag into Prisma byte arrays without changing bytes', async () => {
    type UpsertArgs = {
      create: { ciphertext: Uint8Array; iv: Uint8Array; authTag: Uint8Array };
      update: { ciphertext: Uint8Array; iv: Uint8Array; authTag: Uint8Array };
    };
    let upsertArgs: UpsertArgs | undefined;
    const prisma = {
      gitHubSourceBlob: {
        upsert: async (args: UpsertArgs) => {
          upsertArgs = args;
          return { id: 'source-blob-1' };
        },
      },
    } as unknown as PrismaService;
    const persistence = new GitHubIngestionPersistence(prisma);
    const encrypted: EncryptedSourceContent = {
      ciphertext: Buffer.from([99, 1, 2, 3, 88]).subarray(1, 4),
      iv: Buffer.from([77, ...Array.from({ length: 12 }, (_, index) => index + 1), 88]).subarray(1, 13),
      authTag: Buffer.from([66, ...Array.from({ length: 16 }, (_, index) => index + 10), 99]).subarray(1, 17),
      encryptionKeyVersion: 'v1',
      contentHashSha256: 'a'.repeat(64),
    };

    await persistence.saveSafeBlob('repository-1', 'blob-1', 3, encrypted, 1);

    assert.ok(upsertArgs);
    for (const operation of [upsertArgs.create, upsertArgs.update]) {
      for (const field of ['ciphertext', 'iv', 'authTag'] as const) {
        const copied = operation[field];
        assert.equal(Buffer.isBuffer(copied), false);
        assert.deepEqual(Array.from(copied), Array.from(encrypted[field]));
        assert.notEqual(copied.buffer, encrypted[field].buffer);
      }
    }
  });
});
