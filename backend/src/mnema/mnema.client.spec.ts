import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { MnemaApiError, MnemaHttpClient } from './mnema.client.ts';

const previousApiKey = process.env['MNEMA_API_KEY'];

afterEach(() => {
  if (previousApiKey === undefined) {
    delete process.env['MNEMA_API_KEY'];
  } else {
    process.env['MNEMA_API_KEY'] = previousApiKey;
  }
});

describe('MnemaHttpClient.getMe', () => {
  it('sends a fixed identity GET with a server-side bearer token and returns opaque JSON', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const opaquePayload = {};
    let requestUrl = '';
    let requestInit: RequestInit | undefined;

    const client = new MnemaHttpClient({
      fetchImpl: async (input, init) => {
        requestUrl = String(input);
        requestInit = init;
        return new Response(JSON.stringify(opaquePayload), { status: 200 });
      },
    });

    assert.deepEqual(await client.getMe(), opaquePayload);
    assert.equal(
      requestUrl,
      'https://api.theboringpeople.in/api/public/v1/me',
    );
    assert.equal(requestInit?.method, 'GET');
    assert.equal(
      new Headers(requestInit?.headers).get('authorization'),
      'Bearer test-only-key',
    );
    assert.equal(requestInit?.redirect, 'manual');
    assert.ok(requestInit?.signal instanceof AbortSignal);
  });

  it('fails safely when the server-side key is missing', async () => {
    delete process.env['MNEMA_API_KEY'];
    let requestCount = 0;
    const client = new MnemaHttpClient({
      fetchImpl: async () => {
        requestCount += 1;
        return new Response('{}');
      },
    });

    await assert.rejects(client.getMe(), (error: unknown) => {
      assert.ok(error instanceof MnemaApiError);
      assert.equal(error.kind, 'configuration');
      assert.equal(error.message.includes('test-only-key'), false);
      return true;
    });
    assert.equal(requestCount, 0);
  });

  it('distinguishes 401 and 403 without retrying', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';

    for (const [status, kind] of [
      [401, 'unauthorized'],
      [403, 'forbidden'],
    ] as const) {
      let requestCount = 0;
      const client = new MnemaHttpClient({
        fetchImpl: async () => {
          requestCount += 1;
          return new Response('sensitive upstream body', { status });
        },
      });

      await assert.rejects(client.getMe(), (error: unknown) => {
        assert.ok(error instanceof MnemaApiError);
        assert.equal(error.kind, kind);
        assert.equal(error.status, status);
        assert.equal(error.message.includes('sensitive upstream body'), false);
        return true;
      });
      assert.equal(requestCount, 1);
    }
  });

  it('honors Retry-After on 429 and retries within the configured bound', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    let requestCount = 0;
    const delays: number[] = [];
    const client = new MnemaHttpClient({
      fetchImpl: async () => {
        requestCount += 1;
        return requestCount === 1
          ? new Response(null, {
              status: 429,
              headers: { 'retry-after': '2' },
            })
          : new Response('{}', { status: 200 });
      },
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    assert.deepEqual(await client.getMe(), {});
    assert.equal(requestCount, 2);
    assert.deepEqual(delays, [2_000]);
  });

  it('stops retrying a 429 when Retry-After exceeds the retry window', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    let requestCount = 0;
    const client = new MnemaHttpClient({
      fetchImpl: async () => {
        requestCount += 1;
        return new Response(null, {
          status: 429,
          headers: { 'retry-after': '60' },
        });
      },
    });

    await assert.rejects(client.getMe(), (error: unknown) => {
      assert.ok(error instanceof MnemaApiError);
      assert.equal(error.kind, 'rate_limited');
      assert.equal(error.retryAfterMs, 60_000);
      return true;
    });
    assert.equal(requestCount, 1);
  });

  it('retries transient server failures a bounded number of times', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    let requestCount = 0;
    const delays: number[] = [];
    const client = new MnemaHttpClient({
      fetchImpl: async () => {
        requestCount += 1;
        return new Response(null, { status: 503 });
      },
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    await assert.rejects(client.getMe(), (error: unknown) => {
      assert.ok(error instanceof MnemaApiError);
      assert.equal(error.kind, 'server_error');
      assert.equal(error.status, 503);
      return true;
    });
    assert.equal(requestCount, 3);
    assert.deepEqual(delays, [250, 500]);
  });

  it('makes exactly one HTTP attempt when maxAttempts is one', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    let requestCount = 0;
    const client = new MnemaHttpClient({
      fetchImpl: async () => {
        requestCount += 1;
        return new Response(null, { status: 503 });
      },
    });

    await assert.rejects(client.getMe({ maxAttempts: 1 }), (error: unknown) => {
      assert.ok(error instanceof MnemaApiError);
      assert.equal(error.kind, 'server_error');
      return true;
    });
    assert.equal(requestCount, 1);
  });

  it('reports timeouts distinctly and does not retry them', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    let requestCount = 0;
    const client = new MnemaHttpClient({
      fetchImpl: async () => {
        requestCount += 1;
        throw new DOMException('timeout details', 'TimeoutError');
      },
    });

    await assert.rejects(client.getMe(), (error: unknown) => {
      assert.ok(error instanceof MnemaApiError);
      assert.equal(error.kind, 'timeout');
      assert.equal(error.message.includes('timeout details'), false);
      return true;
    });
    assert.equal(requestCount, 1);
  });
});
