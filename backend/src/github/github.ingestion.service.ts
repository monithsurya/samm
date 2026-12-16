import { Injectable } from '@nestjs/common';
import { GitHubApiClient } from './github.api-client.js';
import { GitHubIntegrationError } from './github.errors.js';
import { isSafeRepositoryPath } from './github.code-analysis.identity.js';
import {
  classifySourceFile,
  containsLikelySecret,
  decodeGitHubBlob,
  MAX_SOURCE_FILE_BYTES,
  SECRET_SCANNER_VERSION,
} from './github.ingestion-content.js';
import { getCompleteTree } from './github.ingestion-tree.js';
import { GitHubIngestionPersistence, type IngestionFileRecord } from './github.ingestion.persistence.js';
import {
  assertSourceEncryptionConfigured,
  decryptSourceContent,
  encryptSourceContent,
  sha256SourceContent,
} from './github.source-crypto.js';

const FILE_BATCH_SIZE = 3;
const MAX_FILE_ATTEMPTS = 5;
const MAX_JOB_RETRY_DELAY_MS = 60 * 60 * 1_000;

function retryable(error: unknown): error is GitHubIntegrationError {
  return error instanceof GitHubIntegrationError && [
    'rate_limited', 'upstream_unavailable', 'timeout', 'network_error',
  ].includes(error.category);
}

function permanentJobError(error: unknown): boolean {
  return error instanceof GitHubIntegrationError && [
    'forbidden', 'unauthorized', 'configuration', 'persistence_error',
    'source_encryption_unconfigured', 'source_decryption_failed', 'ingestion_conflict',
    'repository_too_large',
  ].includes(error.category);
}

function safeErrorCategory(error: unknown): string {
  return error instanceof GitHubIntegrationError ? error.category : 'upstream_unavailable';
}

function jsonFileSize(size: bigint | null): number | string | null {
  if (size === null) return null;
  return size <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(size) : size.toString();
}

@Injectable()
export class GitHubIngestionService {
  private readonly client: GitHubApiClient;
  private readonly persistence: GitHubIngestionPersistence;

  constructor(client: GitHubApiClient, persistence: GitHubIngestionPersistence) {
    this.client = client;
    this.persistence = persistence;
  }

  async start(externalRepositoryId: bigint, idempotencyKey: string | null) {
    if (idempotencyKey !== null && (idempotencyKey.length < 1 || idempotencyKey.length > 128 || /[\r\n]/.test(idempotencyKey))) {
      throw new GitHubIntegrationError('invalid_ingestion_request');
    }
    assertSourceEncryptionConfigured();
    const context = await this.persistence.repositoryContext(externalRepositoryId);
    const queued = await this.persistence.enqueue(context, idempotencyKey);
    return {
      jobId: queued.job.id,
      repositoryId: externalRepositoryId.toString(),
      status: queued.job.status,
      phase: queued.job.phase,
      created: queued.created,
      commitSha: queued.job.commitSha,
      progress: {
        totalFiles: queued.job.totalFiles,
        eligibleFiles: queued.job.eligibleFiles,
        processedFiles: queued.job.processedFiles,
        ingestedFiles: queued.job.ingestedFiles,
        skippedFiles: queued.job.skippedFiles,
        failedFiles: queued.job.failedFiles,
      },
    };
  }

  async processJob(jobId: string, workerId: string): Promise<void> {
    assertSourceEncryptionConfigured();
    let job = await this.persistence.getJobForWorker(jobId, workerId);
    const context = await this.persistence.repositoryContextById(job.repositoryId);

    if (job.phase === 'resolve_head') {
      const head = await this.client.getRepositoryHead(
        context.installationId,
        context.owner,
        context.name,
      );
      if (!head.defaultBranch || !head.commitSha || !head.treeSha) {
        await this.persistence.completeEmptyJob(jobId, workerId);
        return;
      }
      await this.persistence.setHead(jobId, workerId, head.defaultBranch, head.commitSha, head.treeSha);
      job = await this.persistence.getJobForWorker(jobId, workerId);
      if (job.baseCommitSha && job.baseCommitSha === head.commitSha) {
        await this.persistence.completeUnchangedJob(jobId, workerId);
        return;
      }
    }

    job = await this.persistence.getJobForWorker(jobId, workerId);
    if (job.phase === 'discover_tree') {
      if (!job.treeSha) throw new GitHubIntegrationError('invalid_response');
      const tree = await getCompleteTree(job.treeSha, (treeSha, recursive) =>
        this.client.getTree(
          context.installationId,
          context.owner,
          context.name,
          treeSha,
          recursive,
        ),
      );
      await this.persistence.insertTreeEntries(jobId, workerId, tree.entries, tree.usedTruncatedFallback);
    }

    job = await this.persistence.getJobForWorker(jobId, workerId);
    if (job.phase === 'ingest_files') {
      while (true) {
        if (!(await this.persistence.heartbeat(jobId, workerId))) {
          throw new GitHubIntegrationError('ingestion_conflict');
        }
        const files = await this.persistence.pendingFiles(jobId, FILE_BATCH_SIZE);
        if (files.length === 0) break;
        const filesByBlob = new Map<string, IngestionFileRecord[]>();
        for (const file of files) {
          const key = file.blobSha ?? `file:${file.id}`;
          const group = filesByBlob.get(key);
          if (group) group.push(file);
          else filesByBlob.set(key, [file]);
        }
        const results = await Promise.allSettled([...filesByBlob.values()].map(async (group) => {
          for (const file of group) {
            await this.ingestFile(
              jobId,
              workerId,
              context.repositoryId,
              context.owner,
              context.name,
              context.installationId,
              file,
            );
          }
        }));
        const errors: unknown[] = [];
        for (const result of results) {
          if (result.status === 'rejected') errors.push(result.reason);
        }
        const fatal = errors.find((error) => !retryable(error));
        if (fatal !== undefined) throw fatal;
        if (errors.length > 0) throw errors[0];
      }

      await this.persistence.setPhase(jobId, workerId, 'finalize');
    }

    job = await this.persistence.getJobForWorker(jobId, workerId);
    if (job.phase === 'finalize') {
      await this.persistence.markDeletedFiles(jobId, workerId);
      job = await this.persistence.getJobForWorker(jobId, workerId);
      if (job.failedFiles > 0) {
        await this.persistence.failJob(jobId, workerId, 'file_ingestion_failed');
      } else {
        await this.persistence.finalizeJob(jobId, workerId);
      }
    }
  }

  async retryOrFail(jobId: string, workerId: string, error: unknown): Promise<void> {
    const category = safeErrorCategory(error);
    if (retryable(error)) {
      const job = await this.persistence.getJobForWorker(jobId, workerId);
      const exponential = Math.min(1_000 * 2 ** Math.max(job.attemptCount - 1, 0), MAX_JOB_RETRY_DELAY_MS);
      const delay = Math.min(
        MAX_JOB_RETRY_DELAY_MS,
        Math.max(error.retryAfterMs ?? 0, exponential),
      );
      await this.persistence.retryJob(jobId, workerId, new Date(Date.now() + delay), category);
      return;
    }
    await this.persistence.failJob(jobId, workerId, category);
  }

  async getJob(jobId: string) {
    const job = await this.persistence.getJob(jobId);
    return {
      jobId: job.id,
      repositoryId: job.repository.externalId.toString(),
      status: job.status,
      phase: job.phase,
      outcome: job.outcome,
      defaultBranch: job.defaultBranch,
      commitSha: job.commitSha,
      baseCommitSha: job.baseCommitSha,
      treeTruncatedFallback: job.treeTruncatedFallback,
      totalFiles: job.totalFiles,
      eligibleFiles: job.eligibleFiles,
      processedFiles: job.processedFiles,
      ingestedFiles: job.ingestedFiles,
      skippedFiles: job.skippedFiles,
      failedFiles: job.failedFiles,
      deletedFiles: job.deletedFiles,
      attemptCount: job.attemptCount,
      retryAt: job.retryAt,
      errorCategory: job.errorCategory,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
    };
  }

  async listFiles(externalRepositoryId: bigint, cursor: string | undefined, limit: number, includeDeleted: boolean) {
    const inventory = await this.persistence.inventory(externalRepositoryId, cursor, limit, includeDeleted);
    return {
      ...inventory,
      files: inventory.files.map((file) => ({ ...file, size: jsonFileSize(file.size) })),
    };
  }

  async getFile(externalRepositoryId: bigint, path: string) {
    if (path.length === 0 || path.length > 1_024 || path.includes('\0')) {
      throw new GitHubIntegrationError('invalid_ingestion_request');
    }
    const result = await this.persistence.fileByPath(externalRepositoryId, path);
    const { sourceBlob, ...metadata } = result.file;
    const publicMetadata = { ...metadata, size: jsonFileSize(metadata.size) };
    if (
      metadata.status !== 'ingested' || !sourceBlob || sourceBlob.scanStatus !== 'safe' ||
      !sourceBlob.ciphertext || !sourceBlob.iv || !sourceBlob.authTag ||
      !sourceBlob.contentHashSha256
    ) {
      return { repositoryId: externalRepositoryId.toString(), file: publicMetadata, content: null };
    }

    const bytes = decryptSourceContent(result.repositoryId, sourceBlob.blobSha, {
      ciphertext: sourceBlob.ciphertext,
      iv: sourceBlob.iv,
      authTag: sourceBlob.authTag,
      encryptionKeyVersion: sourceBlob.encryptionKeyVersion,
    });
    if (sha256SourceContent(bytes) !== sourceBlob.contentHashSha256) {
      bytes.fill(0);
      throw new GitHubIntegrationError('source_decryption_failed');
    }
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      bytes.fill(0);
      throw new GitHubIntegrationError('source_decryption_failed');
    }
    bytes.fill(0);
    return {
      repositoryId: externalRepositoryId.toString(),
      file: { ...publicMetadata, contentHashSha256: sourceBlob.contentHashSha256 },
      content,
    };
  }

  async readIngestedFileForAnalysis(
    ingestionJobId: string,
    path: string,
    blobSha: string,
  ): Promise<{ content: string; contentHashSha256: string } | null> {
    if (!isSafeRepositoryPath(path) || !/^[0-9a-f]{40,64}$/i.test(blobSha)) {
      throw new GitHubIntegrationError('invalid_code_analysis_request');
    }
    assertSourceEncryptionConfigured();
    const source = await this.persistence.analysisFileByPath(ingestionJobId, path, blobSha);
    if (
      !source || source.scanStatus !== 'safe' || source.blobSha !== blobSha ||
      source.ciphertext === null || source.iv === null || source.authTag === null ||
      source.contentHashSha256 === null || source.scannerVersion === null
    ) return null;

    const bytes = decryptSourceContent(source.repositoryId, blobSha, {
      ciphertext: source.ciphertext,
      iv: source.iv,
      authTag: source.authTag,
      encryptionKeyVersion: source.encryptionKeyVersion,
    });
    if (sha256SourceContent(bytes) !== source.contentHashSha256) {
      bytes.fill(0);
      throw new GitHubIntegrationError('source_decryption_failed');
    }
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      bytes.fill(0);
      throw new GitHubIntegrationError('source_decryption_failed');
    }
    bytes.fill(0);
    if (containsLikelySecret(content)) return null;
    return { content, contentHashSha256: source.contentHashSha256 };
  }

  private async ingestFile(
    jobId: string,
    workerId: string,
    repositoryId: string,
    owner: string,
    repository: string,
    installationId: number,
    file: IngestionFileRecord,
  ): Promise<void> {
    const blobSha = file.blobSha;
    if (!blobSha) {
      await this.persistence.completeFile(jobId, workerId, file.id, {
        status: 'failed',
        errorCategory: 'invalid_blob_metadata',
      });
      return;
    }

    try {
      const cached = await this.persistence.sourceBlob(repositoryId, blobSha);
      if (
        cached && (
          cached.scanStatus === 'secret' || cached.scanStatus === 'binary' ||
          cached.scanStatus === 'oversized'
        )
      ) {
        await this.persistence.completeFile(jobId, workerId, file.id, {
          status: 'skipped',
          skipReason: cached.skipReason ?? (cached.scanStatus === 'oversized' ? 'too_large' : 'secret_detected'),
        });
        return;
      }
      if (
        cached?.scanStatus === 'safe' && cached.scannerVersion === SECRET_SCANNER_VERSION &&
        cached.ciphertext && cached.iv && cached.authTag
      ) {
        await this.persistence.completeFile(jobId, workerId, file.id, {
          status: 'ingested',
          sourceBlobId: cached.id,
        });
        return;
      }

      if (
        cached?.scanStatus === 'safe' && cached.ciphertext && cached.iv && cached.authTag &&
        cached.contentHashSha256 && cached.scannerVersion !== SECRET_SCANNER_VERSION
      ) {
        const priorBytes = decryptSourceContent(repositoryId, blobSha, {
          ciphertext: cached.ciphertext,
          iv: cached.iv,
          authTag: cached.authTag,
          encryptionKeyVersion: cached.encryptionKeyVersion,
        });
        let priorText: string;
        try {
          priorText = new TextDecoder('utf-8', { fatal: true }).decode(priorBytes);
        } catch {
          priorBytes.fill(0);
          throw new GitHubIntegrationError('source_decryption_failed');
        }
        const priorContainsSecret = containsLikelySecret(priorText);
        priorBytes.fill(0);
        if (priorContainsSecret) {
          await this.persistence.rejectCachedBlob(repositoryId, blobSha, SECRET_SCANNER_VERSION);
          await this.persistence.completeFile(jobId, workerId, file.id, {
            status: 'skipped',
            skipReason: 'secret_detected',
          });
          return;
        }
        await this.persistence.updateBlobScannerVersion(repositoryId, blobSha, SECRET_SCANNER_VERSION);
        await this.persistence.completeFile(jobId, workerId, file.id, {
          status: 'ingested',
          sourceBlobId: cached.id,
        });
        return;
      }

      if (!(await this.persistence.heartbeat(jobId, workerId))) {
        throw new GitHubIntegrationError('ingestion_conflict');
      }
      const blob = await this.client.getBlob(installationId, owner, repository, blobSha);
      if (!Number.isSafeInteger(blob.size) || blob.size < 0) {
        throw new GitHubIntegrationError('invalid_response');
      }
      if (blob.size > MAX_SOURCE_FILE_BYTES) {
        await this.persistence.saveRejectedBlob(
          repositoryId, blobSha, blob.size, SECRET_SCANNER_VERSION, 'too_large',
        );
        await this.persistence.completeFile(jobId, workerId, file.id, {
          status: 'skipped',
          skipReason: 'too_large',
        });
        return;
      }
      const decoded = decodeGitHubBlob(blob, file.size === null ? null : Number(file.size));
      if (decoded.kind === 'binary') {
        await this.persistence.saveRejectedBlob(
          repositoryId, blobSha, blob.size, SECRET_SCANNER_VERSION, 'binary_content',
        );
        await this.persistence.completeFile(jobId, workerId, file.id, {
          status: 'skipped',
          skipReason: 'binary_content',
        });
        return;
      }
      if (containsLikelySecret(decoded.text)) {
        decoded.bytes.fill(0);
        await this.persistence.saveRejectedBlob(
          repositoryId, blobSha, blob.size, SECRET_SCANNER_VERSION, 'secret_detected',
        );
        await this.persistence.completeFile(jobId, workerId, file.id, {
          status: 'skipped',
          skipReason: 'secret_detected',
        });
        return;
      }

      let encrypted: ReturnType<typeof encryptSourceContent>;
      try {
        encrypted = encryptSourceContent(repositoryId, blobSha, decoded.bytes);
      } finally {
        decoded.bytes.fill(0);
      }
      const stored = await this.persistence.saveSafeBlob(
        repositoryId,
        blobSha,
        blob.size,
        encrypted,
        SECRET_SCANNER_VERSION,
      );
      await this.persistence.completeFile(jobId, workerId, file.id, {
        status: 'ingested',
        sourceBlobId: stored.id,
      });
    } catch (error) {
      if (retryable(error)) {
        await this.persistence.incrementFileAttempt(jobId, workerId, file.id);
        if (file.attemptCount + 1 < MAX_FILE_ATTEMPTS) throw error;
      } else if (permanentJobError(error)) {
        throw error;
      }
      await this.persistence.completeFile(jobId, workerId, file.id, {
        status: 'failed',
        errorCategory: safeErrorCategory(error),
      });
    }
  }
}
