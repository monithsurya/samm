import { Injectable } from '@nestjs/common';
import { GitHubIntegrationError } from './github.errors.js';
import { GitHubIngestionPersistence } from './github.ingestion.persistence.js';
import { GitHubIngestionService } from './github.ingestion.service.js';
import { assertSourceEncryptionConfigured } from './github.source-crypto.js';
import {
  CODE_EXTRACTOR_VERSION,
  CODE_PIPELINE_VERSION,
  languageForPath,
} from './github.code-analysis.identity.js';
import {
  deserializeFileParseFacts,
  serializeFileParseFacts,
  toCodeLanguage,
} from './github.code-analysis.json.js';
import { CodeParserRegistry } from './github.code-analysis.parsers.js';
import {
  CodeAnalysisPersistence,
  type PreparedCodeFileInput,
} from './github.code-analysis.persistence.js';
import { resolveCommitGraph } from './github.code-analysis.resolver.js';
import {
  MAX_TS_PROGRAM_BYTES,
  MAX_TS_PROGRAM_FILES,
} from './github.code-analysis.typescript.js';
import type {
  CodeLanguage,
  FileParseFacts,
  ResolutionState,
} from './github.code-analysis.types.js';

const PREPARE_PAGE_SIZE = 400;
const PARSE_BATCH_SIZE = 20;
const PARSE_CONCURRENCY = 4;
const CACHE_PAGE_SIZE = 200;
const RESOLVE_PAGE_SIZE = 250;
const MAX_RETRY_DELAY_MS = 5 * 60 * 1_000;

function isFatalRunError(error: unknown): boolean {
  return error instanceof GitHubIntegrationError && [
    'source_encryption_unconfigured',
    'code_analysis_conflict',
    'invalid_code_analysis_request',
    'code_analysis_snapshot_not_found',
    'repository_not_found',
  ].includes(error.category);
}

function safeErrorCategory(error: unknown): string {
  return error instanceof GitHubIntegrationError ? error.category : 'persistence_error';
}

function isRetryableRunError(error: unknown): boolean {
  if (error instanceof GitHubIntegrationError) {
    return error.category === 'persistence_error';
  }
  return true;
}

async function runBoundedConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item !== undefined) await worker(item);
    }
  });
  await Promise.all(runners);
}

@Injectable()
export class GitHubCodeAnalysisService {
  private readonly ingestionPersistence: GitHubIngestionPersistence;
  private readonly ingestionService: GitHubIngestionService;
  private readonly persistence: CodeAnalysisPersistence;
  private readonly parserRegistry: CodeParserRegistry;

  constructor(
    ingestionPersistence: GitHubIngestionPersistence,
    ingestionService: GitHubIngestionService,
    persistence: CodeAnalysisPersistence,
    parserRegistry: CodeParserRegistry = new CodeParserRegistry(),
  ) {
    this.ingestionPersistence = ingestionPersistence;
    this.ingestionService = ingestionService;
    this.persistence = persistence;
    this.parserRegistry = parserRegistry;
  }

  async start(
    externalRepositoryId: bigint,
    idempotencyKey: string | null,
    commitSha?: string,
  ) {
    if (
      idempotencyKey !== null &&
      (idempotencyKey.length < 1 || idempotencyKey.length > 128 || /[\r\n]/.test(idempotencyKey))
    ) {
      throw new GitHubIntegrationError('invalid_code_analysis_request');
    }
    if (commitSha !== undefined && !/^[0-9a-f]{7,64}$/i.test(commitSha)) {
      throw new GitHubIntegrationError('invalid_code_analysis_request');
    }
    assertSourceEncryptionConfigured();
    const snapshot = await this.ingestionPersistence.analysisSnapshot(externalRepositoryId, commitSha);
    const queued = await this.persistence.enqueueRun({
      repositoryId: snapshot.repositoryId,
      ingestionJobId: snapshot.ingestionJobId,
      commitSha: snapshot.commitSha,
      baseCommitSha: snapshot.baseCommitSha,
      idempotencyKey,
      pipelineVersion: CODE_PIPELINE_VERSION,
      parserVersions: this.parserRegistry.versions(),
    });
    return {
      jobId: queued.run.id,
      repositoryId: externalRepositoryId.toString(),
      ingestionJobId: queued.run.ingestionJobId,
      commitSha: queued.run.commitSha,
      baseCommitSha: queued.run.baseCommitSha,
      pipelineVersion: queued.run.pipelineVersion,
      status: queued.run.status,
      currentPhase: queued.run.currentPhase,
      created: queued.created,
      progress: {
        totalFiles: queued.run.totalFiles,
        processedFiles: queued.run.processedFiles,
        parsedFiles: queued.run.parsedFiles,
        skippedFiles: queued.run.skippedFiles,
        unsupportedFiles: queued.run.unsupportedFiles,
        failedFiles: queued.run.failedFiles,
        entityCount: queued.run.entityCount,
        relationshipCount: queued.run.relationshipCount,
        resolvedCount: queued.run.resolvedCount,
        unresolvedCount: queued.run.unresolvedCount,
      },
    };
  }

  async processRun(runId: string, workerId: string): Promise<void> {
    assertSourceEncryptionConfigured();
    let run = await this.persistence.getRunForWorker(runId, workerId);

    if (run.currentPhase === 'prepare_files') {
      let cursor: string | undefined;
      while (true) {
        const page = await this.ingestionPersistence.analysisFilePage(
          run.ingestionJobId,
          cursor,
          PREPARE_PAGE_SIZE,
        );
        if (page.length === 0) break;
        cursor = page[page.length - 1]?.path;

        const prepared: PreparedCodeFileInput[] = page.map((file) => {
          const language = languageForPath(file.path);
          if (!file.eligible || file.status !== 'ingested' || !file.blobSha) {
            return {
              path: file.path,
              blobSha: file.blobSha,
              sourceSize: file.size,
              language,
              parserStatus: 'SKIPPED',
              parserVersion: null,
              extractorVersion: null,
              skipReason: file.skipReason ?? (file.status === 'deleted' ? 'deleted' : 'not_ingested'),
            };
          }
          if (!language) {
            return {
              path: file.path,
              blobSha: file.blobSha,
              sourceSize: file.size,
              language: null,
              parserStatus: 'UNSUPPORTED',
              parserVersion: null,
              extractorVersion: null,
              skipReason: 'unsupported_language',
            };
          }
          return {
            path: file.path,
            blobSha: file.blobSha,
            sourceSize: file.size,
            language,
            parserStatus: 'PENDING',
            parserVersion: this.parserRegistry.parserVersion(language),
            extractorVersion: CODE_EXTRACTOR_VERSION,
            skipReason: null,
          };
        });

        await this.persistence.insertPreparedFiles(
          run.id,
          run.repositoryId,
          run.commitSha,
          workerId,
          prepared,
        );
        if (page.length < PREPARE_PAGE_SIZE) break;
      }

      await this.persistence.finalizePreparePhase(run.id, workerId);
    }

    run = await this.persistence.getRunForWorker(runId, workerId);
    if (run.currentPhase === 'parse_files') {
      await this.applyCachedParses(run.id, run.repositoryId, workerId);
      const reducedSemanticCoverage = await this.parseTypeScriptFiles(
        run.id,
        run.ingestionJobId,
        workerId,
      );
      await this.parseRemainingFiles(run.id, run.ingestionJobId, workerId);
      await this.persistence.transitionToResolvePhase(run.id, workerId, reducedSemanticCoverage);
    }

    run = await this.persistence.getRunForWorker(runId, workerId);
    if (run.currentPhase === 'resolve_relationships') {
      await this.persistence.clearRunGraph(run.id, workerId);
      const parsedFacts: FileParseFacts[] = [];
      let cursor: string | undefined;
      while (true) {
        if (!(await this.persistence.heartbeat(run.id, workerId))) {
          throw new GitHubIntegrationError('code_analysis_conflict');
        }
        const page = await this.persistence.listParsedFileFactsPage(run.id, cursor, RESOLVE_PAGE_SIZE);
        if (page.length === 0) break;
        cursor = page[page.length - 1]?.path;
        for (const row of page) {
          const deserialized = deserializeFileParseFacts(row.parseFacts);
          if (deserialized) parsedFacts.push(deserialized);
        }
        if (page.length < RESOLVE_PAGE_SIZE) break;
      }

      const allSnapshotFiles = new Map<string, { status: string; language: CodeLanguage | null }>();
      let statusCursor: string | undefined;
      while (true) {
        const statusPage = await this.persistence.listAllFileStatusesPage(
          run.id,
          statusCursor,
          PREPARE_PAGE_SIZE,
        );
        if (statusPage.length === 0) break;
        statusCursor = statusPage[statusPage.length - 1]?.path;
        for (const row of statusPage) {
          allSnapshotFiles.set(row.path, {
            status: row.parserStatus,
            language: toCodeLanguage(row.language),
          });
        }
        if (statusPage.length < PREPARE_PAGE_SIZE) break;
      }

      const configFiles = await this.readSnapshotConfigFiles(run.id, run.ingestionJobId);
      const resolved = resolveCommitGraph(parsedFacts, configFiles, allSnapshotFiles);
      configFiles.clear();

      await this.persistence.insertEntities(
        run.id,
        run.repositoryId,
        run.commitSha,
        workerId,
        resolved.entities,
      );
      await this.persistence.insertRelationships(
        run.id,
        run.repositoryId,
        run.commitSha,
        workerId,
        resolved.relationships,
      );
      await this.persistence.setPhase(run.id, workerId, 'finalize');
    }

    run = await this.persistence.getRunForWorker(runId, workerId);
    if (run.currentPhase === 'finalize') {
      await this.persistence.finalizeRun(run.id, workerId);
    }
  }

  private async applyCachedParses(
    runId: string,
    repositoryId: string,
    workerId: string,
  ): Promise<void> {
    let cursor: string | undefined;
    while (true) {
      if (!(await this.persistence.heartbeat(runId, workerId))) {
        throw new GitHubIntegrationError('code_analysis_conflict');
      }
      const pending = await this.persistence.pendingFilesPage(runId, cursor, CACHE_PAGE_SIZE);
      if (pending.length === 0) break;
      cursor = pending[pending.length - 1]?.path;

      const candidates = pending.filter(
        (file): file is typeof file & { blobSha: string; parserVersion: string; extractorVersion: string } =>
          Boolean(file.blobSha && file.parserVersion && file.extractorVersion),
      );
      const cachedMap = await this.persistence.findCachedParsedFiles(
        repositoryId,
        candidates.map((file) => ({
          blobSha: file.blobSha,
          parserVersion: file.parserVersion,
          extractorVersion: file.extractorVersion,
        })),
      );

      for (const file of candidates) {
        const key = `${file.blobSha}\0${file.parserVersion}\0${file.extractorVersion}`;
        const cached = cachedMap.get(key);
        if (!cached) continue;
        const reboundFacts: FileParseFacts = cached.parseFacts.path === file.path
          ? cached.parseFacts
          : { ...cached.parseFacts, path: file.path };
        if (reboundFacts.path !== cached.parseFacts.path) continue;
        await this.persistence.markFileResult(runId, workerId, file.id, {
          parserStatus: 'PARSED',
          cacheSourceFileId: cached.id,
          parseFacts: serializeFileParseFacts(reboundFacts),
          diagnostics: cached.diagnostics,
          symbolCount: 1 + reboundFacts.entities.length,
          relationshipCount: reboundFacts.relationships.length,
          diagnosticCount: cached.diagnostics.length,
        });
      }
      if (pending.length < CACHE_PAGE_SIZE) break;
    }
  }

  private async parseTypeScriptFiles(
    runId: string,
    ingestionJobId: string,
    workerId: string,
  ): Promise<boolean> {
    const summary = await this.persistence.typeScriptFilesSummary(runId);
    const pending = summary.files.filter((file) => file.parserStatus === 'PENDING');
    if (pending.length === 0) return false;

    const withinProgramLimits =
      summary.files.length <= MAX_TS_PROGRAM_FILES &&
      summary.totalBytes <= MAX_TS_PROGRAM_BYTES;

    if (withinProgramLimits) {
      const sourceFiles = await this.readSnapshotConfigFiles(runId, ingestionJobId);
      const skippedPendingIds = new Set<string>();
      for (const file of summary.files) {
        if (!file.blobSha) continue;
        if (!(await this.persistence.heartbeat(runId, workerId))) {
          sourceFiles.clear();
          throw new GitHubIntegrationError('code_analysis_conflict');
        }
        try {
          const decrypted = await this.ingestionService.readIngestedFileForAnalysis(
            ingestionJobId,
            file.path,
            file.blobSha,
          );
          if (!decrypted) {
            if (file.parserStatus === 'PENDING') {
              skippedPendingIds.add(file.id);
              await this.persistence.markFileResult(runId, workerId, file.id, {
                parserStatus: 'SKIPPED',
                skipReason: 'secret_detected',
              });
            }
            continue;
          }
          sourceFiles.set(file.path, decrypted.content);
        } catch (error) {
          if (isFatalRunError(error)) {
            sourceFiles.clear();
            throw error;
          }
          if (file.parserStatus === 'PENDING') {
            skippedPendingIds.add(file.id);
            await this.persistence.markFileResult(runId, workerId, file.id, {
              parserStatus: 'FAILED',
              diagnostics: [{ category: 'syntax_error' }],
              diagnosticCount: 1,
            });
          }
        }
      }

      const analysis = this.parserRegistry.parseTypeScriptProjectWithCoverage(sourceFiles);
      sourceFiles.clear();

      for (const [index, file] of pending.entries()) {
        if (skippedPendingIds.has(file.id)) continue;
        if (index % PARSE_BATCH_SIZE === 0 && !(await this.persistence.heartbeat(runId, workerId))) {
          throw new GitHubIntegrationError('code_analysis_conflict');
        }
        const facts = analysis.factsByPath.get(file.path);
        if (!facts) {
          await this.persistence.markFileResult(runId, workerId, file.id, {
            parserStatus: 'FAILED',
            diagnostics: [{ category: 'syntax_error' }],
            diagnosticCount: 1,
          });
          continue;
        }
        await this.persistence.markFileResult(runId, workerId, file.id, {
          parserStatus: 'PARSED',
          parseFacts: serializeFileParseFacts(facts),
          diagnostics: facts.diagnostics,
          symbolCount: 1 + facts.entities.length,
          relationshipCount: facts.relationships.length,
          diagnosticCount: facts.diagnostics.length,
        });
      }
      return analysis.reducedSemanticCoverage;
    }

    for (let index = 0; index < pending.length; index += PARSE_BATCH_SIZE) {
      if (!(await this.persistence.heartbeat(runId, workerId))) {
        throw new GitHubIntegrationError('code_analysis_conflict');
      }
      const batch = pending.slice(index, index + PARSE_BATCH_SIZE);
      await runBoundedConcurrency(batch, PARSE_CONCURRENCY, async (file) => {
        if (!file.blobSha) {
          await this.persistence.markFileResult(runId, workerId, file.id, {
            parserStatus: 'SKIPPED',
            skipReason: 'not_ingested',
          });
          return;
        }
        try {
          const decrypted = await this.ingestionService.readIngestedFileForAnalysis(
            ingestionJobId,
            file.path,
            file.blobSha,
          );
          if (!decrypted) {
            await this.persistence.markFileResult(runId, workerId, file.id, {
              parserStatus: 'SKIPPED',
              skipReason: 'secret_detected',
            });
            return;
          }
          const facts = this.parserRegistry.parseTypeScriptSyntactic(file.path, decrypted.content, true);
          await this.persistence.markFileResult(runId, workerId, file.id, {
            parserStatus: 'PARSED',
            parseFacts: serializeFileParseFacts(facts),
            diagnostics: facts.diagnostics,
            symbolCount: 1 + facts.entities.length,
            relationshipCount: facts.relationships.length,
            diagnosticCount: facts.diagnostics.length,
          });
        } catch (error) {
          if (isFatalRunError(error)) throw error;
          await this.persistence.markFileResult(runId, workerId, file.id, {
            parserStatus: 'FAILED',
            diagnostics: [{ category: 'syntax_error' }],
            diagnosticCount: 1,
          });
        }
      });
    }
    return true;
  }

  private async parseRemainingFiles(
    runId: string,
    ingestionJobId: string,
    workerId: string,
  ): Promise<void> {
    while (true) {
      if (!(await this.persistence.heartbeat(runId, workerId))) {
        throw new GitHubIntegrationError('code_analysis_conflict');
      }
      const batch = await this.persistence.pendingFiles(runId, PARSE_BATCH_SIZE);
      if (batch.length === 0) break;

      await runBoundedConcurrency(batch, PARSE_CONCURRENCY, async (file) => {
        const language = toCodeLanguage(file.language);
        if (!file.blobSha || !language) {
          await this.persistence.markFileResult(runId, workerId, file.id, {
            parserStatus: 'UNSUPPORTED',
            skipReason: 'unsupported_language',
          });
          return;
        }
        try {
          const decrypted = await this.ingestionService.readIngestedFileForAnalysis(
            ingestionJobId,
            file.path,
            file.blobSha,
          );
          if (!decrypted) {
            await this.persistence.markFileResult(runId, workerId, file.id, {
              parserStatus: 'SKIPPED',
              skipReason: 'secret_detected',
            });
            return;
          }
          const facts = await this.parserRegistry.parse({
            path: file.path,
            content: decrypted.content,
            language,
          });
          if (!facts) {
            await this.persistence.markFileResult(runId, workerId, file.id, {
              parserStatus: 'UNSUPPORTED',
              skipReason: 'unsupported_format',
            });
            return;
          }
          await this.persistence.markFileResult(runId, workerId, file.id, {
            parserStatus: 'PARSED',
            parseFacts: serializeFileParseFacts(facts),
            diagnostics: facts.diagnostics,
            symbolCount: 1 + facts.entities.length,
            relationshipCount: facts.relationships.length,
            diagnosticCount: facts.diagnostics.length,
          });
        } catch (error) {
          if (isFatalRunError(error)) throw error;
          await this.persistence.markFileResult(runId, workerId, file.id, {
            parserStatus: 'FAILED',
            diagnostics: [{ category: 'syntax_error' }],
            diagnosticCount: 1,
          });
        }
      });
    }
  }

  private async readSnapshotConfigFiles(
    runId: string,
    ingestionJobId: string,
  ): Promise<Map<string, string>> {
    const configRefs = await this.persistence.snapshotConfigFiles(runId);
    const configFiles = new Map<string, string>();
    for (const ref of configRefs) {
      if (!ref.blobSha) continue;
      const base = ref.path.slice(ref.path.lastIndexOf('/') + 1).toLowerCase();
      if (base !== 'package.json' && base !== 'go.mod' && !/^tsconfig(?:\.[^/]+)?\.json$/.test(base)) {
        continue;
      }
      try {
        const decrypted = await this.ingestionService.readIngestedFileForAnalysis(
          ingestionJobId,
          ref.path,
          ref.blobSha,
        );
        if (decrypted) configFiles.set(ref.path, decrypted.content);
      } catch {
        continue;
      }
    }
    return configFiles;
  }

  async retryOrFail(runId: string, workerId: string, error: unknown): Promise<void> {
    const category = safeErrorCategory(error);
    if (!isFatalRunError(error) && isRetryableRunError(error)) {
      const run = await this.persistence.getRunForWorker(runId, workerId);
      const delay = Math.min(2_000 * 2 ** Math.max(run.attemptCount - 1, 0), MAX_RETRY_DELAY_MS);
      await this.persistence.retryRun(runId, workerId, new Date(Date.now() + delay), category);
      return;
    }
    await this.persistence.failRun(runId, workerId, category);
  }

  async getJob(jobId: string) {
    const run = await this.persistence.getRun(jobId);
    return {
      jobId: run.id,
      repositoryId: run.repository.externalId.toString(),
      ingestionJobId: run.ingestionJobId,
      commitSha: run.commitSha,
      baseCommitSha: run.baseCommitSha,
      pipelineVersion: run.pipelineVersion,
      status: run.status,
      currentPhase: run.currentPhase,
      totalFiles: run.totalFiles,
      processedFiles: run.processedFiles,
      parsedFiles: run.parsedFiles,
      skippedFiles: run.skippedFiles,
      unsupportedFiles: run.unsupportedFiles,
      failedFiles: run.failedFiles,
      entityCount: run.entityCount,
      relationshipCount: run.relationshipCount,
      resolvedCount: run.resolvedCount,
      unresolvedCount: run.unresolvedCount,
      attemptCount: run.attemptCount,
      retryAt: run.retryAt,
      failureCategory: run.failureCategory,
      diagnostics: run.diagnostics,
      parserVersions: run.parserVersions,
      promoted: run.promotion?.runId === run.id,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
    };
  }

  async getSummary(externalRepositoryId: bigint, commitSha?: string) {
    const result = await this.persistence.getSummary(externalRepositoryId, commitSha);
    return {
      repositoryId: result.snapshot.externalRepositoryId.toString(),
      fullName: result.snapshot.fullName,
      runId: result.snapshot.runId,
      ingestionJobId: result.snapshot.ingestionJobId,
      commitSha: result.snapshot.commitSha,
      baseCommitSha: result.snapshot.baseCommitSha,
      pipelineVersion: result.snapshot.pipelineVersion,
      status: result.snapshot.status,
      completedAt: result.snapshot.completedAt,
      parserVersions: result.snapshot.parserVersions,
      diagnostics: result.snapshot.diagnostics,
      counts: result.counts,
      languages: result.languages,
      entityTypes: result.entityTypes,
      relationshipTypes: result.relationshipTypes,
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
    const result = await this.persistence.listEntities(externalRepositoryId, query);
    return {
      repositoryId: result.snapshot.externalRepositoryId.toString(),
      runId: result.snapshot.runId,
      commitSha: result.snapshot.commitSha,
      entities: result.entities,
      nextCursor: result.nextCursor,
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
    const result = await this.persistence.listRelationships(externalRepositoryId, query);
    return {
      repositoryId: result.snapshot.externalRepositoryId.toString(),
      runId: result.snapshot.runId,
      commitSha: result.snapshot.commitSha,
      relationships: result.relationships,
      nextCursor: result.nextCursor,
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
    const result = await this.persistence.getGraph(externalRepositoryId, query);
    return {
      repositoryId: result.snapshot.externalRepositoryId.toString(),
      runId: result.snapshot.runId,
      commitSha: result.snapshot.commitSha,
      truncated: result.truncated,
      nodes: result.nodes,
      edges: result.edges,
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
    const result = await this.persistence.listEndpoints(externalRepositoryId, query);
    return {
      repositoryId: result.snapshot.externalRepositoryId.toString(),
      runId: result.snapshot.runId,
      commitSha: result.snapshot.commitSha,
      endpoints: result.endpoints,
      nextCursor: result.nextCursor,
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
    const result = await this.persistence.listModels(externalRepositoryId, query);
    return {
      repositoryId: result.snapshot.externalRepositoryId.toString(),
      runId: result.snapshot.runId,
      commitSha: result.snapshot.commitSha,
      models: result.models,
      nextCursor: result.nextCursor,
    };
  }
}
