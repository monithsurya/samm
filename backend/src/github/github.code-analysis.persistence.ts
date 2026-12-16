import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { GitHubIntegrationError } from './github.errors.js';
import { deserializeFileParseFacts, type CodeJsonObject } from './github.code-analysis.json.js';
import type {
  CodeLanguage,
  EntityFact,
  FileParseFacts,
  ParseDiagnostic,
  RelationshipFact,
  ResolutionState,
} from './github.code-analysis.types.js';

const WORKER_LOCK_ID = 'code-analysis';
const LEASE_SECONDS = 90;
const BATCH_SIZE = 400;

export function deterministicEntityId(runId: string, identityKey: string): string {
  return `ce_${createHash('sha256').update(`${runId}:${identityKey}`).digest('hex').slice(0, 29)}`;
}

export function deterministicRelationshipId(runId: string, identityKey: string): string {
  return `cr_${createHash('sha256').update(`${runId}:${identityKey}`).digest('hex').slice(0, 29)}`;
}

function encodeRunCursor(runId: string, id: string): string {
  return Buffer.from(`${runId}\0${id}`, 'utf8').toString('base64url');
}

function decodeRunCursor(cursor: string): { runId: string; id: string } {
  try {
    if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
      throw new Error('invalid cursor');
    }
    const bytes = Buffer.from(cursor, 'base64url');
    if (bytes.toString('base64url') !== cursor) throw new Error('invalid cursor');
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const sep = value.indexOf('\0');
    const runId = value.slice(0, sep);
    const id = value.slice(sep + 1);
    if (
      sep < 1 ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(runId) ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(id)
    ) {
      throw new Error('invalid cursor');
    }
    return { runId, id };
  } catch {
    throw new GitHubIntegrationError('invalid_code_analysis_request');
  }
}

export interface PreparedCodeFileInput {
  path: string;
  blobSha: string | null;
  sourceSize: bigint | null;
  language: CodeLanguage | null;
  parserStatus: 'PENDING' | 'SKIPPED' | 'UNSUPPORTED';
  parserVersion: string | null;
  extractorVersion: string | null;
  skipReason: string | null;
}

export interface CachedFileParseRecord {
  id: string;
  blobSha: string;
  parserVersion: string;
  extractorVersion: string;
  parseFacts: FileParseFacts;
  diagnostics: ParseDiagnostic[];
}

export interface SnapshotContext {
  repositoryId: string;
  externalRepositoryId: bigint;
  fullName: string;
  runId: string;
  ingestionJobId: string;
  commitSha: string;
  baseCommitSha: string | null;
  pipelineVersion: string;
  status: string;
  completedAt: Date | null;
  parserVersions: Prisma.JsonValue;
  diagnostics: Prisma.JsonValue | null;
}

function diagnosticJsonList(diagnostics: readonly ParseDiagnostic[]): Prisma.InputJsonValue {
  return diagnostics.map((diagnostic) => ({
    category: diagnostic.category,
    ...(diagnostic.code === undefined ? {} : { code: diagnostic.code }),
    ...(diagnostic.line === undefined ? {} : { line: diagnostic.line }),
  }));
}

export class CodeAnalysisPersistence {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = prisma;
  }

  async enqueueRun(input: {
    repositoryId: string;
    ingestionJobId: string;
    commitSha: string;
    baseCommitSha: string | null;
    idempotencyKey: string | null;
    pipelineVersion: string;
    parserVersions: CodeJsonObject;
  }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "GitHubRepository"
          WHERE "id" = ${input.repositoryId} FOR UPDATE
        `;

        if (input.idempotencyKey) {
          const prior = await tx.codeAnalysisRun.findUnique({
            where: {
              repositoryId_idempotencyKey: {
                repositoryId: input.repositoryId,
                idempotencyKey: input.idempotencyKey,
              },
            },
          });
          if (prior) return { run: prior, created: false };
        }

        const active = await tx.codeAnalysisRun.findFirst({
          where: { repositoryId: input.repositoryId, status: { in: ['QUEUED', 'RUNNING'] } },
          orderBy: { createdAt: 'desc' },
        });
        if (active) return { run: active, created: false };

        if (!input.idempotencyKey) {
          const existingCompleted = await tx.codeAnalysisRun.findFirst({
            where: {
              repositoryId: input.repositoryId,
              ingestionJobId: input.ingestionJobId,
              commitSha: input.commitSha,
              pipelineVersion: input.pipelineVersion,
              status: { in: ['COMPLETED', 'PARTIAL'] },
            },
            orderBy: { completedAt: 'desc' },
          });
          if (existingCompleted) return { run: existingCompleted, created: false };
        }

        const run = await tx.codeAnalysisRun.create({
          data: {
            repositoryId: input.repositoryId,
            ingestionJobId: input.ingestionJobId,
            commitSha: input.commitSha,
            baseCommitSha: input.baseCommitSha,
            idempotencyKey: input.idempotencyKey ?? `auto:${randomUUID()}`,
            pipelineVersion: input.pipelineVersion,
            status: 'QUEUED',
            currentPhase: 'prepare_files',
            parserVersions: input.parserVersions,
          },
        });
        return { run, created: true };
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async claimNextRun(workerId: string): Promise<string | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO "CodeAnalysisWorkerLock" ("id", "leaseOwner", "leaseExpiresAt", "updatedAt")
          VALUES (${WORKER_LOCK_ID}, NULL, NULL, CURRENT_TIMESTAMP)
          ON CONFLICT ("id") DO NOTHING
        `;
        const lockRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "CodeAnalysisWorkerLock"
          WHERE "id" = ${WORKER_LOCK_ID} FOR UPDATE
        `;
        if (lockRows.length === 0) throw new GitHubIntegrationError('persistence_error');

        const lock = await tx.codeAnalysisWorkerLock.findUnique({
          where: { id: WORKER_LOCK_ID },
          select: { leaseOwner: true, leaseExpiresAt: true },
        });
        const now = new Date();
        if (lock?.leaseExpiresAt && lock.leaseExpiresAt > now && lock.leaseOwner !== workerId) {
          return null;
        }
        await tx.codeAnalysisWorkerLock.update({
          where: { id: WORKER_LOCK_ID },
          data: {
            leaseOwner: workerId,
            leaseExpiresAt: new Date(now.getTime() + LEASE_SECONDS * 1_000),
          },
        });

        const claimed = await tx.$queryRaw<Array<{ id: string }>>`
          WITH candidate AS (
            SELECT "id"
            FROM "CodeAnalysisRun"
            WHERE ("status" = 'QUEUED'::"CodeAnalysisStatus" AND ("retryAt" IS NULL OR "retryAt" <= CURRENT_TIMESTAMP))
               OR ("status" = 'RUNNING'::"CodeAnalysisStatus" AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= CURRENT_TIMESTAMP))
            ORDER BY "createdAt" ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 1
          )
          UPDATE "CodeAnalysisRun" AS run
          SET "status" = 'RUNNING'::"CodeAnalysisStatus",
              "startedAt" = COALESCE(run."startedAt", CURRENT_TIMESTAMP),
              "attemptCount" = run."attemptCount" + 1,
              "retryAt" = NULL,
              "leaseOwner" = ${workerId},
              "leaseExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '90 seconds',
              "heartbeatAt" = CURRENT_TIMESTAMP,
              "failureCategory" = NULL
          FROM candidate
          WHERE run."id" = candidate."id"
          RETURNING run."id"
        `;

        if (claimed.length === 0) {
          await tx.codeAnalysisWorkerLock.updateMany({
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

  async heartbeat(runId: string, workerId: string): Promise<boolean> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        const lock = await tx.codeAnalysisWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseExpiresAt: new Date(now.getTime() + LEASE_SECONDS * 1_000) },
        });
        if (lock.count !== 1) return false;
        const run = await tx.codeAnalysisRun.updateMany({
          where: { id: runId, status: 'RUNNING', leaseOwner: workerId },
          data: {
            heartbeatAt: now,
            leaseExpiresAt: new Date(now.getTime() + LEASE_SECONDS * 1_000),
          },
        });
        return run.count === 1;
      });
    } catch {
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async getRunForWorker(runId: string, workerId: string) {
    const run = await this.prisma.codeAnalysisRun.findFirst({
      where: { id: runId, status: 'RUNNING', leaseOwner: workerId },
    });
    if (!run) throw new GitHubIntegrationError('code_analysis_conflict');
    return run;
  }

  async getRun(runId: string) {
    const run = await this.prisma.codeAnalysisRun.findUnique({
      where: { id: runId },
      include: {
        repository: { select: { externalId: true } },
        promotion: { select: { runId: true } },
      },
    });
    if (!run) throw new GitHubIntegrationError('code_analysis_job_not_found');
    return run;
  }

  async insertPreparedFiles(
    runId: string,
    repositoryId: string,
    commitSha: string,
    workerId: string,
    entries: PreparedCodeFileInput[],
  ): Promise<void> {
    try {
      for (let index = 0; index < entries.length; index += BATCH_SIZE) {
        if (!(await this.heartbeat(runId, workerId))) {
          throw new GitHubIntegrationError('code_analysis_conflict');
        }
        const batch = entries.slice(index, index + BATCH_SIZE).map((entry) => ({
          runId,
          repositoryId,
          commitSha,
          path: entry.path,
          blobSha: entry.blobSha,
          sourceSize: entry.sourceSize,
          language: entry.language,
          parserStatus: entry.parserStatus,
          parserVersion: entry.parserVersion,
          extractorVersion: entry.extractorVersion,
          skipReason: entry.skipReason,
        }));
        await this.prisma.codeFileAnalysis.createMany({
          data: batch,
          skipDuplicates: true,
        });
      }
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async finalizePreparePhase(runId: string, workerId: string): Promise<void> {
    try {
      const [totalFiles, skippedFiles, unsupportedFiles] = await Promise.all([
        this.prisma.codeFileAnalysis.count({ where: { runId } }),
        this.prisma.codeFileAnalysis.count({ where: { runId, parserStatus: 'SKIPPED' } }),
        this.prisma.codeFileAnalysis.count({ where: { runId, parserStatus: 'UNSUPPORTED' } }),
      ]);
      const updated = await this.prisma.codeAnalysisRun.updateMany({
        where: { id: runId, status: 'RUNNING', leaseOwner: workerId },
        data: {
          totalFiles,
          skippedFiles,
          unsupportedFiles,
          processedFiles: skippedFiles + unsupportedFiles,
          currentPhase: 'parse_files',
        },
      });
      if (updated.count !== 1) throw new GitHubIntegrationError('code_analysis_conflict');
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async pendingFiles(runId: string, limit: number, languages?: readonly string[]) {
    return this.prisma.codeFileAnalysis.findMany({
      where: {
        runId,
        parserStatus: 'PENDING',
        ...(languages && languages.length > 0 ? { language: { in: [...languages] } } : {}),
      },
      orderBy: { path: 'asc' },
      take: limit,
      select: {
        id: true,
        path: true,
        blobSha: true,
        sourceSize: true,
        language: true,
        parserVersion: true,
        extractorVersion: true,
      },
    });
  }

  async pendingFilesPage(runId: string, cursor: string | undefined, limit: number) {
    return this.prisma.codeFileAnalysis.findMany({
      where: {
        runId,
        parserStatus: 'PENDING',
        ...(cursor ? { path: { gt: cursor } } : {}),
      },
      orderBy: { path: 'asc' },
      take: limit,
      select: {
        id: true,
        path: true,
        blobSha: true,
        sourceSize: true,
        language: true,
        parserVersion: true,
        extractorVersion: true,
      },
    });
  }

  async typeScriptFilesSummary(runId: string) {
    const files = await this.prisma.codeFileAnalysis.findMany({
      where: {
        runId,
        language: { in: ['typescript', 'javascript'] },
        parserStatus: { in: ['PENDING', 'PARSED'] },
      },
      orderBy: { path: 'asc' },
      select: {
        id: true,
        path: true,
        blobSha: true,
        sourceSize: true,
        parserStatus: true,
      },
    });
    let totalBytes = 0;
    for (const file of files) {
      totalBytes += Number(file.sourceSize ?? 0n);
    }
    return { files, totalBytes };
  }

  async snapshotConfigFiles(runId: string) {
    return this.prisma.codeFileAnalysis.findMany({
      where: {
        runId,
        blobSha: { not: null },
        parserStatus: { in: ['PENDING', 'PARSED', 'UNSUPPORTED'] },
        OR: [
          { path: 'tsconfig.json' },
          { path: { endsWith: '/tsconfig.json' } },
          { path: { endsWith: '.json' } },
          { path: 'go.mod' },
          { path: { endsWith: '/go.mod' } },
        ],
      },
      orderBy: { path: 'asc' },
      take: 250,
      select: { path: true, blobSha: true },
    });
  }

  async findCachedParsedFiles(
    repositoryId: string,
    candidates: Array<{ blobSha: string; parserVersion: string; extractorVersion: string }>,
  ): Promise<Map<string, CachedFileParseRecord>> {
    const uniqueBlobs = [...new Set(candidates.map((item) => item.blobSha))];
    if (uniqueBlobs.length === 0) return new Map();

    const rows = await this.prisma.codeFileAnalysis.findMany({
      where: {
        repositoryId,
        parserStatus: 'PARSED',
        blobSha: { in: uniqueBlobs },
        parseFacts: { not: Prisma.DbNull },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        blobSha: true,
        parserVersion: true,
        extractorVersion: true,
        parseFacts: true,
      },
    });

    const wanted = new Set(
      candidates.map((item) => `${item.blobSha}\0${item.parserVersion}\0${item.extractorVersion}`),
    );
    const cached = new Map<string, CachedFileParseRecord>();
    for (const row of rows) {
      if (!row.blobSha || !row.parserVersion || !row.extractorVersion) continue;
      const key = `${row.blobSha}\0${row.parserVersion}\0${row.extractorVersion}`;
      if (!wanted.has(key) || cached.has(key)) continue;
      const facts = deserializeFileParseFacts(row.parseFacts);
      if (!facts) continue;
      cached.set(key, {
        id: row.id,
        blobSha: row.blobSha,
        parserVersion: row.parserVersion,
        extractorVersion: row.extractorVersion,
        parseFacts: facts,
        diagnostics: facts.diagnostics,
      });
    }
    return cached;
  }

  async markFileResult(
    runId: string,
    workerId: string,
    fileId: string,
    result: {
      parserStatus: 'PARSED' | 'SKIPPED' | 'UNSUPPORTED' | 'FAILED';
      skipReason?: string | null;
      cacheSourceFileId?: string | null;
      parseFacts?: CodeJsonObject | null;
      diagnostics?: ParseDiagnostic[];
      symbolCount?: number;
      relationshipCount?: number;
      diagnosticCount?: number;
    },
  ): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const ownedRun = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "CodeAnalysisRun"
          WHERE "id" = ${runId} AND "status" = 'RUNNING'::"CodeAnalysisStatus" AND "leaseOwner" = ${workerId}
          FOR UPDATE
        `;
        if (ownedRun.length !== 1) throw new GitHubIntegrationError('code_analysis_conflict');
        const updated = await tx.codeFileAnalysis.updateMany({
          where: { id: fileId, runId, parserStatus: 'PENDING' },
          data: {
            parserStatus: result.parserStatus,
            skipReason: result.skipReason ?? null,
            cacheSourceFileId: result.cacheSourceFileId ?? null,
            parseFacts: result.parseFacts ?? Prisma.DbNull,
            diagnostics: result.diagnostics && result.diagnostics.length > 0
              ? diagnosticJsonList(result.diagnostics)
              : Prisma.DbNull,
            symbolCount: result.symbolCount ?? 0,
            relationshipCount: result.relationshipCount ?? 0,
            diagnosticCount: result.diagnosticCount ?? 0,
          },
        });
        if (updated.count !== 1) return;
        await tx.codeAnalysisRun.update({
          where: { id: runId },
          data: {
            processedFiles: { increment: 1 },
            ...(result.parserStatus === 'PARSED' ? { parsedFiles: { increment: 1 } } : {}),
            ...(result.parserStatus === 'SKIPPED' ? { skippedFiles: { increment: 1 } } : {}),
            ...(result.parserStatus === 'UNSUPPORTED' ? { unsupportedFiles: { increment: 1 } } : {}),
            ...(result.parserStatus === 'FAILED' ? { failedFiles: { increment: 1 } } : {}),
          },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async transitionToResolvePhase(
    runId: string,
    workerId: string,
    reducedSemanticCoverage: boolean,
  ): Promise<void> {
    try {
      const [totalFiles, parsedFiles, skippedFiles, unsupportedFiles, failedFiles] = await Promise.all([
        this.prisma.codeFileAnalysis.count({ where: { runId } }),
        this.prisma.codeFileAnalysis.count({ where: { runId, parserStatus: 'PARSED' } }),
        this.prisma.codeFileAnalysis.count({ where: { runId, parserStatus: 'SKIPPED' } }),
        this.prisma.codeFileAnalysis.count({ where: { runId, parserStatus: 'UNSUPPORTED' } }),
        this.prisma.codeFileAnalysis.count({ where: { runId, parserStatus: 'FAILED' } }),
      ]);
      const updated = await this.prisma.codeAnalysisRun.updateMany({
        where: { id: runId, status: 'RUNNING', leaseOwner: workerId },
        data: {
          totalFiles,
          parsedFiles,
          skippedFiles,
          unsupportedFiles,
          failedFiles,
          processedFiles: parsedFiles + skippedFiles + unsupportedFiles + failedFiles,
          currentPhase: 'resolve_relationships',
          ...(reducedSemanticCoverage
            ? { diagnostics: { reducedSemanticCoverage: true, reason: 'typescript_program_limit' } }
            : {}),
        },
      });
      if (updated.count !== 1) throw new GitHubIntegrationError('code_analysis_conflict');
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async clearRunGraph(runId: string, workerId: string): Promise<void> {
    try {
      if (!(await this.heartbeat(runId, workerId))) {
        throw new GitHubIntegrationError('code_analysis_conflict');
      }
      await this.prisma.codeRelationship.deleteMany({ where: { runId } });
      await this.prisma.codeEntity.deleteMany({ where: { runId } });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async listParsedFileFactsPage(runId: string, cursor: string | undefined, limit: number) {
    return this.prisma.codeFileAnalysis.findMany({
      where: {
        runId,
        parserStatus: 'PARSED',
        ...(cursor ? { path: { gt: cursor } } : {}),
      },
      orderBy: { path: 'asc' },
      take: limit,
      select: { path: true, parseFacts: true },
    });
  }

  async listAllFileStatusesPage(runId: string, cursor: string | undefined, limit: number) {
    return this.prisma.codeFileAnalysis.findMany({
      where: {
        runId,
        ...(cursor ? { path: { gt: cursor } } : {}),
      },
      orderBy: { path: 'asc' },
      take: limit,
      select: { path: true, parserStatus: true, language: true },
    });
  }

  async insertEntities(
    runId: string,
    repositoryId: string,
    commitSha: string,
    workerId: string,
    entities: readonly EntityFact[],
  ): Promise<void> {
    try {
      for (let index = 0; index < entities.length; index += BATCH_SIZE) {
        if (!(await this.heartbeat(runId, workerId))) {
          throw new GitHubIntegrationError('code_analysis_conflict');
        }
        const batch = entities.slice(index, index + BATCH_SIZE).map((entity) => ({
          id: deterministicEntityId(runId, entity.identityKey),
          runId,
          repositoryId,
          commitSha,
          identityKey: entity.identityKey,
          entityType: entity.entityType,
          name: entity.name,
          qualifiedName: entity.qualifiedName ?? null,
          path: entity.path,
          startLine: entity.startLine ?? null,
          endLine: entity.endLine ?? null,
          language: entity.language ?? null,
          visibility: entity.visibility ?? null,
          extractorName: entity.extractorName,
          extractorVersion: entity.extractorVersion,
          metadata: entity.metadata ?? Prisma.DbNull,
        }));
        await this.prisma.codeEntity.createMany({ data: batch, skipDuplicates: true });
      }
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async insertRelationships(
    runId: string,
    repositoryId: string,
    commitSha: string,
    workerId: string,
    relationships: readonly RelationshipFact[],
  ): Promise<void> {
    try {
      for (let index = 0; index < relationships.length; index += BATCH_SIZE) {
        if (!(await this.heartbeat(runId, workerId))) {
          throw new GitHubIntegrationError('code_analysis_conflict');
        }
        const batch = relationships.slice(index, index + BATCH_SIZE).map((rel) => {
          const isResolved = rel.resolutionState === 'RESOLVED' && Boolean(rel.targetIdentityKey);
          const targetEntityId = isResolved && rel.targetIdentityKey
            ? deterministicEntityId(runId, rel.targetIdentityKey)
            : null;
          return {
            id: deterministicRelationshipId(runId, rel.identityKey),
            runId,
            repositoryId,
            commitSha,
            identityKey: rel.identityKey,
            sourceEntityId: deterministicEntityId(runId, rel.sourceIdentityKey),
            targetEntityId,
            targetRunId: targetEntityId ? runId : null,
            relationshipType: rel.relationshipType,
            resolutionState: rel.resolutionState,
            unresolvedReference: isResolved ? null : (rel.unresolvedReference ?? null),
            evidenceFilePath: rel.evidenceFilePath,
            evidenceStartLine: rel.evidenceStartLine ?? null,
            evidenceEndLine: rel.evidenceEndLine ?? null,
            extractorName: rel.extractorName,
            extractorVersion: rel.extractorVersion,
            metadata: rel.metadata ?? Prisma.DbNull,
          };
        });
        await this.prisma.codeRelationship.createMany({ data: batch, skipDuplicates: true });
      }
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async setPhase(runId: string, workerId: string, currentPhase: string): Promise<void> {
    try {
      const updated = await this.prisma.codeAnalysisRun.updateMany({
        where: { id: runId, status: 'RUNNING', leaseOwner: workerId },
        data: { currentPhase },
      });
      if (updated.count !== 1) throw new GitHubIntegrationError('code_analysis_conflict');
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async finalizeRun(runId: string, workerId: string): Promise<void> {
    try {
      const run = await this.getRunForWorker(runId, workerId);
      const [
        parsedFiles,
        skippedFiles,
        unsupportedFiles,
        failedFiles,
        entityCount,
        relationshipCount,
        resolvedCount,
        unresolvedCount,
      ] = await Promise.all([
        this.prisma.codeFileAnalysis.count({ where: { runId, parserStatus: 'PARSED' } }),
        this.prisma.codeFileAnalysis.count({ where: { runId, parserStatus: 'SKIPPED' } }),
        this.prisma.codeFileAnalysis.count({ where: { runId, parserStatus: 'UNSUPPORTED' } }),
        this.prisma.codeFileAnalysis.count({ where: { runId, parserStatus: 'FAILED' } }),
        this.prisma.codeEntity.count({ where: { runId, repositoryId: run.repositoryId } }),
        this.prisma.codeRelationship.count({ where: { runId, repositoryId: run.repositoryId } }),
        this.prisma.codeRelationship.count({
          where: { runId, repositoryId: run.repositoryId, resolutionState: 'RESOLVED' },
        }),
        this.prisma.codeRelationship.count({
          where: { runId, repositoryId: run.repositoryId, resolutionState: { in: ['UNRESOLVED', 'AMBIGUOUS'] } },
        }),
      ]);

      const shouldFail = parsedFiles === 0 && failedFiles > 0;
      const finalStatus = shouldFail ? 'FAILED' : (failedFiles > 0 ? 'PARTIAL' : 'COMPLETED');
      const completedAt = new Date();

      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.codeAnalysisRun.updateMany({
          where: { id: runId, status: 'RUNNING', leaseOwner: workerId },
          data: {
            status: finalStatus,
            currentPhase: 'finalize',
            parsedFiles,
            skippedFiles,
            unsupportedFiles,
            failedFiles,
            processedFiles: parsedFiles + skippedFiles + unsupportedFiles + failedFiles,
            entityCount,
            relationshipCount,
            resolvedCount,
            unresolvedCount,
            failureCategory: shouldFail ? 'file_analysis_failed' : null,
            completedAt,
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        if (owned.count !== 1) throw new GitHubIntegrationError('code_analysis_conflict');

        if (!shouldFail) {
          await tx.gitHubCodeAnalysisPromotion.upsert({
            where: { repositoryId: run.repositoryId },
            create: { repositoryId: run.repositoryId, runId },
            update: { runId },
          });
        }

        await tx.codeAnalysisWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseOwner: null, leaseExpiresAt: null },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async retryRun(runId: string, workerId: string, retryAt: Date, category: string): Promise<void> {
    try {
      const run = await this.getRunForWorker(runId, workerId);
      if (run.attemptCount >= 3) {
        await this.failRun(runId, workerId, category);
        return;
      }
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.codeAnalysisRun.updateMany({
          where: { id: runId, status: 'RUNNING', leaseOwner: workerId },
          data: {
            status: 'QUEUED',
            retryAt,
            failureCategory: category,
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        if (owned.count !== 1) throw new GitHubIntegrationError('code_analysis_conflict');
        await tx.codeAnalysisWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseOwner: null, leaseExpiresAt: null },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async failRun(runId: string, workerId: string, category: string): Promise<void> {
    try {
      await this.getRunForWorker(runId, workerId);
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.codeAnalysisRun.updateMany({
          where: { id: runId, status: 'RUNNING', leaseOwner: workerId },
          data: {
            status: 'FAILED',
            failureCategory: category,
            completedAt: new Date(),
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        if (owned.count !== 1) throw new GitHubIntegrationError('code_analysis_conflict');
        await tx.codeAnalysisWorkerLock.updateMany({
          where: { id: WORKER_LOCK_ID, leaseOwner: workerId },
          data: { leaseOwner: null, leaseExpiresAt: null },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async resolveQuerySnapshot(externalRepositoryId: bigint, commitSha?: string): Promise<SnapshotContext> {
    const repository = await this.prisma.gitHubRepository.findUnique({
      where: { externalId: externalRepositoryId },
      select: { id: true, externalId: true, fullName: true },
    });
    if (!repository) throw new GitHubIntegrationError('repository_not_found');

    if (commitSha) {
      const run = await this.prisma.codeAnalysisRun.findFirst({
        where: {
          repositoryId: repository.id,
          commitSha,
          status: { in: ['COMPLETED', 'PARTIAL'] },
        },
        orderBy: { completedAt: 'desc' },
      });
      if (!run) throw new GitHubIntegrationError('code_analysis_snapshot_not_found');
      return {
        repositoryId: repository.id,
        externalRepositoryId: repository.externalId,
        fullName: repository.fullName,
        runId: run.id,
        ingestionJobId: run.ingestionJobId,
        commitSha: run.commitSha,
        baseCommitSha: run.baseCommitSha,
        pipelineVersion: run.pipelineVersion,
        status: run.status,
        completedAt: run.completedAt,
        parserVersions: run.parserVersions,
        diagnostics: run.diagnostics,
      };
    }

    const promotion = await this.prisma.gitHubCodeAnalysisPromotion.findUnique({
      where: { repositoryId: repository.id },
      include: { run: true },
    });
    const run = promotion?.run;
    if (!run || (run.status !== 'COMPLETED' && run.status !== 'PARTIAL')) {
      throw new GitHubIntegrationError('code_analysis_snapshot_not_found');
    }
    return {
      repositoryId: repository.id,
      externalRepositoryId: repository.externalId,
      fullName: repository.fullName,
      runId: run.id,
      ingestionJobId: run.ingestionJobId,
      commitSha: run.commitSha,
      baseCommitSha: run.baseCommitSha,
      pipelineVersion: run.pipelineVersion,
      status: run.status,
      completedAt: run.completedAt,
      parserVersions: run.parserVersions,
      diagnostics: run.diagnostics,
    };
  }

  async getSummary(externalRepositoryId: bigint, commitSha?: string) {
    const snapshot = await this.resolveQuerySnapshot(externalRepositoryId, commitSha);
    const [run, languageGroups, entityTypeGroups, relationshipGroups] = await Promise.all([
      this.prisma.codeAnalysisRun.findFirst({
        where: { id: snapshot.runId, repositoryId: snapshot.repositoryId },
        select: {
          totalFiles: true,
          parsedFiles: true,
          skippedFiles: true,
          unsupportedFiles: true,
          failedFiles: true,
          entityCount: true,
          relationshipCount: true,
          resolvedCount: true,
          unresolvedCount: true,
        },
      }),
      this.prisma.codeFileAnalysis.groupBy({
        by: ['language'],
        where: { runId: snapshot.runId, repositoryId: snapshot.repositoryId, parserStatus: 'PARSED' },
        _count: { _all: true },
      }),
      this.prisma.codeEntity.groupBy({
        by: ['entityType'],
        where: { runId: snapshot.runId, repositoryId: snapshot.repositoryId },
        _count: { _all: true },
      }),
      this.prisma.codeRelationship.groupBy({
        by: ['relationshipType', 'resolutionState'],
        where: { runId: snapshot.runId, repositoryId: snapshot.repositoryId },
        _count: { _all: true },
      }),
    ]);

    return {
      snapshot,
      counts: run ?? {
        totalFiles: 0,
        parsedFiles: 0,
        skippedFiles: 0,
        unsupportedFiles: 0,
        failedFiles: 0,
        entityCount: 0,
        relationshipCount: 0,
        resolvedCount: 0,
        unresolvedCount: 0,
      },
      languages: languageGroups.map((group) => ({
        language: group.language ?? 'unknown',
        files: group._count._all,
      })),
      entityTypes: entityTypeGroups.map((group) => ({
        entityType: group.entityType,
        count: group._count._all,
      })),
      relationshipTypes: relationshipGroups.map((group) => ({
        relationshipType: group.relationshipType,
        resolutionState: group.resolutionState,
        count: group._count._all,
      })),
    };
  }

  async listEntities(
    externalRepositoryId: bigint,
    query: {
      commitSha?: string;
      entityType?: string;
      language?: string;
      path?: string;
      q?: string;
      cursor?: string;
      limit: number;
    },
  ) {
    const snapshot = await this.resolveQuerySnapshot(externalRepositoryId, query.commitSha);
    const cursorPosition = query.cursor ? decodeRunCursor(query.cursor) : null;
    if (cursorPosition && cursorPosition.runId !== snapshot.runId) {
      throw new GitHubIntegrationError('code_analysis_conflict');
    }
    const rows = await this.prisma.codeEntity.findMany({
      where: {
        runId: snapshot.runId,
        repositoryId: snapshot.repositoryId,
        ...(query.entityType ? { entityType: query.entityType } : {}),
        ...(query.language ? { language: query.language } : {}),
        ...(query.path ? { path: query.path } : {}),
        ...(query.q
          ? {
              OR: [
                { name: { contains: query.q, mode: 'insensitive' } },
                { qualifiedName: { contains: query.q, mode: 'insensitive' } },
              ],
            }
          : {}),
        ...(cursorPosition ? { id: { gt: cursorPosition.id } } : {}),
      },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
      select: {
        id: true,
        entityType: true,
        name: true,
        qualifiedName: true,
        path: true,
        startLine: true,
        endLine: true,
        language: true,
        visibility: true,
        extractorName: true,
        extractorVersion: true,
        metadata: true,
      },
    });
    const hasMore = rows.length > query.limit;
    const entities = hasMore ? rows.slice(0, query.limit) : rows;
    const last = entities.at(-1);
    return {
      snapshot,
      entities,
      nextCursor: hasMore && last ? encodeRunCursor(snapshot.runId, last.id) : null,
    };
  }

  async listRelationships(
    externalRepositoryId: bigint,
    query: {
      commitSha?: string;
      relationshipType?: string;
      resolutionState?: ResolutionState;
      sourceEntityId?: string;
      targetEntityId?: string;
      path?: string;
      cursor?: string;
      limit: number;
    },
  ) {
    const snapshot = await this.resolveQuerySnapshot(externalRepositoryId, query.commitSha);
    const cursorPosition = query.cursor ? decodeRunCursor(query.cursor) : null;
    if (cursorPosition && cursorPosition.runId !== snapshot.runId) {
      throw new GitHubIntegrationError('code_analysis_conflict');
    }
    const rows = await this.prisma.codeRelationship.findMany({
      where: {
        runId: snapshot.runId,
        repositoryId: snapshot.repositoryId,
        ...(query.relationshipType ? { relationshipType: query.relationshipType } : {}),
        ...(query.resolutionState ? { resolutionState: query.resolutionState } : {}),
        ...(query.sourceEntityId ? { sourceEntityId: query.sourceEntityId } : {}),
        ...(query.targetEntityId ? { targetEntityId: query.targetEntityId } : {}),
        ...(query.path ? { evidenceFilePath: query.path } : {}),
        ...(cursorPosition ? { id: { gt: cursorPosition.id } } : {}),
      },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
      select: {
        id: true,
        sourceEntityId: true,
        targetEntityId: true,
        relationshipType: true,
        resolutionState: true,
        unresolvedReference: true,
        evidenceFilePath: true,
        evidenceStartLine: true,
        evidenceEndLine: true,
        extractorName: true,
        extractorVersion: true,
        metadata: true,
        sourceEntity: {
          select: { id: true, entityType: true, name: true, qualifiedName: true, path: true },
        },
        targetEntity: {
          select: { id: true, entityType: true, name: true, qualifiedName: true, path: true },
        },
      },
    });
    const hasMore = rows.length > query.limit;
    const relationships = hasMore ? rows.slice(0, query.limit) : rows;
    const last = relationships.at(-1);
    return {
      snapshot,
      relationships,
      nextCursor: hasMore && last ? encodeRunCursor(snapshot.runId, last.id) : null,
    };
  }

  async getGraph(
    externalRepositoryId: bigint,
    query: {
      commitSha?: string;
      rootEntityId?: string;
      path?: string;
      depth: number;
      limit: number;
    },
  ) {
    const snapshot = await this.resolveQuerySnapshot(externalRepositoryId, query.commitSha);
    const seedEntities = await this.prisma.codeEntity.findMany({
      where: {
        runId: snapshot.runId,
        repositoryId: snapshot.repositoryId,
        ...(query.rootEntityId ? { id: query.rootEntityId } : {}),
        ...(query.path ? { path: query.path } : {}),
      },
      orderBy: { id: 'asc' },
      take: query.limit,
      select: {
        id: true,
        entityType: true,
        name: true,
        qualifiedName: true,
        path: true,
        startLine: true,
        endLine: true,
        language: true,
        visibility: true,
        metadata: true,
      },
    });
    if (query.rootEntityId && seedEntities.length === 0) {
      throw new GitHubIntegrationError('code_analysis_snapshot_not_found');
    }

    const nodes = new Map(seedEntities.map((entity) => [entity.id, entity]));
    const edges = new Map<string, {
      id: string;
      sourceEntityId: string;
      targetEntityId: string | null;
      relationshipType: string;
      resolutionState: string;
      unresolvedReference: string | null;
      evidenceFilePath: string;
      evidenceStartLine: number | null;
      metadata: Prisma.JsonValue | null;
    }>();

    let frontier = seedEntities.map((entity) => entity.id);
    let truncated = false;

    for (let hop = 0; hop < query.depth && frontier.length > 0 && edges.size < query.limit; hop += 1) {
      const remainingEdgeCapacity = Math.max(1, query.limit - edges.size);
      const related = await this.prisma.codeRelationship.findMany({
        where: {
          runId: snapshot.runId,
          repositoryId: snapshot.repositoryId,
          OR: [
            { sourceEntityId: { in: frontier } },
            { targetEntityId: { in: frontier } },
          ],
        },
        orderBy: { id: 'asc' },
        take: remainingEdgeCapacity + 1,
        select: {
          id: true,
          sourceEntityId: true,
          targetEntityId: true,
          relationshipType: true,
          resolutionState: true,
          unresolvedReference: true,
          evidenceFilePath: true,
          evidenceStartLine: true,
          metadata: true,
        },
      });
      if (related.length > remainingEdgeCapacity) truncated = true;
      const nextIds = new Set<string>();
      for (const edge of related.slice(0, remainingEdgeCapacity)) {
        edges.set(edge.id, edge);
        if (!nodes.has(edge.sourceEntityId)) nextIds.add(edge.sourceEntityId);
        if (edge.targetEntityId && !nodes.has(edge.targetEntityId)) nextIds.add(edge.targetEntityId);
      }
      if (nextIds.size > 0 && nodes.size < query.limit) {
        const missing = await this.prisma.codeEntity.findMany({
          where: {
            runId: snapshot.runId,
            repositoryId: snapshot.repositoryId,
            id: { in: [...nextIds] },
          },
          take: Math.max(1, query.limit - nodes.size),
          select: {
            id: true,
            entityType: true,
            name: true,
            qualifiedName: true,
            path: true,
            startLine: true,
            endLine: true,
            language: true,
            visibility: true,
            metadata: true,
          },
        });
        for (const entity of missing) nodes.set(entity.id, entity);
        frontier = missing.map((entity) => entity.id);
      } else {
        if (nextIds.size > 0) truncated = true;
        frontier = [];
      }
    }

    return {
      snapshot,
      truncated,
      nodes: [...nodes.values()],
      edges: [...edges.values()],
    };
  }

  async listEndpoints(
    externalRepositoryId: bigint,
    query: {
      commitSha?: string;
      framework?: string;
      method?: string;
      cursor?: string;
      limit: number;
    },
  ) {
    const snapshot = await this.resolveQuerySnapshot(externalRepositoryId, query.commitSha);
    const cursorPosition = query.cursor ? decodeRunCursor(query.cursor) : null;
    if (cursorPosition && cursorPosition.runId !== snapshot.runId) {
      throw new GitHubIntegrationError('code_analysis_conflict');
    }
    const rows = await this.prisma.codeEntity.findMany({
      where: {
        runId: snapshot.runId,
        repositoryId: snapshot.repositoryId,
        entityType: 'API_ENDPOINT',
        ...(query.method ? { name: { startsWith: `${query.method.toUpperCase()} ` } } : {}),
        ...(query.framework ? { metadata: { path: ['framework'], equals: query.framework } } : {}),
        ...(cursorPosition ? { id: { gt: cursorPosition.id } } : {}),
      },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
      select: {
        id: true,
        name: true,
        qualifiedName: true,
        path: true,
        startLine: true,
        language: true,
        metadata: true,
        relationshipsFrom: {
          where: { runId: snapshot.runId, relationshipType: 'HANDLED_BY' },
          select: {
            resolutionState: true,
            unresolvedReference: true,
            targetEntity: {
              select: { id: true, entityType: true, name: true, qualifiedName: true, path: true, startLine: true },
            },
          },
        },
      },
    });
    const hasMore = rows.length > query.limit;
    const endpoints = hasMore ? rows.slice(0, query.limit) : rows;
    const last = endpoints.at(-1);
    return {
      snapshot,
      endpoints: endpoints.map(({ relationshipsFrom, ...endpoint }) => ({
        ...endpoint,
        handler: relationshipsFrom[0]
          ? {
              resolutionState: relationshipsFrom[0].resolutionState,
              unresolvedReference: relationshipsFrom[0].unresolvedReference,
              entity: relationshipsFrom[0].targetEntity,
            }
          : null,
      })),
      nextCursor: hasMore && last ? encodeRunCursor(snapshot.runId, last.id) : null,
    };
  }

  async listModels(
    externalRepositoryId: bigint,
    query: {
      commitSha?: string;
      kind?: string;
      cursor?: string;
      limit: number;
    },
  ) {
    const snapshot = await this.resolveQuerySnapshot(externalRepositoryId, query.commitSha);
    const cursorPosition = query.cursor ? decodeRunCursor(query.cursor) : null;
    if (cursorPosition && cursorPosition.runId !== snapshot.runId) {
      throw new GitHubIntegrationError('code_analysis_conflict');
    }
    const entityTypes = query.kind === 'database'
      ? ['DATABASE_MODEL']
      : query.kind === 'enum'
        ? ['DATABASE_ENUM']
        : query.kind === 'api_schema'
          ? ['API_SCHEMA']
          : ['DATABASE_MODEL', 'DATABASE_ENUM', 'API_SCHEMA'];

    const rows = await this.prisma.codeEntity.findMany({
      where: {
        runId: snapshot.runId,
        repositoryId: snapshot.repositoryId,
        entityType: { in: entityTypes },
        ...(cursorPosition ? { id: { gt: cursorPosition.id } } : {}),
      },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
      select: {
        id: true,
        entityType: true,
        name: true,
        qualifiedName: true,
        path: true,
        startLine: true,
        language: true,
        metadata: true,
        relationshipsFrom: {
          where: { runId: snapshot.runId, relationshipType: 'HAS_FIELD' },
          select: {
            targetEntity: {
              select: {
                id: true,
                entityType: true,
                name: true,
                qualifiedName: true,
                startLine: true,
                metadata: true,
                relationshipsFrom: {
                  where: {
                    runId: snapshot.runId,
                    relationshipType: { in: ['RELATES_TO_MODEL', 'REFERENCES_DATABASE_MODEL'] },
                  },
                  select: {
                    relationshipType: true,
                    resolutionState: true,
                    unresolvedReference: true,
                    targetEntity: {
                      select: { id: true, entityType: true, name: true, path: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const hasMore = rows.length > query.limit;
    const models = hasMore ? rows.slice(0, query.limit) : rows;
    const last = models.at(-1);
    return {
      snapshot,
      models: models.map(({ relationshipsFrom, ...model }) => ({
        ...model,
        fields: relationshipsFrom
          .map((link) => link.targetEntity)
          .filter((field): field is NonNullable<typeof field> => field !== null)
          .map(({ relationshipsFrom: fieldRelations, ...field }) => ({
            ...field,
            relations: fieldRelations,
          })),
      })),
      nextCursor: hasMore && last ? encodeRunCursor(snapshot.runId, last.id) : null,
    };
  }
}
