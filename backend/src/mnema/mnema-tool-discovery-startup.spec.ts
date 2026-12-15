import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { MnemaMcpClient, MnemaToolSchemaInspection } from './mnema.mcp-client.ts';
import { MnemaToolDiscoveryStartup } from './mnema-tool-discovery-startup.ts';

const previousFlag = process.env['MNEMA_DISCOVER_TOOLS_ON_START'];
const originalLog = console.log;

afterEach(() => {
  if (previousFlag === undefined) delete process.env['MNEMA_DISCOVER_TOOLS_ON_START'];
  else process.env['MNEMA_DISCOVER_TOOLS_ON_START'] = previousFlag;
  console.log = originalLog;
});

function createStartup(inspect: () => Promise<MnemaToolSchemaInspection>) {
  const client = { inspectProjectToolSchemasOnce: inspect } as unknown as MnemaMcpClient;
  return new MnemaToolDiscoveryStartup(client);
}

describe('MnemaToolDiscoveryStartup', () => {
  it('does nothing unless the discovery flag is exactly true', async () => {
    for (const value of [undefined, 'false', 'TRUE', '1', '']) {
      if (value === undefined) delete process.env['MNEMA_DISCOVER_TOOLS_ON_START'];
      else process.env['MNEMA_DISCOVER_TOOLS_ON_START'] = value;
      let calls = 0;
      await createStartup(async () => {
        calls += 1;
        return { tools: [], nextCursorExists: false };
      }).onApplicationBootstrap();
      assert.equal(calls, 0);
    }
  });

  it('logs complete selected schemas and cursor presence once, while redacting secret-like values', async () => {
    process.env['MNEMA_DISCOVER_TOOLS_ON_START'] = 'true';
    const logs: string[] = [];
    console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));
    let calls = 0;
    const startup = createStartup(async () => {
      calls += 1;
      return {
        tools: [
          {
            name: 'list_projects',
            inputSchema: { type: 'object', properties: { limit: { type: 'integer' } } },
            outputSchema: { type: 'object', properties: { projects: { type: 'array', items: { type: 'object' } } } },
          },
          {
            name: 'get_project',
            inputSchema: {
              type: 'object',
              properties: { api_key: { type: 'string', default: 'must-not-log' } },
            },
          },
        ],
        nextCursorExists: true,
      };
    });

    await startup.onApplicationBootstrap();
    await startup.onApplicationBootstrap();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(calls, 1);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /"nextCursorExists":true/);
    assert.match(logs[0], /"projects"/);
    assert.match(logs[0], /"api_key"/);
    assert.match(logs[0], /"default":"\[REDACTED\]"/);
    assert.equal(logs[0].includes('must-not-log'), false);
  });

  it('sanitizes failures and does not throw from the startup hook', async () => {
    process.env['MNEMA_DISCOVER_TOOLS_ON_START'] = 'true';
    const logs: string[] = [];
    console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));
    await createStartup(async () => {
      throw Object.assign(new Error('sensitive upstream response'), { category: 'network_error' });
    }).onApplicationBootstrap();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(logs, ['Mnema tool discovery failed: network_error']);
  });
});
