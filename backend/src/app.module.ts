import { Module } from '@nestjs/common';
import { HealthModule } from './health/health.module.js';
import { MnemaModule } from './mnema/mnema.module.js';
import { MnemaSyncModule } from './mnema/mnema-sync.module.js';

@Module({
  imports: [HealthModule, MnemaModule, MnemaSyncModule],
})
export class AppModule {}
