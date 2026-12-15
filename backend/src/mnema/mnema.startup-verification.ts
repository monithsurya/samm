import type { OnApplicationBootstrap } from '@nestjs/common';
import type { MnemaService } from './mnema.service.js';

const SAFE_ERROR_CATEGORIES = new Set([
  'configuration',
  'unauthorized',
  'forbidden',
  'rate_limited',
  'server_error',
  'timeout',
  'network_error',
  'invalid_response',
  'upstream_error',
]);

function sanitizedCategory(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'kind' in error) {
    const kind = error.kind;
    if (typeof kind === 'string' && SAFE_ERROR_CATEGORIES.has(kind)) {
      return kind;
    }
  }
  return 'unexpected_error';
}

export class MnemaStartupVerification implements OnApplicationBootstrap {
  private readonly mnemaService: MnemaService;

  constructor(mnemaService: MnemaService) {
    this.mnemaService = mnemaService;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (process.env['MNEMA_VERIFY_ON_START'] !== 'true') return;

    try {
      await this.mnemaService.getMe({ maxAttempts: 1 });
      console.log('Mnema verification successful');
    } catch (error) {
      console.log(`Mnema verification failed: ${sanitizedCategory(error)}`);
    }
  }
}
