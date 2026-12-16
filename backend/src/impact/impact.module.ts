import { Module } from '@nestjs/common';
import { GitHubAdminGuard } from '../github/github.admin.guard.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ImpactController } from './impact.controller.js';
import { ImpactEngine } from './impact.engine.js';
import { ImpactExceptionFilter } from './impact.exception-filter.js';
import { ImpactPersistence } from './impact.persistence.js';
import { ImpactService } from './impact.service.js';
import { ExplanationModule } from './explanation/explanation.module.js';

@Module({
  imports: [PrismaModule, ExplanationModule],
  controllers: [ImpactController],
  providers: [
    {
      provide: ImpactPersistence,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new ImpactPersistence(prisma),
    },
    {
      provide: ImpactEngine,
      useFactory: () => new ImpactEngine(),
    },
    {
      provide: ImpactService,
      inject: [ImpactPersistence, ImpactEngine],
      useFactory: (persistence: ImpactPersistence, engine: ImpactEngine) =>
        new ImpactService(persistence, engine),
    },
    GitHubAdminGuard,
    ImpactExceptionFilter,
  ],
  exports: [ImpactPersistence, ImpactEngine, ImpactService],
})
export class ImpactModule {}
