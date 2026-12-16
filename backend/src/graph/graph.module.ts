import { Module } from '@nestjs/common';
import { GitHubAdminGuard } from '../github/github.admin.guard.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GraphController } from './graph.controller.js';
import { GraphExceptionFilter } from './graph.exception-filter.js';
import { GitHubGraphAdapter } from './graph.github-adapter.js';
import { MnemaGraphAdapter } from './graph.mnema-adapter.js';
import { GraphQueryService } from './graph.query.service.js';
import { GraphSyncPersistence } from './graph.sync.persistence.js';
import { GraphSyncService } from './graph.sync.service.js';
import { GraphSyncWorker } from './graph.sync.worker.js';

@Module({
  imports: [PrismaModule],
  controllers: [GraphController],
  providers: [
    {
      provide: GitHubGraphAdapter,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new GitHubGraphAdapter(prisma),
    },
    {
      provide: MnemaGraphAdapter,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new MnemaGraphAdapter(prisma),
    },
    {
      provide: GraphSyncPersistence,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new GraphSyncPersistence(prisma),
    },
    {
      provide: GraphSyncService,
      inject: [GraphSyncPersistence, GitHubGraphAdapter, MnemaGraphAdapter],
      useFactory: (
        persistence: GraphSyncPersistence,
        githubAdapter: GitHubGraphAdapter,
        mnemaAdapter: MnemaGraphAdapter,
      ) => new GraphSyncService(persistence, githubAdapter, mnemaAdapter),
    },
    {
      provide: GraphSyncWorker,
      inject: [GraphSyncService, GraphSyncPersistence],
      useFactory: (service: GraphSyncService, persistence: GraphSyncPersistence) =>
        new GraphSyncWorker(service, persistence),
    },
    {
      provide: GraphQueryService,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new GraphQueryService(prisma),
    },
    GitHubAdminGuard,
    GraphExceptionFilter,
  ],
})
export class GraphModule {}
