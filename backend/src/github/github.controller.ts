import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { GitHubAdminGuard } from './github.admin.guard.js';
import { isSafeRepositoryPath } from './github.code-analysis.identity.js';
import { GitHubCodeAnalysisService } from './github.code-analysis.service.js';
import type { ResolutionState } from './github.code-analysis.types.js';
import { GitHubConfiguration } from './github.config.js';
import { GitHubDiscoveryService } from './github.discovery.service.js';
import { GitHubIntegrationError } from './github.errors.js';
import { GitHubExceptionFilter } from './github.exception-filter.js';
import { GitHubIngestionService } from './github.ingestion.service.js';

const RESOLUTION_STATE_BY_NAME = new Map<string, ResolutionState>([
  ['RESOLVED', 'RESOLVED'],
  ['EXTERNAL', 'EXTERNAL'],
  ['UNRESOLVED', 'UNRESOLVED'],
  ['AMBIGUOUS', 'AMBIGUOUS'],
]);

const MODEL_KINDS = new Set(['database', 'enum', 'api_schema']);

function parseExternalId(raw: string, category: 'invalid_installation_id' | 'invalid_repository_id'): bigint {
  if (!/^\d{1,19}$/.test(raw)) throw new GitHubIntegrationError(category);
  const id = BigInt(raw);
  if (id < 1n || id > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new GitHubIntegrationError(category);
  }
  return id;
}

function parseJobId(
  raw: string,
  category: 'invalid_ingestion_request' | 'invalid_code_analysis_request' = 'invalid_ingestion_request',
): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new GitHubIntegrationError(category);
  }
  return raw;
}

function parseFileCursor(raw: string | string[] | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4_096 || raw.includes('\0')) {
    throw new GitHubIntegrationError('invalid_ingestion_request');
  }
  return raw;
}

function parseFileLimit(raw: string | string[] | undefined): number {
  if (raw === undefined) return 100;
  if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw)) {
    throw new GitHubIntegrationError('invalid_ingestion_request');
  }
  const value = Number(raw);
  if (value < 1 || value > 500) throw new GitHubIntegrationError('invalid_ingestion_request');
  return value;
}

function parseIncludeDeleted(raw: string | string[] | undefined): boolean {
  if (raw === undefined || raw === 'false') return false;
  if (raw === 'true') return true;
  throw new GitHubIntegrationError('invalid_ingestion_request');
}

function parseCommitSha(raw: string | string[] | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !/^[0-9a-f]{7,64}$/i.test(raw)) {
    throw new GitHubIntegrationError('invalid_code_analysis_request');
  }
  return raw;
}

function parseStartCommitSha(
  queryCommitSha: string | string[] | undefined,
  body: unknown,
): string | undefined {
  const fromQuery = parseCommitSha(queryCommitSha);
  let fromBody: string | undefined;
  if (body !== undefined) {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new GitHubIntegrationError('invalid_code_analysis_request');
    }
    if ('commitSha' in body && body.commitSha !== undefined) {
      if (typeof body.commitSha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(body.commitSha)) {
        throw new GitHubIntegrationError('invalid_code_analysis_request');
      }
      fromBody = body.commitSha;
    }
  }
  if (fromQuery && fromBody && fromQuery !== fromBody) {
    throw new GitHubIntegrationError('invalid_code_analysis_request');
  }
  return fromQuery ?? fromBody;
}

function parseAnalysisCursor(raw: string | string[] | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw new GitHubIntegrationError('invalid_code_analysis_request');
  }
  return raw;
}

function parseBoundedInt(
  raw: string | string[] | undefined,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (raw === undefined) return defaultValue;
  if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw)) {
    throw new GitHubIntegrationError('invalid_code_analysis_request');
  }
  const value = Number(raw);
  if (value < min || value > max) throw new GitHubIntegrationError('invalid_code_analysis_request');
  return value;
}

function parseOptionalFilterString(
  raw: string | string[] | undefined,
  maxLength = 64,
): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > maxLength || raw.includes('\0')) {
    throw new GitHubIntegrationError('invalid_code_analysis_request');
  }
  return raw;
}

function parseOptionalPath(raw: string | string[] | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !isSafeRepositoryPath(raw)) {
    throw new GitHubIntegrationError('invalid_code_analysis_request');
  }
  return raw;
}

function parseOptionalEntityId(raw: string | string[] | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new GitHubIntegrationError('invalid_code_analysis_request');
  }
  return raw;
}

function parseResolutionState(raw: string | string[] | undefined): ResolutionState | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') throw new GitHubIntegrationError('invalid_code_analysis_request');
  const resolved = RESOLUTION_STATE_BY_NAME.get(raw.toUpperCase());
  if (!resolved) throw new GitHubIntegrationError('invalid_code_analysis_request');
  return resolved;
}

@Controller('github')
@UseGuards(GitHubAdminGuard)
@UseFilters(GitHubExceptionFilter)
export class GitHubController {
  constructor(
    private readonly configuration: GitHubConfiguration,
    private readonly discovery: GitHubDiscoveryService,
    private readonly ingestion: GitHubIngestionService,
    private readonly codeAnalysis: GitHubCodeAnalysisService,
  ) {}

  @Get('config')
  getConfiguration(): { configured: boolean } {
    return { configured: this.configuration.isAppConfigured() };
  }

  @Get('installations')
  async listInstallations() {
    const installations = await this.discovery.listInstallations();
    return installations.map((installation) => ({
      installationId: installation.externalId.toString(),
      account: {
        accountId: installation.account.externalId.toString(),
        login: installation.account.login,
        type: installation.account.accountType,
      },
      repositorySelection: installation.repositorySelection,
      connected: installation.uninstalledAt === null,
      suspended: installation.suspendedAt !== null,
      discoveredAt: installation.discoveredAt,
      lastRepositorySyncAt: installation.lastRepositorySyncAt,
      repositorySyncStatus: installation.lastRepositorySyncStatus,
      repositorySyncErrorCategory: installation.lastRepositorySyncErrorCategory,
      availableRepositoryCount: installation._count.repositories,
    }));
  }

  @Post('installations/discover')
  discoverInstallations(): Promise<{ installations: number }> {
    return this.discovery.discoverInstallations();
  }

  @Post('installations/:installationId/repositories/sync')
  synchronizeRepositories(@Param('installationId') rawInstallationId: string) {
    const installationId = parseExternalId(rawInstallationId, 'invalid_installation_id');
    return this.discovery.synchronizeRepositories(Number(installationId));
  }

  @Get('installations/:installationId/repositories')
  async listRepositories(@Param('installationId') rawInstallationId: string) {
    const installationId = parseExternalId(rawInstallationId, 'invalid_installation_id');
    const records = await this.discovery.listRepositories(installationId);
    return records.map((record) => ({
      lastDiscoveredAt: record.lastDiscoveredAt,
      repository: {
        repositoryId: record.repository.externalId.toString(),
        name: record.repository.name,
        fullName: record.repository.fullName,
        description: record.repository.description,
        visibility: record.repository.visibility,
        private: record.repository.isPrivate,
        defaultBranch: record.repository.defaultBranch,
        primaryLanguage: record.repository.primaryLanguage,
        htmlUrl: record.repository.htmlUrl,
        archived: record.repository.archived,
        disabled: record.repository.disabled,
        remoteUpdatedAt: record.repository.remoteUpdatedAt,
        pushedAt: record.repository.pushedAt,
      },
    }));
  }

  @Get('repositories/:repositoryId/status')
  async getRepositoryStatus(@Param('repositoryId') rawRepositoryId: string) {
    const repositoryId = parseExternalId(rawRepositoryId, 'invalid_repository_id');
    const status = await this.discovery.repositoryStatus(repositoryId);
    return {
      repositoryId: status.externalId.toString(),
      fullName: status.fullName,
      discoveredAt: status.discoveredAt,
      remoteUpdatedAt: status.remoteUpdatedAt,
      installations: status.installations.map((link) => ({
        installationId: link.installation.externalId.toString(),
        account: {
          login: link.installation.account.login,
          type: link.installation.account.accountType,
        },
        connected: link.removedAt === null,
        lastDiscoveredAt: link.lastDiscoveredAt,
        repositorySyncAt: link.installation.lastRepositorySyncAt,
        repositorySyncStatus: link.installation.lastRepositorySyncStatus,
        repositorySyncErrorCategory: link.installation.lastRepositorySyncErrorCategory,
      })),
    };
  }

  @Post('repositories/:repositoryId/ingestions')
  startRepositoryIngestion(
    @Param('repositoryId') rawRepositoryId: string,
    @Headers('idempotency-key') idempotencyKey?: string | string[],
  ) {
    const repositoryId = parseExternalId(rawRepositoryId, 'invalid_repository_id');
    if (idempotencyKey !== undefined && typeof idempotencyKey !== 'string') {
      throw new GitHubIntegrationError('invalid_ingestion_request');
    }
    return this.ingestion.start(repositoryId, idempotencyKey ?? null);
  }

  @Get('ingestion-jobs/:jobId')
  getIngestionJob(@Param('jobId') rawJobId: string) {
    return this.ingestion.getJob(parseJobId(rawJobId));
  }

  @Get('repositories/:repositoryId/files')
  listRepositoryFiles(
    @Param('repositoryId') rawRepositoryId: string,
    @Query('cursor') rawCursor?: string | string[],
    @Query('limit') rawLimit?: string | string[],
    @Query('includeDeleted') rawIncludeDeleted?: string | string[],
  ) {
    const repositoryId = parseExternalId(rawRepositoryId, 'invalid_repository_id');
    return this.ingestion.listFiles(
      repositoryId,
      parseFileCursor(rawCursor),
      parseFileLimit(rawLimit),
      parseIncludeDeleted(rawIncludeDeleted),
    );
  }

  @Get('repositories/:repositoryId/file')
  getRepositoryFile(
    @Param('repositoryId') rawRepositoryId: string,
    @Query('path') path?: string | string[],
  ) {
    const repositoryId = parseExternalId(rawRepositoryId, 'invalid_repository_id');
    if (typeof path !== 'string') throw new GitHubIntegrationError('invalid_ingestion_request');
    return this.ingestion.getFile(repositoryId, path);
  }

  @Post('repositories/:repositoryId/code-analysis')
  startCodeAnalysis(
    @Param('repositoryId') rawRepositoryId: string,
    @Headers('idempotency-key') idempotencyKey?: string | string[],
    @Query('commitSha') queryCommitSha?: string | string[],
    @Body() body?: unknown,
  ) {
    const repositoryId = parseExternalId(rawRepositoryId, 'invalid_repository_id');
    if (idempotencyKey !== undefined && typeof idempotencyKey !== 'string') {
      throw new GitHubIntegrationError('invalid_code_analysis_request');
    }
    const commitSha = parseStartCommitSha(queryCommitSha, body);
    return this.codeAnalysis.start(repositoryId, idempotencyKey ?? null, commitSha);
  }

  @Get('code-analysis-jobs/:jobId')
  getCodeAnalysisJob(@Param('jobId') rawJobId: string) {
    return this.codeAnalysis.getJob(parseJobId(rawJobId, 'invalid_code_analysis_request'));
  }

  @Get('repositories/:repositoryId/code-analysis/summary')
  getCodeAnalysisSummary(
    @Param('repositoryId') rawRepositoryId: string,
    @Query('commitSha') rawCommitSha?: string | string[],
  ) {
    const repositoryId = parseExternalId(rawRepositoryId, 'invalid_repository_id');
    return this.codeAnalysis.getSummary(repositoryId, parseCommitSha(rawCommitSha));
  }

  @Get('repositories/:repositoryId/code-entities')
  listCodeEntities(
    @Param('repositoryId') rawRepositoryId: string,
    @Query('commitSha') rawCommitSha?: string | string[],
    @Query('entityType') rawEntityType?: string | string[],
    @Query('language') rawLanguage?: string | string[],
    @Query('path') rawPath?: string | string[],
    @Query('q') rawQuery?: string | string[],
    @Query('cursor') rawCursor?: string | string[],
    @Query('limit') rawLimit?: string | string[],
  ) {
    const repositoryId = parseExternalId(rawRepositoryId, 'invalid_repository_id');
    return this.codeAnalysis.listEntities(repositoryId, {
      commitSha: parseCommitSha(rawCommitSha),
      entityType: parseOptionalFilterString(rawEntityType, 64),
      language: parseOptionalFilterString(rawLanguage, 32),
      path: parseOptionalPath(rawPath),
      q: parseOptionalFilterString(rawQuery, 128),
      cursor: parseAnalysisCursor(rawCursor),
      limit: parseBoundedInt(rawLimit, 100, 1, 500),
    });
  }

  @Get('repositories/:repositoryId/code-relationships')
  listCodeRelationships(
    @Param('repositoryId') rawRepositoryId: string,
    @Query('commitSha') rawCommitSha?: string | string[],
    @Query('relationshipType') rawRelationshipType?: string | string[],
    @Query('resolutionState') rawResolutionState?: string | string[],
    @Query('sourceEntityId') rawSourceEntityId?: string | string[],
    @Query('targetEntityId') rawTargetEntityId?: string | string[],
    @Query('path') rawPath?: string | string[],
    @Query('cursor') rawCursor?: string | string[],
    @Query('limit') rawLimit?: string | string[],
  ) {
    const repositoryId = parseExternalId(rawRepositoryId, 'invalid_repository_id');
    return this.codeAnalysis.listRelationships(repositoryId, {
      commitSha: parseCommitSha(rawCommitSha),
      relationshipType: parseOptionalFilterString(rawRelationshipType, 64),
      resolutionState: parseResolutionState(rawResolutionState),
      sourceEntityId: parseOptionalEntityId(rawSourceEntityId),
      targetEntityId: parseOptionalEntityId(rawTargetEntityId),
      path: parseOptionalPath(rawPath),
      cursor: parseAnalysisCursor(rawCursor),
      limit: parseBoundedInt(rawLimit, 100, 1, 500),
    });
  }

  @Get('repositories/:repositoryId/code-graph')
  getCodeGraph(
    @Param('repositoryId') rawRepositoryId: string,
    @Query('commitSha') rawCommitSha?: string | string[],
    @Query('rootEntityId') rawRootEntityId?: string | string[],
    @Query('path') rawPath?: string | string[],
    @Query('depth') rawDepth?: string | string[],
    @Query('limit') rawLimit?: string | string[],
  ) {
    const repositoryId = parseExternalId(rawRepositoryId, 'invalid_repository_id');
    return this.codeAnalysis.getGraph(repositoryId, {
      commitSha: parseCommitSha(rawCommitSha),
      rootEntityId: parseOptionalEntityId(rawRootEntityId),
      path: parseOptionalPath(rawPath),
      depth: parseBoundedInt(rawDepth, 1, 1, 3),
      limit: parseBoundedInt(rawLimit, 200, 1, 500),
    });
  }

  @Get('repositories/:repositoryId/code-analysis/endpoints')
  listCodeAnalysisEndpoints(
    @Param('repositoryId') rawRepositoryId: string,
    @Query('commitSha') rawCommitSha?: string | string[],
    @Query('framework') rawFramework?: string | string[],
    @Query('method') rawMethod?: string | string[],
    @Query('cursor') rawCursor?: string | string[],
    @Query('limit') rawLimit?: string | string[],
  ) {
    const repositoryId = parseExternalId(rawRepositoryId, 'invalid_repository_id');
    const method = parseOptionalFilterString(rawMethod, 16);
    if (method && !/^[A-Za-z]+$/.test(method)) {
      throw new GitHubIntegrationError('invalid_code_analysis_request');
    }
    return this.codeAnalysis.listEndpoints(repositoryId, {
      commitSha: parseCommitSha(rawCommitSha),
      framework: parseOptionalFilterString(rawFramework, 32),
      method,
      cursor: parseAnalysisCursor(rawCursor),
      limit: parseBoundedInt(rawLimit, 100, 1, 500),
    });
  }

  @Get('repositories/:repositoryId/code-analysis/models')
  listCodeAnalysisModels(
    @Param('repositoryId') rawRepositoryId: string,
    @Query('commitSha') rawCommitSha?: string | string[],
    @Query('kind') rawKind?: string | string[],
    @Query('cursor') rawCursor?: string | string[],
    @Query('limit') rawLimit?: string | string[],
  ) {
    const repositoryId = parseExternalId(rawRepositoryId, 'invalid_repository_id');
    const kind = parseOptionalFilterString(rawKind, 32);
    if (kind && !MODEL_KINDS.has(kind)) {
      throw new GitHubIntegrationError('invalid_code_analysis_request');
    }
    return this.codeAnalysis.listModels(repositoryId, {
      commitSha: parseCommitSha(rawCommitSha),
      kind,
      cursor: parseAnalysisCursor(rawCursor),
      limit: parseBoundedInt(rawLimit, 100, 1, 500),
    });
  }
}
