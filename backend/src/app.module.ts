import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module.js';
import { HealthModule } from './health/health.module.js';
import { MnemaModule } from './mnema/mnema.module.js';
import { MnemaSyncModule } from './mnema/mnema-sync.module.js';
import { GitHubModule } from './github/github.module.js';
import { GraphModule } from './graph/graph.module.js';
import { ImpactModule } from './impact/impact.module.js';
import { ScenariosModule } from './scenarios/scenarios.module.js';

@Module({
  imports: [
    AuthModule,
    HealthModule,
    MnemaModule,
    MnemaSyncModule,
    GitHubModule,
    GraphModule,
    ImpactModule,
    ScenariosModule,
  ],
})
export class AppModule {}
