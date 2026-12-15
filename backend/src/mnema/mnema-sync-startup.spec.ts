import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { MnemaSyncService, SyncResult } from './mnema-sync.service.ts';
import { MnemaSyncStartup } from './mnema-sync-startup.ts';

const previousEnabled = process.env['MNEMA_SYNC_ON_START'];
const previousRunId = process.env['MNEMA_SYNC_RUN_ID'];
const originalLog = console.log;

afterEach(() => {
  if (previousEnabled === undefined) delete process.env['MNEMA_SYNC_ON_START'];
  else process.env['MNEMA_SYNC_ON_START'] = previousEnabled;
  if (previousRunId === undefined) delete process.env['MNEMA_SYNC_RUN_ID'];
  else process.env['MNEMA_SYNC_RUN_ID'] = previousRunId;
  console.log = originalLog;
});

describe('MnemaSyncStartup', () => {
  it('does not run unless the flag is exactly true', async () => {
    for (const enabled of [undefined, 'false', 'TRUE', '1', '']) {
      if (enabled === undefined) delete process.env['MNEMA_SYNC_ON_START'];
      else process.env['MNEMA_SYNC_ON_START'] = enabled;
      process.env['MNEMA_SYNC_RUN_ID'] = 'initial-run';
      let calls = 0;
      const sync = { synchronizeOnce: async () => { calls += 1; return result(); } } as unknown as MnemaSyncService;
      await new MnemaSyncStartup(sync).onApplicationBootstrap();
      assert.equal(calls, 0);
    }
  });

  it('requires a bounded run identifier and delegates one-time protection to persistence', async () => {
    process.env['MNEMA_SYNC_ON_START'] = 'true';
    process.env['MNEMA_SYNC_RUN_ID'] = 'initial-run';
    const messages: string[] = [];
    console.log = (...args: unknown[]) => messages.push(args.map(String).join(' '));
    const keys: string[] = [];
    const sync = {
      synchronizeOnce: async (runKey: string) => {
        keys.push(runKey);
        return { ...result(), status: 'already_run' } as SyncResult;
      },
    } as unknown as MnemaSyncService;
    await new MnemaSyncStartup(sync).onApplicationBootstrap();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(keys, ['initial-run']);
    assert.deepEqual(messages, ['Mnema sync skipped: run identifier already recorded']);
  });

  it('logs only aggregate counts after a completed sync', async () => {
    process.env['MNEMA_SYNC_ON_START'] = 'true';
    process.env['MNEMA_SYNC_RUN_ID'] = 'initial-run';
    const messages: string[] = [];
    console.log = (...args: unknown[]) => messages.push(args.map(String).join(' '));
    const sync = { synchronizeOnce: async () => result() } as unknown as MnemaSyncService;
    await new MnemaSyncStartup(sync).onApplicationBootstrap();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(messages, [
      'Mnema sync complete: projects=1 folders=2 documents=3 versions=4 failures=0',
    ]);
  });
});

function result(): SyncResult {
  return { status: 'complete', projects: 1, folders: 2, documents: 3, versions: 4, failures: 0 };
}
