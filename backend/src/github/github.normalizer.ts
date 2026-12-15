import { GitHubIntegrationError } from './github.errors.js';
import type {
  GitHubAccountInput,
  GitHubInstallationInput,
  GitHubRepositoryInput,
} from './github.types.js';

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new GitHubIntegrationError('invalid_response');
  }
  return value as JsonRecord;
}

function requiredString(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new GitHubIntegrationError('invalid_response');
  }
  return value.trim();
}

function optionalString(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new GitHubIntegrationError('invalid_response');
  return value;
}

function githubId(value: unknown): bigint {
  if (typeof value === 'bigint' && value > 0n) return value;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new GitHubIntegrationError('invalid_response');
  }
  return BigInt(value);
}

function optionalDate(value: unknown): Date | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new GitHubIntegrationError('invalid_response');
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new GitHubIntegrationError('invalid_response');
  return parsed;
}

function requiredBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new GitHubIntegrationError('invalid_response');
  return value;
}

function account(value: unknown): GitHubAccountInput {
  const input = record(value);
  const login = requiredString(input['login']);
  const accountType = requiredString(input['type']);
  if (!['User', 'Organization'].includes(accountType)) {
    throw new GitHubIntegrationError('invalid_response');
  }
  const htmlUrl = optionalString(input['html_url']);
  return {
    externalId: githubId(input['id']),
    login,
    accountType,
    htmlUrl,
  };
}

export function normalizeInstallation(value: unknown): GitHubInstallationInput {
  const input = record(value);
  const selection = requiredString(input['repository_selection']);
  if (!['all', 'selected'].includes(selection)) {
    throw new GitHubIntegrationError('invalid_response');
  }
  const permissionInput = record(input['permissions']);
  const permissions: Record<string, string> = {};

  for (const [name, permission] of Object.entries(permissionInput)) {
    if (
      !/^[a-z][a-z0-9_]*$/.test(name) ||
      typeof permission !== 'string' ||
      !['read', 'write', 'admin', 'none'].includes(permission)
    ) {
      throw new GitHubIntegrationError('invalid_response');
    }
    permissions[name] = permission;
  }

  return {
    externalId: githubId(input['id']),
    account: account(input['account']),
    repositorySelection: selection,
    permissions,
    suspendedAt: optionalDate(input['suspended_at']),
    remoteCreatedAt: optionalDate(input['created_at']),
    remoteUpdatedAt: optionalDate(input['updated_at']),
  };
}

export function normalizeRepository(value: unknown): GitHubRepositoryInput {
  const input = record(value);
  const owner = account(input['owner']);
  const name = requiredString(input['name']);
  const fullName = requiredString(input['full_name']);
  if (fullName.toLowerCase() !== `${owner.login}/${name}`.toLowerCase()) {
    throw new GitHubIntegrationError('invalid_response');
  }
  const htmlUrl = requiredString(input['html_url']);

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(htmlUrl);
  } catch {
    throw new GitHubIntegrationError('invalid_response');
  }
  const expectedPath = `/${owner.login}/${name}`.toLowerCase();
  const actualPath = parsedUrl.pathname.replace(/\/$/, '').toLowerCase();
  if (
    parsedUrl.protocol !== 'https:' ||
    parsedUrl.hostname !== 'github.com' ||
    parsedUrl.username !== '' ||
    parsedUrl.password !== '' ||
    actualPath !== expectedPath
  ) {
    throw new GitHubIntegrationError('invalid_response');
  }

  const isPrivate = input['private'];
  if (typeof isPrivate !== 'boolean') throw new GitHubIntegrationError('invalid_response');

  return {
    externalId: githubId(input['id']),
    owner,
    name,
    fullName,
    description: optionalString(input['description']),
    visibility: optionalString(input['visibility']),
    isPrivate,
    defaultBranch: optionalString(input['default_branch']),
    primaryLanguage: optionalString(input['language']),
    htmlUrl,
    archived: requiredBoolean(input['archived']),
    disabled: requiredBoolean(input['disabled']),
    remoteCreatedAt: optionalDate(input['created_at']),
    remoteUpdatedAt: optionalDate(input['updated_at']),
    pushedAt: optionalDate(input['pushed_at']),
  };
}
