import type { PrismaService } from '../prisma/prisma.service.js';
import { GitHubIntegrationError } from './github.errors.js';
import {
  classifySourceFile,
  type SourceSkipReason,
} from './github.ingestion-content.js';
import type { GitHubTreeEntry } from './github.ingestion-tree.js';
import type { EncryptedSourceContent } from './github.source-crypto.js';

const WORKER_LOCK_ID = 'source-ingestion';
const LEASE_SECONDS = 90;
const FILE_BATCH_SIZE = 400;
const MAX_ELIGIBLE_FILES = 25_000;
const MAX_DECLARED_CONTENT_BYTES = 256n * 1_024n * 1_024n;

function encodeInventoryCursor(jobId: string, path: string, includeDeleted: boolean): string {
  return Buffer.from(`${jobId}\0${includeDeleted ? '1' : '0'}\0${path}`, 'utf8').toString('base64url');
}

function decodeInventoryCursor(cursor: string): { jobId: string; path: string; includeDeleted: boolean } {
  try {
    if (cursor.length > 4_096 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
      throw new Error('invalid cursor');
    }
    const bytes = Buffer.from(cursor, 'base64url');
    if (bytes.toString('base64url') !== cursor) throw new Error('invalid cursor');
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const separator = value.indexOf('\0');
    const filterSeparator = value.indexOf('\0', separator + 1);
    const jobId = value.slice(0, separator);
    const deletedFlag = value.slice(separator + 1, filterSeparator);
    const path = value.slice(filterSeparator + 1);
    if (
      separator < 1 || (deletedFlag !== '0' && deletedFlag !== '1') ||
      path.length < 1 || path.length > 1_024 || path.includes('\0')
    ) {
      throw new Error('invalid cursor');
    }
    return { jobId, path, includeDeleted: deletedFlag === '1' };
  } catch {
    throw new GitHubIntegrationError('invalid_ingestion_request');
  }
}

export interface IngestionRepositoryContext {
  repositoryId: string;
  externalId: bigint;
  fullName: string;
  owner: string;
  name: string;
  installationId: number;
}

export interface IngestionFileRecord {
  id: string;
  path: string;
  mode: string;
  entryType: string;
  blobSha: string | null;
  size: bigint | null;
  attemptCount: number;
  sourceBlobId: string | null;
}

export interface IngestedSnapshotRecord {
  repositoryId: string;
  ingestionJobId: string;
  commitSha: string;
  baseCommitSha: string | null;
  defaultBranch: string | null;
}

export class GitHubIngestionPersistence {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = prisma;
  }

  async repositoryContext(externalId: bigint): Promise<IngestionRepositoryContext> {
    try {
      const link = await this.prisma.gitHubInstallationRepository.findFirst({
        where: {
          repository: { externalId },
          removedAt: null,
          installation: { uninstalledAt: null, suspendedAt: null },
        },
        orderBy: { lastDiscoveredAt: 'desc' },
        select: {
          repository: {
            select: {
              id: true,
              externalId: true,
              fullName: true,
              name: true,
              owner: { select: { login: true } },
            },
          },
          installation: { select: { externalId: true } },
        },
      });
      if (!link) throw new GitHubIntegrationError('repository_not_found');
      const installationId = Number(link.installation.externalId);
      if (!Number.isSafeInteger(installationId) || installationId < 1) {
        throw new GitHubIntegrationError('invalid_response');
      }
      return {
        repositoryId: link.repository.id,
        externalId: link.repository.externalId,
        fullName: link.repository.fullName,
        owner: link.repository.owner.login,
        name: link.repository.name,
        installationId,
      };
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async repositoryContextById(repositoryId: string): Promise<IngestionRepositoryContext> {
    try {
      const link = await this.prisma.gitHubInstallationRepository.findFirst({
        where: {
          repositoryId,
          removedAt: null,
          installation: { uninstalledAt: null, suspendedAt: null },
        },
        orderBy: { lastDiscoveredAt: 'desc' },
        select: {
          repository: {
            select: {
              id: true,
              externalId: true,
              fullName: true,
              name: true,
              owner: { select: { login: true } },
            },
          },
          installation: { select: { externalId: true } },
        },
      });
      if (!link) throw new GitHubIntegrationError('repository_not_found');
      const installationId = Number(link.installation.externalId);
      if (!Number.isSafeInteger(installationId) || installationId < 1) {
        throw new GitHubIntegrationError('invalid_response');
      }
      return {
        repositoryId: link.repository.id,
        externalId: link.repository.externalId,
        fullName: link.repository.fullName,
        owner: link.repository.owner.login,
        name: link.repository.name,
        installationId,
      };
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async enqueue(
    context: IngestionRepositoryContext,
    idempotencyKey: string | null,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO "GitHubRepositoryIngestion" ("repositoryId", "createdAt", "updatedAt")
          VALUES (${context.repositoryId}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
          ON CONFLICT ("repositoryId") DO NOTHING
        `;
        await tx.$queryRaw<Array<{ repositoryId: string }>>`
          SELECT "repositoryId" FROM "GitHubRepositoryIngestion"
          WHERE "repositoryId" = ${context.repositoryId} FOR UPDATE
        `;

        if (idempotencyKey) {
          const previous = await tx.gitHubIngestionJob.findFirst({
            where: { repositoryId: context.repositoryId, idempotencyKey },
          });
          if (previous) return { job: previous, created: false };
        }

        const active = await tx.gitHubIngestionJob.findFirst({
          where: { repositoryId: context.repositoryId, status: { in: ['queued', 'running'] } },
          orderBy: { createdAt: 'desc' },
        });
        if (active) return { job: active, created: false };

        const state = await tx.gitHubRepositoryIngestion.findUnique({
          where: { repositoryId: context.repositoryId },
          select: { lastSuccessfulCommitSha: true },
        });
        const job = await tx.gitHubIngestionJob.create({
          data: {
            repositoryId: context.repositoryId,
            idempotencyKey,
            baseCommitSha: state?.lastSuccessfulCommitSha ?? null,
          },
        });
        await tx.gitHubRepositoryIngestion.update({
          where: { repositoryId: context.repositoryId },
          data: { lastJobStatus: 'queued', lastErrorCategory: null },
        });
        return { job, created: true };
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async claimNextJob(workerId: string): Promise<string | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const lockRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "GitHubIngestionWorkerLock"
          WHERE "id" = ${WORKER_LOCK_ID} FOR UPDATE
        `;
        if (lockRows.length === 0) throw new GitHubIntegrationError('persistence_error');

        const lock = await tx.gitHubIngestionWorkerLock.findUnique({
          where: { id: WORKER_LOCK_ID },
          select: { leaseOwner: true, leaseExpiresAt: true },
        });
        const now = new Date();
        if (lock?.leaseExpiresAt && lock.leaseExpiresAt > now && lock.leaseOwner !== workerId) {
          return null;
        }
        await tx.gitHubIngestionWorkerLock.update({
          where: { id: WORKER_LOCK_ID },
          data: {
            leaseOwner: workerId,
            leaseExpiresAt: new Date(now.getTime() + LEASE_SECONDS * 1_000),
          },
        });

        const claimed = await tx.$queryRaw<Array<{ id: string }>>`
          WITH candidate AS (
            SELECT "id"
            FROM "GitHubIngestionJob"
            WHERE ("status" = 'queued' AND ("retryAt" IS NULL OR "retryAt" <= CURRENT_TIMESTAMP))
               OR ("status" = 'running' AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= CURRENT_TIMESTAMP))
            ORDER BY "createdAt" ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 1
          )
          UPDATE "GitHubIngestionJob" AS job
          SET "status" = 'running',
              "startedAt" = COALESCE(job."startedAt", CURRENT_TIMESTAMP),
              "attemptCount" = job."attemptCount" + 1,
              "retryAt" = NULL,
              "leaseOwner" = ${workerId},
              "leaseExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '90 seconds',
              "heartbeatAt" = CURRENT_TIMESTAMP,
              "errorCategory" = NULL
          FROM candidate
          WHERE job."id" = candidate."id"
          RETURNING job."id"
        `;

        if (claimed.length === 0) {
          await tx.gitHubIngestionWorkerLock.updateMany({
            where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
            data: { leaseOwner: null, leaseExpiresAt: null },
          });
          return null;
        }
        return claimed[0]?.id ?? null;
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async heartbeat(jobId: string, workerId: string): Promise<boolean> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        const lock = await tx.gitHubIngestionWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseExpiresAt: new Date(now.getTime() + LEASE_SECONDS * 1_000) },
        });
        if (lock.count !== 1) return false;
        const job = await tx.gitHubIngestionJob.updateMany({
          where: { id: jobId, status: 'running', leaseOwner: workerId },
          data: {
            heartbeatAt: now,
            leaseExpiresAt: new Date(now.getTime() + LEASE_SECONDS * 1_000),
          },
        });
        return job.count === 1;
      });
    } catch {
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async getJob(jobId: string) {
    const job = await this.prisma.gitHubIngestionJob.findUnique({
      where: { id: jobId },
      include: { repository: { select: { externalId: true } } },
    });
    if (!job) throw new GitHubIntegrationError('ingestion_job_not_found');
    return job;
  }

  async getJobForWorker(jobId: string, workerId: string) {
    const job = await this.prisma.gitHubIngestionJob.findFirst({
      where: { id: jobId, status: 'running', leaseOwner: workerId },
    });
    if (!job) throw new GitHubIntegrationError('ingestion_conflict');
    return job;
  }

  async setHead(
    jobId: string,
    workerId: string,
    defaultBranch: string,
    commitSha: string,
    treeSha: string,
  ): Promise<void> {
    try {
      const job = await this.getJobForWorker(jobId, workerId);
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.gitHubIngestionJob.updateMany({
          where: { id: job.id, status: 'running', leaseOwner: workerId },
          data: { defaultBranch, commitSha, treeSha, phase: 'discover_tree' },
        });
        if (owned.count !== 1) throw new GitHubIntegrationError('ingestion_conflict');
        await tx.gitHubRepositoryIngestion.update({
          where: { repositoryId: job.repositoryId },
          data: { defaultBranch },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async setPhase(jobId: string, workerId: string, phase: string): Promise<void> {
    try {
      const updated = await this.prisma.gitHubIngestionJob.updateMany({
        where: { id: jobId, status: 'running', leaseOwner: workerId },
        data: { phase },
      });
      if (updated.count !== 1) throw new GitHubIntegrationError('ingestion_conflict');
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async insertTreeEntries(
    jobId: string,
    workerId: string,
    entries: GitHubTreeEntry[],
    usedTruncatedFallback: boolean,
  ): Promise<void> {
    try {
      let eligibleFileCount = 0;
      let declaredContentBytes = 0n;
      const files = entries
        .filter((entry) => entry.type !== 'tree')
        .map((entry) => {
          const decision = classifySourceFile(entry);
          if (decision.eligible) {
            eligibleFileCount += 1;
            if (entry.size !== null) declaredContentBytes += BigInt(entry.size);
          }
          return {
            jobId,
            path: entry.path,
            mode: entry.mode,
            entryType: entry.type,
            blobSha: entry.sha,
            size: entry.size === null ? null : BigInt(entry.size),
            eligible: decision.eligible,
            status: decision.eligible ? 'pending' : 'skipped',
            skipReason: decision.eligible ? null : decision.reason,
          };
        });
      if (eligibleFileCount > MAX_ELIGIBLE_FILES || declaredContentBytes > MAX_DECLARED_CONTENT_BYTES) {
        throw new GitHubIntegrationError('repository_too_large');
      }

      for (let index = 0; index < files.length; index += FILE_BATCH_SIZE) {
        if (!(await this.heartbeat(jobId, workerId))) {
          throw new GitHubIntegrationError('ingestion_conflict');
        }
        await this.prisma.gitHubIngestionFile.createMany({
          data: files.slice(index, index + FILE_BATCH_SIZE),
          skipDuplicates: true,
        });
      }

      const [totalFiles, eligibleFiles, skippedFiles] = await Promise.all([
        this.prisma.gitHubIngestionFile.count({ where: { jobId } }),
        this.prisma.gitHubIngestionFile.count({ where: { jobId, eligible: true } }),
        this.prisma.gitHubIngestionFile.count({ where: { jobId, status: 'skipped' } }),
      ]);
      const updated = await this.prisma.gitHubIngestionJob.updateMany({
        where: { id: jobId, status: 'running', leaseOwner: workerId },
        data: {
          totalFiles,
          eligibleFiles,
          processedFiles: skippedFiles,
          skippedFiles,
          treeTruncatedFallback: usedTruncatedFallback,
          phase: 'ingest_files',
        },
      });
      if (updated.count !== 1) throw new GitHubIntegrationError('ingestion_conflict');
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async pendingFiles(jobId: string, limit: number): Promise<IngestionFileRecord[]> {
    return this.prisma.gitHubIngestionFile.findMany({
      where: { jobId, status: 'pending', eligible: true },
      orderBy: { path: 'asc' },
      take: limit,
      select: {
        id: true,
        path: true,
        mode: true,
        entryType: true,
        blobSha: true,
        size: true,
        attemptCount: true,
        sourceBlobId: true,
      },
    });
  }

  async sourceBlob(repositoryId: string, blobSha: string) {
    return this.prisma.gitHubSourceBlob.findUnique({
      where: { repositoryId_blobSha: { repositoryId, blobSha } },
    });
  }

  async saveSafeBlob(
    repositoryId: string,
    blobSha: string,
    size: number,
    encrypted: EncryptedSourceContent,
    scannerVersion: number,
  ) {
    const sizeBytes = BigInt(size);
    return this.prisma.gitHubSourceBlob.upsert({
      where: { repositoryId_blobSha: { repositoryId, blobSha } },
      create: {
        repositoryId,
        blobSha,
        size: sizeBytes,
        contentHashSha256: encrypted.contentHashSha256,
        ciphertext: new Uint8Array(encrypted.ciphertext),
        iv: new Uint8Array(encrypted.iv),
        authTag: new Uint8Array(encrypted.authTag),
        encryptionKeyVersion: encrypted.encryptionKeyVersion,
        scannerVersion,
        scanStatus: 'safe',
      },
      update: {
        size: sizeBytes,
        contentHashSha256: encrypted.contentHashSha256,
        ciphertext: new Uint8Array(encrypted.ciphertext),
        iv: new Uint8Array(encrypted.iv),
        authTag: new Uint8Array(encrypted.authTag),
        encryptionKeyVersion: encrypted.encryptionKeyVersion,
        scannerVersion,
        scanStatus: 'safe',
        skipReason: null,
      },
    });
  }

  async saveRejectedBlob(
    repositoryId: string,
    blobSha: string,
    size: number,
    scannerVersion: number,
    reason: 'secret_detected' | 'binary_content' | 'invalid_text_encoding' | 'too_large',
  ) {
    const sizeBytes = BigInt(size);
    const scanStatus = reason === 'secret_detected'
      ? 'secret'
      : reason === 'too_large'
        ? 'oversized'
        : 'binary';
    return this.prisma.gitHubSourceBlob.upsert({
      where: { repositoryId_blobSha: { repositoryId, blobSha } },
      create: {
        repositoryId,
        blobSha,
        size: sizeBytes,
        scannerVersion,
        scanStatus,
        skipReason: reason,
      },
      update: {
        size: sizeBytes,
        contentHashSha256: null,
        ciphertext: null,
        iv: null,
        authTag: null,
        encryptionKeyVersion: null,
        scannerVersion,
        scanStatus,
        skipReason: reason,
      },
    });
  }

  async updateBlobScannerVersion(repositoryId: string, blobSha: string, scannerVersion: number): Promise<void> {
    await this.prisma.gitHubSourceBlob.update({
      where: { repositoryId_blobSha: { repositoryId, blobSha } },
      data: { scannerVersion },
    });
  }

  async rejectCachedBlob(repositoryId: string, blobSha: string, scannerVersion: number): Promise<void> {
    await this.prisma.gitHubSourceBlob.update({
      where: { repositoryId_blobSha: { repositoryId, blobSha } },
      data: {
        contentHashSha256: null,
        ciphertext: null,
        iv: null,
        authTag: null,
        encryptionKeyVersion: null,
        scannerVersion,
        scanStatus: 'secret',
        skipReason: 'secret_detected',
      },
    });
  }

  async completeFile(
    jobId: string,
    workerId: string,
    fileId: string,
    result: {
      status: 'ingested' | 'skipped' | 'failed';
      sourceBlobId?: string | null;
      skipReason?: SourceSkipReason | string | null;
      errorCategory?: string | null;
    },
  ): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const ownedJob = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "GitHubIngestionJob"
          WHERE "id" = ${jobId} AND "status" = 'running' AND "leaseOwner" = ${workerId}
          FOR UPDATE
        `;
        if (ownedJob.length !== 1) throw new GitHubIntegrationError('ingestion_conflict');
        const updated = await tx.gitHubIngestionFile.updateMany({
          where: { id: fileId, jobId, status: 'pending' },
          data: {
            status: result.status,
            sourceBlobId: result.sourceBlobId ?? null,
            skipReason: result.skipReason ?? null,
            errorCategory: result.errorCategory ?? null,
          },
        });
        if (updated.count !== 1) return;
        await tx.gitHubIngestionJob.update({
          where: { id: jobId },
          data: {
            processedFiles: { increment: 1 },
            ...(result.status === 'ingested' ? { ingestedFiles: { increment: 1 } } : {}),
            ...(result.status === 'skipped' ? { skippedFiles: { increment: 1 } } : {}),
            ...(result.status === 'failed' ? { failedFiles: { increment: 1 } } : {}),
          },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async incrementFileAttempt(jobId: string, workerId: string, fileId: string): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const ownedJob = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "GitHubIngestionJob"
          WHERE "id" = ${jobId} AND "status" = 'running' AND "leaseOwner" = ${workerId}
          FOR UPDATE
        `;
        if (ownedJob.length !== 1) throw new GitHubIntegrationError('ingestion_conflict');
        await tx.gitHubIngestionFile.updateMany({
          where: { id: fileId, jobId, status: 'pending' },
          data: { attemptCount: { increment: 1 } },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async completeEmptyJob(jobId: string, workerId: string): Promise<void> {
    try {
      const job = await this.getJobForWorker(jobId, workerId);
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.gitHubIngestionJob.updateMany({
          where: { id: jobId, status: 'running', leaseOwner: workerId },
          data: {
            status: 'completed',
            phase: 'finalize',
            outcome: 'empty_repository',
            defaultBranch: null,
            completedAt: new Date(),
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        if (owned.count !== 1) throw new GitHubIntegrationError('ingestion_conflict');
        await tx.gitHubRepositoryIngestion.update({
          where: { repositoryId: job.repositoryId },
          data: {
            activeJobId: jobId,
            defaultBranch: null,
            lastSuccessfulCommitSha: null,
            lastSuccessfulTreeSha: null,
            lastSuccessfulAt: new Date(),
            lastJobStatus: 'completed',
            lastErrorCategory: null,
          },
        });
        await tx.gitHubIngestionWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseOwner: null, leaseExpiresAt: null },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async completeUnchangedJob(jobId: string, workerId: string): Promise<void> {
    try {
      const job = await this.getJobForWorker(jobId, workerId);
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.gitHubIngestionJob.updateMany({
          where: { id: jobId, status: 'running', leaseOwner: workerId },
          data: {
            status: 'completed',
            phase: 'finalize',
            outcome: 'unchanged',
            completedAt: new Date(),
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        if (owned.count !== 1) throw new GitHubIntegrationError('ingestion_conflict');
        await tx.gitHubRepositoryIngestion.updateMany({
          where: { repositoryId: job.repositoryId, lastSuccessfulCommitSha: job.commitSha },
          data: { lastJobStatus: 'completed', lastErrorCategory: null },
        });
        await tx.gitHubIngestionWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseOwner: null, leaseExpiresAt: null },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async markDeletedFiles(jobId: string, workerId: string): Promise<void> {
    try {
      const job = await this.getJobForWorker(jobId, workerId);
      const state = await this.prisma.gitHubRepositoryIngestion.findUnique({
        where: { repositoryId: job.repositoryId },
        select: { activeJobId: true },
      });
      const previousJobId = state?.activeJobId;
      if (!previousJobId || previousJobId === jobId) return;

      let cursor: string | undefined;
      while (true) {
        if (!(await this.heartbeat(jobId, workerId))) {
          throw new GitHubIntegrationError('ingestion_conflict');
        }
        const priorFiles = await this.prisma.gitHubIngestionFile.findMany({
          where: {
            jobId: previousJobId,
            ...(cursor ? { path: { gt: cursor } } : {}),
          },
          orderBy: { path: 'asc' },
          take: 500,
          select: { path: true, mode: true, entryType: true, blobSha: true, size: true },
        });
        if (priorFiles.length === 0) break;
        cursor = priorFiles[priorFiles.length - 1]?.path;
        const paths = priorFiles.map((file) => file.path);
        const currentFiles = await this.prisma.gitHubIngestionFile.findMany({
          where: { jobId, path: { in: paths } },
          select: { path: true },
        });
        const currentPaths = new Set(currentFiles.map((file) => file.path));
        const missing = priorFiles
          .filter((file) => !currentPaths.has(file.path))
          .map((file) => ({
            jobId,
            path: file.path,
            mode: file.mode,
            entryType: file.entryType,
            blobSha: file.blobSha,
            size: file.size,
            eligible: false,
            status: 'deleted',
          }));
        if (missing.length > 0) {
          if (!(await this.heartbeat(jobId, workerId))) {
            throw new GitHubIntegrationError('ingestion_conflict');
          }
          await this.prisma.gitHubIngestionFile.createMany({
            data: missing,
            skipDuplicates: true,
          });
        }
        if (priorFiles.length < 500) break;
      }

      const deletedFiles = await this.prisma.gitHubIngestionFile.count({ where: { jobId, status: 'deleted' } });
      await this.prisma.gitHubIngestionJob.updateMany({
        where: { id: jobId, status: 'running', leaseOwner: workerId },
        data: { deletedFiles },
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async finalizeJob(jobId: string, workerId: string): Promise<void> {
    try {
      const job = await this.getJobForWorker(jobId, workerId);
      const outcome = job.failedFiles > 0 ? 'partial' : 'complete';
      const completedAt = new Date();
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.gitHubIngestionJob.updateMany({
          where: { id: jobId, status: 'running', leaseOwner: workerId },
          data: {
            status: 'completed',
            phase: 'finalize',
            outcome,
            completedAt,
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        if (owned.count !== 1) throw new GitHubIntegrationError('ingestion_conflict');
        await tx.gitHubRepositoryIngestion.update({
          where: { repositoryId: job.repositoryId },
          data: {
            activeJobId: jobId,
            defaultBranch: job.defaultBranch,
            lastSuccessfulCommitSha: job.commitSha,
            lastSuccessfulTreeSha: job.treeSha,
            lastSuccessfulAt: completedAt,
            lastJobStatus: 'completed',
            lastErrorCategory: job.failedFiles > 0 ? 'partial_file_failures' : null,
          },
        });
        await tx.gitHubIngestionWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseOwner: null, leaseExpiresAt: null },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async retryJob(jobId: string, workerId: string, retryAt: Date, category: string): Promise<void> {
    try {
      const job = await this.getJobForWorker(jobId, workerId);
      if (job.attemptCount >= 10) {
        await this.failJob(jobId, workerId, category);
        return;
      }
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.gitHubIngestionJob.updateMany({
          where: { id: jobId, status: 'running', leaseOwner: workerId },
          data: {
            status: 'queued',
            retryAt,
            errorCategory: category,
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        if (owned.count !== 1) throw new GitHubIntegrationError('ingestion_conflict');
        await tx.gitHubRepositoryIngestion.update({
          where: { repositoryId: job.repositoryId },
          data: { lastJobStatus: 'queued', lastErrorCategory: category },
        });
        await tx.gitHubIngestionWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseOwner: null, leaseExpiresAt: null },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async failJob(jobId: string, workerId: string, category: string): Promise<void> {
    try {
      const job = await this.getJobForWorker(jobId, workerId);
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.gitHubIngestionJob.updateMany({
          where: { id: jobId, status: 'running', leaseOwner: workerId },
          data: {
            status: 'failed',
            errorCategory: category,
            completedAt: new Date(),
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        if (owned.count !== 1) throw new GitHubIntegrationError('ingestion_conflict');
        await tx.gitHubRepositoryIngestion.update({
          where: { repositoryId: job.repositoryId },
          data: { lastJobStatus: 'failed', lastErrorCategory: category },
        });
        await tx.gitHubIngestionWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseOwner: null, leaseExpiresAt: null },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async inventory(externalId: bigint, cursor: string | undefined, limit: number, includeDeleted: boolean) {
    const repository = await this.prisma.gitHubRepository.findUnique({
      where: { externalId },
      select: { id: true },
    });
    if (!repository) throw new GitHubIntegrationError('repository_not_found');
    const state = await this.prisma.gitHubRepositoryIngestion.findUnique({
      where: { repositoryId: repository.id },
    });
    if (!state?.activeJobId) {
      if (cursor !== undefined) throw new GitHubIntegrationError('ingestion_conflict');
      return { activeJobId: null, commitSha: null, defaultBranch: state?.defaultBranch ?? null, files: [], nextCursor: null };
    }
    const cursorPosition = cursor === undefined ? null : decodeInventoryCursor(cursor);
    if (
      cursorPosition && (
        cursorPosition.jobId !== state.activeJobId || cursorPosition.includeDeleted !== includeDeleted
      )
    ) {
      throw new GitHubIntegrationError('ingestion_conflict');
    }
    const rows = await this.prisma.gitHubIngestionFile.findMany({
      where: {
        jobId: state.activeJobId,
        ...(includeDeleted ? {} : { status: { not: 'deleted' } }),
        ...(cursorPosition ? { path: { gt: cursorPosition.path } } : {}),
      },
      orderBy: { path: 'asc' },
      take: limit + 1,
      select: {
        path: true,
        mode: true,
        entryType: true,
        blobSha: true,
        size: true,
        eligible: true,
        status: true,
        skipReason: true,
        errorCategory: true,
      },
    });
    const hasMore = rows.length > limit;
    const files = hasMore ? rows.slice(0, limit) : rows;
    const activeJob = await this.prisma.gitHubIngestionJob.findUnique({
      where: { id: state.activeJobId },
      select: { commitSha: true },
    });
    return {
      activeJobId: state.activeJobId,
      commitSha: activeJob?.commitSha ?? null,
      defaultBranch: state.defaultBranch,
      files,
      nextCursor: hasMore && files[files.length - 1]
        ? encodeInventoryCursor(state.activeJobId, files[files.length - 1].path, includeDeleted)
        : null,
    };
  }

  async fileByPath(externalId: bigint, path: string) {
    const repository = await this.prisma.gitHubRepository.findUnique({
      where: { externalId },
      select: { id: true },
    });
    if (!repository) throw new GitHubIntegrationError('repository_not_found');
    const state = await this.prisma.gitHubRepositoryIngestion.findUnique({
      where: { repositoryId: repository.id },
      select: { activeJobId: true },
    });
    if (!state?.activeJobId) throw new GitHubIntegrationError('repository_not_found');
    const file = await this.prisma.gitHubIngestionFile.findUnique({
      where: { jobId_path: { jobId: state.activeJobId, path } },
      select: {
        path: true,
        mode: true,
        entryType: true,
        blobSha: true,
        size: true,
        status: true,
        skipReason: true,
        errorCategory: true,
        sourceBlob: {
          select: {
            blobSha: true,
            contentHashSha256: true,
            size: true,
            ciphertext: true,
            iv: true,
            authTag: true,
            encryptionKeyVersion: true,
            scanStatus: true,
          },
        },
      },
    });
    if (!file) throw new GitHubIntegrationError('repository_not_found');
    return { repositoryId: repository.id, file };
  }

  async analysisSnapshot(externalId: bigint, commitSha?: string): Promise<IngestedSnapshotRecord> {
    const repository = await this.prisma.gitHubRepository.findUnique({
      where: { externalId },
      select: { id: true },
    });
    if (!repository) throw new GitHubIntegrationError('repository_not_found');

    const job = commitSha
      ? await this.prisma.gitHubIngestionJob.findFirst({
          where: { repositoryId: repository.id, commitSha, status: 'completed' },
          orderBy: { completedAt: 'desc' },
          select: { id: true, commitSha: true, baseCommitSha: true, defaultBranch: true },
        })
      : await this.getActiveCompletedSnapshot(repository.id);
    if (!job?.commitSha) throw new GitHubIntegrationError('code_analysis_snapshot_not_found');
    return {
      repositoryId: repository.id,
      ingestionJobId: job.id,
      commitSha: job.commitSha,
      baseCommitSha: job.baseCommitSha,
      defaultBranch: job.defaultBranch,
    };
  }

  private async getActiveCompletedSnapshot(repositoryId: string) {
    const state = await this.prisma.gitHubRepositoryIngestion.findUnique({
      where: { repositoryId },
      select: { activeJobId: true },
    });
    if (!state?.activeJobId) return null;
    const job = await this.prisma.gitHubIngestionJob.findUnique({
      where: { id: state.activeJobId },
      select: { id: true, commitSha: true, baseCommitSha: true, defaultBranch: true, status: true },
    });
    return job?.status === 'completed' ? job : null;
  }

  async analysisFilePage(ingestionJobId: string, cursor: string | undefined, limit: number) {
    return this.prisma.gitHubIngestionFile.findMany({
      where: {
        jobId: ingestionJobId,
        ...(cursor ? { path: { gt: cursor } } : {}),
      },
      orderBy: { path: 'asc' },
      take: limit,
      select: {
        path: true,
        blobSha: true,
        size: true,
        eligible: true,
        status: true,
        skipReason: true,
      },
    });
  }

  async analysisFileByPath(ingestionJobId: string, path: string, blobSha: string) {
    return this.prisma.gitHubIngestionFile.findUnique({
      where: { jobId_path: { jobId: ingestionJobId, path } },
      select: {
        eligible: true,
        status: true,
        blobSha: true,
        job: { select: { repositoryId: true } },
        sourceBlob: {
          select: {
            blobSha: true,
            contentHashSha256: true,
            ciphertext: true,
            iv: true,
            authTag: true,
            encryptionKeyVersion: true,
            scannerVersion: true,
            scanStatus: true,
          },
        },
      },
    }).then((file) => {
      if (!file || !file.eligible || file.status !== 'ingested' || file.blobSha !== blobSha) return null;
      return {
        repositoryId: file.job.repositoryId,
        blobSha: file.sourceBlob?.blobSha ?? null,
        contentHashSha256: file.sourceBlob?.contentHashSha256 ?? null,
        ciphertext: file.sourceBlob?.ciphertext ?? null,
        iv: file.sourceBlob?.iv ?? null,
        authTag: file.sourceBlob?.authTag ?? null,
        encryptionKeyVersion: file.sourceBlob?.encryptionKeyVersion ?? null,
        scannerVersion: file.sourceBlob?.scannerVersion ?? null,
        scanStatus: file.sourceBlob?.scanStatus ?? null,
      };
    });
  }
}
