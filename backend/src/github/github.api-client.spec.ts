import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GitHubApiClient, type GitHubApiClientOptions } from './github.api-client.ts';
import { GitHubIntegrationError } from './github.errors.ts';
import type { GitHubAppAuthService } from './github.auth.service.ts';

const installation = {
  id: 12,
  account: { id: 34, login: 'acme', type: 'Organization', html_url: 'https://github.com/acme' },
  repository_selection: 'selected',
  permissions: { metadata: 'read' },
  suspended_at: null,
  created_at: '2026-12-15T00:00:00Z',
  updated_at: '2026-12-15T00:00:00Z',
};

const repository = {
  id: 56,
  owner: { id: 34, login: 'acme', type: 'Organization', html_url: 'https://github.com/acme' },
  name: 'api',
  full_name: 'acme/api',
  description: null,
  visibility: 'private',
  private: true,
  default_branch: 'main',
  language: 'TypeScript',
  html_url: 'https://github.com/acme/api',
  archived: false,
  disabled: false,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2026-12-15T00:00:00Z',
  pushed_at: null,
};

function clientFor(
  appClient: unknown,
  installationClient: unknown = appClient,
  options: GitHubApiClientOptions = {},
): GitHubApiClient {
  const auth = {
    createAppClient: () => appClient,
    createInstallationClient: () => installationClient,
  } as unknown as GitHubAppAuthService;
  return new GitHubApiClient(auth, options);
}

describe('GitHub API client', () => {
  it('requests all installation pages through Octokit pagination with a 100-item page size', async () => {
    let paginateCalls = 0;
    const endpoint = () => undefined;
    const fake = {
      rest: { apps: { listInstallations: endpoint } },
      paginate: async (method: unknown, options: { per_page: number }) => {
        paginateCalls += 1;
        assert.equal(method, endpoint);
        assert.deepEqual(options, { per_page: 100 });
        return [installation, { ...installation, id: 13 }];
      },
    };

    const result = await clientFor(fake).listInstallations();
    assert.equal(paginateCalls, 1);
    assert.deepEqual(result.map((item) => item.externalId), [12n, 13n]);
  });

  it('discovers the default branch commit and retrieves tree and blob metadata through the installation client', async () => {
    const calls: unknown[] = [];
    const fake = {
      rest: {
        repos: {
          get: async (parameters: unknown) => {
            calls.push(['repository', parameters]);
            return { data: { default_branch: 'trunk' } };
          },
          getCommit: async (parameters: unknown) => {
            calls.push(['commit', parameters]);
            return { data: { sha: 'commit-sha', commit: { tree: { sha: 'tree-sha' } } } };
          },
        },
        git: {
          getTree: async (parameters: unknown) => {
            calls.push(['tree', parameters]);
            return {
              data: {
                sha: 'tree-sha',
                truncated: false,
                tree: [{ path: 'src/app.ts', mode: '100644', type: 'blob', sha: 'blob-sha', size: 12 }],
              },
            };
          },
          getBlob: async (parameters: unknown) => {
            calls.push(['blob', parameters]);
            return { data: { content: 'c2FmZQ==', encoding: 'base64', size: null } };
          },
        },
      },
    };
    const client = clientFor({}, fake);

    assert.deepEqual(await client.getRepositoryHead(12, 'acme', 'api'), {
      defaultBranch: 'trunk', commitSha: 'commit-sha', treeSha: 'tree-sha',
    });
    assert.deepEqual(await client.getTree(12, 'acme', 'api', 'tree-sha', true), {
      sha: 'tree-sha',
      truncated: false,
      entries: [{ path: 'src/app.ts', mode: '100644', type: 'blob', sha: 'blob-sha', size: 12 }],
    });
    assert.deepEqual(await client.getBlob(12, 'acme', 'api', 'blob-sha'), {
      content: 'c2FmZQ==', encoding: 'base64', size: 4,
    });
    assert.deepEqual(calls, [
      ['repository', { owner: 'acme', repo: 'api' }],
      ['commit', { owner: 'acme', repo: 'api', ref: 'trunk' }],
      ['tree', { owner: 'acme', repo: 'api', tree_sha: 'tree-sha', recursive: '1' }],
      ['blob', { owner: 'acme', repo: 'api', file_sha: 'blob-sha' }],
    ]);
  });

  it('uses the installation pagination result after refreshing an unauthorized token', async () => {
    let refreshCalls = 0;
    let requestCalls = 0;
    const endpoint = () => undefined;
    const fake = {
      rest: { apps: { listReposAccessibleToInstallation: endpoint } },
      auth: async (options: Record<string, unknown>) => {
        assert.deepEqual(options, { type: 'installation', installationId: 12, refresh: true });
        refreshCalls += 1;
        return { token: 'never-logged-test-token' };
      },
      paginate: async (
        method: unknown,
        options: { per_page: number },
      ) => {
        assert.equal(method, endpoint);
        assert.deepEqual(options, { per_page: 100 });
        requestCalls += 1;
        if (requestCalls === 1) {
          throw Object.assign(new Error('sensitive token-bearing message'), { status: 401 });
        }
        return [repository];
      },
    };

    const result = await clientFor({}, fake).listAccessibleRepositories(12);
    assert.equal(refreshCalls, 1);
    assert.equal(requestCalls, 2);
    assert.equal(result[0].externalId, 56n);
    assert.equal(result[0].fullName, 'acme/api');
  });

  it('returns sanitized authentication and rate-limit categories without raw API messages', async () => {
    const endpoint = () => undefined;
    const unauthorized = {
      rest: { apps: { listInstallations: endpoint } },
      paginate: async () => {
        throw Object.assign(new Error('private key must not appear'), { status: 401 });
      },
    };
    await assert.rejects(clientFor(unauthorized).listInstallations(), (error: unknown) => {
      assert.ok(error instanceof GitHubIntegrationError);
      assert.equal(error.category, 'unauthorized');
      assert.equal(error.message.includes('private key'), false);
      return true;
    });

    const rateLimited = {
      rest: { apps: { listInstallations: endpoint } },
      paginate: async () => {
        throw Object.assign(new Error('private response'), {
          status: 429,
          response: { headers: { 'retry-after': '120' } },
        });
      },
    };
    await assert.rejects(clientFor(rateLimited).listInstallations(), (error: unknown) =>
      error instanceof GitHubIntegrationError && error.category === 'rate_limited',
    );

    const forbidden = {
      rest: { apps: { listInstallations: endpoint } },
      paginate: async () => {
        throw Object.assign(new Error('private response'), { status: 403 });
      },
    };
    await assert.rejects(clientFor(forbidden).listInstallations(), (error: unknown) =>
      error instanceof GitHubIntegrationError && error.category === 'forbidden',
    );
  });

  it('retries transient server failures a bounded number of times', async () => {
    const endpoint = () => undefined;
    let calls = 0;
    const waits: number[] = [];
    const fake = {
      rest: { apps: { listInstallations: endpoint } },
      paginate: async () => {
        calls += 1;
        if (calls < 3) throw Object.assign(new Error('private response'), { status: 503 });
        return [installation];
      },
    };
    const result = await clientFor(fake, fake, {
      sleep: async (ms) => { waits.push(ms); },
      now: () => 0,
    }).listInstallations();

    assert.equal(result.length, 1);
    assert.equal(calls, 3);
    assert.deepEqual(waits, [250, 500]);
  });
});
