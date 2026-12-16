import { Module } from '@nestjs/common';
import { GitHubAdminGuard } from '../github/github.admin.guard.js';
import { ImpactModule } from '../impact/impact.module.js';
import { ImpactPersistence } from '../impact/impact.persistence.js';
import { ImpactService } from '../impact/impact.service.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ScenariosComparisonService } from './scenarios.comparison.service.js';
import { ScenariosController } from './scenarios.controller.js';
import { ScenariosEngine } from './scenarios.engine.js';
import { ScenarioExceptionFilter } from './scenarios.exception-filter.js';
import { ScenariosPersistence } from './scenarios.persistence.js';
import { ScenariosService } from './scenarios.service.js';

@Module({
  imports: [PrismaModule, ImpactModule],
  controllers: [ScenariosController],
  providers: [
    {
      provide: ScenariosPersistence,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new ScenariosPersistence(prisma),
    },
    {
      provide: ScenariosEngine,
      useFactory: () => new ScenariosEngine(),
    },
    {
      provide: ScenariosService,
      inject: [ScenariosPersistence, ScenariosEngine, ImpactService, ImpactPersistence],
      useFactory: (
        persistence: ScenariosPersistence,
        engine: ScenariosEngine,
        impactService: ImpactService,
        impactPersistence: ImpactPersistence,
      ) => new ScenariosService(persistence, engine, impactService, impactPersistence),
    },
    {
      provide: ScenariosComparisonService,
      inject: [ScenariosPersistence],
      useFactory: (persistence: ScenariosPersistence) =>
        new ScenariosComparisonService(persistence),
    },
    GitHubAdminGuard,
    ScenarioExceptionFilter,
  ],
  exports: [ScenariosService, ScenariosComparisonService],
})
export class ScenariosModule {}
