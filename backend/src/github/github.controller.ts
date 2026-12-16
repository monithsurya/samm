import {
  Controller,
  Headers,
  Get,
  Param,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { GitHubAdminGuard } from './github.admin.guard.js';
import { GitHubConfiguration } from './github.config.js';
import { GitHubDiscoveryService } from './github.discovery.service.js';
import { GitHubIntegrationError } from './github.errors.js';
import { GitHubExceptionFilter } from './github.exception-filter.js';
import { GitHubIngestionService } from './github.ingestion.service.js';

function parseExternalId(raw: string, category: 'invalid_installation_id' | 'invalid_repository_id'): bigint {
  if (!/^\d{1,19}$/.test(raw)) throw new GitHubIntegrationError(category);
  const id = BigInt(raw);
  if (id < 1n || id > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new GitHubIntegrationError(category);
  }
  return id;
}

function parseJobId(raw: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new GitHubIntegrationError('invalid_ingestion_request');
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

@Controller('github')
@UseGuards(GitHubAdminGuard)
@UseFilters(GitHubExceptionFilter)
export class GitHubController {
  constructor(
    private readonly configuration: GitHubConfiguration,
    private readonly discovery: GitHubDiscoveryService,
    private readonly ingestion: GitHubIngestionService,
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
}
