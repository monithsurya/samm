import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GitHubPersistence } from './github.persistence.ts';
import type { GitHubInstallationInput, GitHubRepositoryInput } from './github.types.ts';

const account = {
  externalId: 34n,
  login: 'acme',
  accountType: 'Organization',
  htmlUrl: 'https://github.com/acme',
};

const installation: GitHubInstallationInput = {
  externalId: 12n,
  account,
  repositorySelection: 'selected',
  permissions: { metadata: 'read' },
  suspendedAt: null,
  remoteCreatedAt: new Date('2026-01-01T00:00:00Z'),
  remoteUpdatedAt: new Date('2026-12-15T00:00:00Z'),
};

const repository: GitHubRepositoryInput = {
  externalId: 56n,
  owner: account,
  name: 'api',
  fullName: 'acme/api',
  description: null,
  visibility: 'private',
  isPrivate: true,
  defaultBranch: 'main',
  primaryLanguage: 'TypeScript',
  htmlUrl: 'https://github.com/acme/api',
  archived: false,
  disabled: false,
  remoteCreatedAt: null,
  remoteUpdatedAt: null,
  pushedAt: null,
};

function persistenceFor(calls: Record<string, unknown[]>) {
  const tx = {
    gitHubAccount: {
      upsert: async (input: unknown) => {
        calls['accounts'].push(input);
        return { id: 'account-db-id' };
      },
    },
    gitHubInstallation: {
      upsert: async (input: unknown) => {
        calls['installations'].push(input);
        return { id: 'installation-db-id' };
      },
      findMany: async () => [{ id: 'previous-installation', externalId: 99n }],
      update: async (input: unknown) => {
        calls['installationUpdates'].push(input);
        return {};
      },
      updateMany: async (input: unknown) => {
        calls['disconnectedInstallations'].push(input);
        return { count: 1 };
      },
    },
    gitHubRepository: {
      upsert: async (input: unknown) => {
        calls['repositories'].push(input);
        return { id: 'repository-db-id' };
      },
    },
    gitHubInstallationRepository: {
      upsert: async (input: unknown) => {
        calls['links'].push(input);
        return {};
      },
      updateMany: async (input: unknown) => {
        calls['removedLinks'].push(input);
        return { count: 0 };
      },
    },
  };
  const prisma = {
    $transaction: async (operation: (value: unknown) => Promise<unknown>) => operation(tx),
  };
  return new GitHubPersistence(prisma as never);
}

describe('GitHub repository persistence', () => {
  it('upserts external IDs and installation relationships in one transaction', async () => {
    const calls: Record<string, unknown[]> = {
      accounts: [], installations: [], repositories: [], links: [], removedLinks: [], installationUpdates: [],
    };
    await persistenceFor(calls).saveRepositorySnapshot(installation, [repository]);
    assert.equal(calls['installations'].length, 1);
    assert.equal(calls['repositories'].length, 1);
    assert.equal(calls['links'].length, 1);
    const link = calls['links'][0] as { where: { installationId_repositoryId: { installationId: string; repositoryId: string } } };
    assert.deepEqual(link.where.installationId_repositoryId, {
      installationId: 'installation-db-id',
      repositoryId: 'repository-db-id',
    });
    assert.equal(calls['installationUpdates'].length, 1);
  });

  it('treats an empty successful API result as a complete snapshot and marks prior links removed', async () => {
    const calls: Record<string, unknown[]> = {
      accounts: [], installations: [], repositories: [], links: [], removedLinks: [], installationUpdates: [],
    };
    await persistenceFor(calls).saveRepositorySnapshot(installation, []);
    assert.equal(calls['repositories'].length, 0);
    assert.equal(calls['links'].length, 0);
    const removal = calls['removedLinks'][0] as { where: Record<string, unknown> };
    assert.deepEqual(removal.where, {
      installationId: 'installation-db-id',
      removedAt: null,
    });
  });

  it('marks installations absent from a successful app listing as disconnected', async () => {
    const calls: Record<string, unknown[]> = {
      accounts: [], installations: [], repositories: [], links: [], removedLinks: [],
      installationUpdates: [], disconnectedInstallations: [],
    };
    await persistenceFor(calls).saveInstallations([installation]);
    const disconnected = calls['disconnectedInstallations'][0] as {
      where: { id: { in: string[] } };
      data: { uninstalledAt: Date };
    };
    assert.deepEqual(disconnected.where.id.in, ['previous-installation']);
    assert.ok(disconnected.data.uninstalledAt instanceof Date);
    assert.equal(calls['removedLinks'].length, 1);
  });
});
