import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GitHubDiscoveryService } from './github.discovery.service.ts';
import { GitHubIntegrationError } from './github.errors.ts';
import type { GitHubApiClient } from './github.api-client.ts';
import type { GitHubPersistence } from './github.persistence.ts';
import type { GitHubInstallationInput } from './github.types.ts';

const installation: GitHubInstallationInput = {
  externalId: 12n,
  account: { externalId: 34n, login: 'acme', accountType: 'Organization', htmlUrl: null },
  repositorySelection: 'selected',
  permissions: { metadata: 'read' },
  suspendedAt: null,
  remoteCreatedAt: null,
  remoteUpdatedAt: null,
};

describe('GitHub discovery workflow', () => {
  it('records an empty successful repository response as a complete sync', async () => {
    const calls: string[] = [];
    const client = {
      getInstallation: async (id: number) => {
        calls.push(`get:${id}`);
        return installation;
      },
      listAccessibleRepositories: async (id: number) => {
        calls.push(`repositories:${id}`);
        return [];
      },
    } as unknown as GitHubApiClient;
    const persistence = {
      saveRepositorySnapshot: async (_installation: GitHubInstallationInput, repositories: unknown[]) => {
        calls.push(`persist:${repositories.length}`);
      },
      markRepositorySyncFailed: async () => { calls.push('failed'); },
    } as unknown as GitHubPersistence;

    const result = await new GitHubDiscoveryService(client, persistence).synchronizeRepositories(12);
    assert.deepEqual(calls, ['get:12', 'repositories:12', 'persist:0']);
    assert.deepEqual(result, {
      installationId: '12',
      repositories: 0,
      syncedAt: result.syncedAt,
      status: 'complete',
    });
    assert.doesNotThrow(() => new Date(result.syncedAt).toISOString());
  });

  it('records a sanitized API failure and never persists a partial repository list', async () => {
    const calls: string[] = [];
    const client = {
      getInstallation: async () => installation,
      listAccessibleRepositories: async () => {
        throw new GitHubIntegrationError('forbidden');
      },
    } as unknown as GitHubApiClient;
    const persistence = {
      saveRepositorySnapshot: async () => { calls.push('persist'); },
      markRepositorySyncFailed: async (id: bigint, category: string) => {
        calls.push(`failed:${id}:${category}`);
      },
    } as unknown as GitHubPersistence;

    await assert.rejects(
      new GitHubDiscoveryService(client, persistence).synchronizeRepositories(12),
      (error: unknown) => error instanceof GitHubIntegrationError && error.category === 'forbidden',
    );
    assert.deepEqual(calls, ['failed:12:forbidden']);
  });
});
