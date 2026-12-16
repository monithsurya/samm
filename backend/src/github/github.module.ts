import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GitHubAdminGuard } from './github.admin.guard.js';
import { GitHubApiClient } from './github.api-client.js';
import { GitHubAppAuthService } from './github.auth.service.js';
import { CodeParserRegistry } from './github.code-analysis.parsers.js';
import { CodeAnalysisPersistence } from './github.code-analysis.persistence.js';
import { GitHubCodeAnalysisService } from './github.code-analysis.service.js';
import { GitHubCodeAnalysisWorker } from './github.code-analysis.worker.js';
import { GitHubConfiguration } from './github.config.js';
import { GitHubController } from './github.controller.js';
import { GitHubDiscoveryService } from './github.discovery.service.js';
import { GitHubExceptionFilter } from './github.exception-filter.js';
import { GitHubIngestionPersistence } from './github.ingestion.persistence.js';
import { GitHubIngestionService } from './github.ingestion.service.js';
import { GitHubIngestionWorker } from './github.ingestion.worker.js';
import { GitHubPersistence } from './github.persistence.js';

@Module({
  imports: [PrismaModule],
  controllers: [GitHubController],
  providers: [
    GitHubConfiguration,
    {
      provide: GitHubAppAuthService,
      inject: [GitHubConfiguration],
      useFactory: (configuration: GitHubConfiguration) =>
        new GitHubAppAuthService(configuration),
    },
    {
      provide: GitHubApiClient,
      inject: [GitHubAppAuthService],
      useFactory: (auth: GitHubAppAuthService) => new GitHubApiClient(auth),
    },
    {
      provide: GitHubPersistence,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new GitHubPersistence(prisma),
    },
    {
      provide: GitHubDiscoveryService,
      inject: [GitHubApiClient, GitHubPersistence],
      useFactory: (client: GitHubApiClient, persistence: GitHubPersistence) =>
        new GitHubDiscoveryService(client, persistence),
    },
    {
      provide: GitHubIngestionPersistence,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new GitHubIngestionPersistence(prisma),
    },
    {
      provide: GitHubIngestionService,
      inject: [GitHubApiClient, GitHubIngestionPersistence],
      useFactory: (client: GitHubApiClient, persistence: GitHubIngestionPersistence) =>
        new GitHubIngestionService(client, persistence),
    },
    {
      provide: GitHubIngestionWorker,
      inject: [GitHubIngestionService, GitHubIngestionPersistence],
      useFactory: (service: GitHubIngestionService, persistence: GitHubIngestionPersistence) =>
        new GitHubIngestionWorker(service, persistence),
    },
    {
      provide: CodeParserRegistry,
      useFactory: () => new CodeParserRegistry(),
    },
    {
      provide: CodeAnalysisPersistence,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new CodeAnalysisPersistence(prisma),
    },
    {
      provide: GitHubCodeAnalysisService,
      inject: [
        GitHubIngestionPersistence,
        GitHubIngestionService,
        CodeAnalysisPersistence,
        CodeParserRegistry,
      ],
      useFactory: (
        ingestionPersistence: GitHubIngestionPersistence,
        ingestionService: GitHubIngestionService,
        persistence: CodeAnalysisPersistence,
        parserRegistry: CodeParserRegistry,
      ) => new GitHubCodeAnalysisService(
        ingestionPersistence,
        ingestionService,
        persistence,
        parserRegistry,
      ),
    },
    {
      provide: GitHubCodeAnalysisWorker,
      inject: [GitHubCodeAnalysisService, CodeAnalysisPersistence],
      useFactory: (service: GitHubCodeAnalysisService, persistence: CodeAnalysisPersistence) =>
        new GitHubCodeAnalysisWorker(service, persistence),
    },
    GitHubAdminGuard,
    GitHubExceptionFilter,
  ],
})
export class GitHubModule {}
