import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { MnemaMcpClient } from './mnema.mcp-client.js';
import { MnemaSyncService } from './mnema-sync.service.js';
import { MnemaSyncStartup } from './mnema-sync-startup.js';

@Module({
  imports: [PrismaModule],
  providers: [
    MnemaMcpClient,
    MnemaSyncService,
    {
      provide: MnemaSyncStartup,
      inject: [MnemaSyncService],
      useFactory: (sync: MnemaSyncService) => new MnemaSyncStartup(sync),
    },
  ],
  exports: [MnemaSyncService],
})
export class MnemaSyncModule {}
