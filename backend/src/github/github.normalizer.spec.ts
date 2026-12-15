import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GitHubIntegrationError } from './github.errors.ts';
import { normalizeInstallation, normalizeRepository } from './github.normalizer.ts';

const installationFixture = {
  id: 123,
  account: { id: 456, login: 'acme', type: 'Organization', html_url: 'https://github.com/acme' },
  repository_selection: 'selected',
  permissions: { metadata: 'read' },
  suspended_at: null,
  created_at: '2026-12-15T00:00:00Z',
  updated_at: '2026-12-15T00:00:00Z',
};

const repositoryFixture = {
  id: 789,
  owner: { id: 456, login: 'acme', type: 'Organization', html_url: 'https://github.com/acme' },
  name: 'service-api',
  full_name: 'acme/service-api',
  description: 'Service API',
  visibility: 'private',
  private: true,
  default_branch: 'main',
  language: 'TypeScript',
  html_url: 'https://github.com/acme/service-api',
  archived: false,
  disabled: false,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2026-12-15T00:00:00Z',
  pushed_at: null,
};

describe('GitHub response normalization', () => {
  it('normalizes installation and account identifiers to BigInt', () => {
    const installation = normalizeInstallation(installationFixture);
    assert.equal(installation.externalId, 123n);
    assert.equal(installation.account.externalId, 456n);
    assert.equal(installation.repositorySelection, 'selected');
    assert.deepEqual(installation.permissions, { metadata: 'read' });
    assert.equal(installation.suspendedAt, null);
  });

  it('preserves repository metadata, including nullable language and default branch fields', () => {
    const repository = normalizeRepository(repositoryFixture);
    assert.equal(repository.externalId, 789n);
    assert.equal(repository.owner.externalId, 456n);
    assert.equal(repository.fullName, 'acme/service-api');
    assert.equal(repository.visibility, 'private');
    assert.equal(repository.isPrivate, true);
    assert.equal(repository.primaryLanguage, 'TypeScript');
    assert.equal(repository.pushedAt, null);

    const emptyRepository = normalizeRepository({
      ...repositoryFixture,
      default_branch: null,
      language: null,
      description: null,
    });
    assert.equal(emptyRepository.defaultBranch, null);
    assert.equal(emptyRepository.primaryLanguage, null);
    assert.equal(emptyRepository.description, null);
  });

  it('rejects unsafe numeric IDs and malformed metadata instead of persisting it', () => {
    assert.throws(
      () => normalizeInstallation({ ...installationFixture, id: Number.MAX_SAFE_INTEGER + 1 }),
      (error: unknown) => error instanceof GitHubIntegrationError && error.category === 'invalid_response',
    );
    assert.throws(
      () => normalizeInstallation({ ...installationFixture, permissions: { metadata: 'write-ish' } }),
      (error: unknown) => error instanceof GitHubIntegrationError && error.category === 'invalid_response',
    );
    assert.throws(
      () => normalizeRepository({ ...repositoryFixture, html_url: 'https://example.invalid/acme/service-api' }),
      (error: unknown) => error instanceof GitHubIntegrationError && error.category === 'invalid_response',
    );
  });
});
