import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { MnemaApiError } from './mnema.client.ts';
import type { MnemaService } from './mnema.service.ts';
import { MnemaStartupVerification } from './mnema.startup-verification.ts';

const previousVerifyFlag = process.env['MNEMA_VERIFY_ON_START'];
const originalConsoleLog = console.log;

afterEach(() => {
  if (previousVerifyFlag === undefined) {
    delete process.env['MNEMA_VERIFY_ON_START'];
  } else {
    process.env['MNEMA_VERIFY_ON_START'] = previousVerifyFlag;
  }
  console.log = originalConsoleLog;
});

function captureLogs(): string[] {
  const messages: string[] = [];
  console.log = (...args: unknown[]) => {
    messages.push(args.map(String).join(' '));
  };
  return messages;
}

function verifier(getMe: (options?: { maxAttempts?: number }) => Promise<unknown>) {
  const service = { getMe } as unknown as MnemaService;
  return new MnemaStartupVerification(service);
}

describe('MnemaStartupVerification', () => {
  it('does nothing unless the flag is exactly true', async () => {
    const originalValues = [
      undefined,
      'false',
      'TRUE',
      '1',
      '',
    ];

    for (const value of originalValues) {
      if (value === undefined) delete process.env['MNEMA_VERIFY_ON_START'];
      else process.env['MNEMA_VERIFY_ON_START'] = value;

      let calls = 0;
      const messages = captureLogs();
      await verifier(async () => {
        calls += 1;
      }).onApplicationBootstrap();

      assert.equal(calls, 0);
      assert.deepEqual(messages, []);
    }
  });

  it('calls getMe once with one attempt and logs only success', async () => {
    process.env['MNEMA_VERIFY_ON_START'] = 'true';
    const messages = captureLogs();
    let calls = 0;
    let attempts: number | undefined;

    await verifier(async (options) => {
      calls += 1;
      attempts = options?.maxAttempts;
      return { privateIdentityData: 'must not be logged' };
    }).onApplicationBootstrap();

    assert.equal(calls, 1);
    assert.equal(attempts, 1);
    assert.deepEqual(messages, ['Mnema verification successful']);
  });

  it('catches failures and logs only a sanitized category', async () => {
    process.env['MNEMA_VERIFY_ON_START'] = 'true';
    const messages = captureLogs();
    let calls = 0;

    await verifier(async () => {
      calls += 1;
      throw new MnemaApiError(
        'unauthorized',
        'contains a secret and upstream response body',
      );
    }).onApplicationBootstrap();

    assert.equal(calls, 1);
    assert.deepEqual(messages, ['Mnema verification failed: unauthorized']);
  });

  it('uses a generic category for unknown errors and does not crash startup', async () => {
    process.env['MNEMA_VERIFY_ON_START'] = 'true';
    const messages = captureLogs();
    let calls = 0;

    await verifier(async () => {
      calls += 1;
      throw new Error('sensitive unexpected details');
    }).onApplicationBootstrap();

    assert.equal(calls, 1);
    assert.deepEqual(messages, [
      'Mnema verification failed: unexpected_error',
    ]);
  });
});
