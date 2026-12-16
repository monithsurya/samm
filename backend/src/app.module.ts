import { Module } from '@nestjs/common';
import { HealthModule } from './health/health.module.js';
import { MnemaModule } from './mnema/mnema.module.js';
import { MnemaSyncModule } from './mnema/mnema-sync.module.js';
import { GitHubModule } from './github/github.module.js';
import { GraphModule } from './graph/graph.module.js';

@Module({
  imports: [HealthModule, MnemaModule, MnemaSyncModule, GitHubModule, GraphModule],
})
export class AppModule {}
