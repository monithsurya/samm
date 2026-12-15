import { Module } from '@nestjs/common';
import { HealthModule } from './health/health.module.js';
import { MnemaModule } from './mnema/mnema.module.js';

@Module({
  imports: [HealthModule, MnemaModule],
})
export class AppModule {}
