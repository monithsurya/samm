import { Injectable } from '@nestjs/common';
import { MnemaHttpClient } from './mnema.client.js';

@Injectable()
export class MnemaService {
  constructor(private readonly client: MnemaHttpClient) {}

  getMe(): Promise<unknown> {
    return this.client.getMe();
  }
}
