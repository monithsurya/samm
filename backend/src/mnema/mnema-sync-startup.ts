import type { OnApplicationBootstrap } from '@nestjs/common';
import type { MnemaSyncService } from './mnema-sync.service.js';

export class MnemaSyncStartup implements OnApplicationBootstrap {
  constructor(private readonly sync: MnemaSyncService) {}

  async onApplicationBootstrap(): Promise<void> {
    if (process.env['MNEMA_SYNC_ON_START'] !== 'true') return;
    const runKey = process.env['MNEMA_SYNC_RUN_ID']?.trim();
    if (!runKey || runKey.length > 120) {
      console.log('Mnema sync skipped: invalid run identifier');
      return;
    }

    void this.sync.synchronizeOnce(runKey).then((result) => {
      if (result.status === 'already_run') {
        console.log('Mnema sync skipped: run identifier already recorded');
        return;
      }
      console.log(
        `Mnema sync ${result.status}: projects=${result.projects} folders=${result.folders} documents=${result.documents} versions=${result.versions} failures=${result.failures}`,
      );
    }).catch(() => {
      console.log('Mnema sync failed: unexpected_error');
    });
  }
}
