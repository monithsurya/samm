import { Module } from '@nestjs/common';
import { MnemaHttpClient } from './mnema.client.js';
import { MnemaService } from './mnema.service.js';

@Module({
  providers: [
    {
      provide: MnemaHttpClient,
      useFactory: () => new MnemaHttpClient(),
    },
    MnemaService,
  ],
  exports: [MnemaService],
})
export class MnemaModule {}
