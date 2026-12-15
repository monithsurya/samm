import { Module } from '@nestjs/common';
import { MnemaHttpClient } from './mnema.client.js';
import { MnemaService } from './mnema.service.js';
import { MnemaStartupVerification } from './mnema.startup-verification.js';

@Module({
  providers: [
    {
      provide: MnemaHttpClient,
      useFactory: () => new MnemaHttpClient(),
    },
    MnemaService,
    {
      provide: MnemaStartupVerification,
      inject: [MnemaService],
      useFactory: (service: MnemaService) =>
        new MnemaStartupVerification(service),
    },
  ],
  exports: [MnemaService],
})
export class MnemaModule {}
