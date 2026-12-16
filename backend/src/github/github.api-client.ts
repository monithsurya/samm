import { GitHubIntegrationError, type GitHubErrorCategory } from './github.errors.js';
import type { GitHubAppAuthService } from './github.auth.service.js';
import type { GitHubTreeEntry, GitHubTreeResponse } from './github.ingestion-tree.js';
import { normalizeInstallation, normalizeRepository } from './github.normalizer.js';
import type { GitHubInstallationInput, GitHubRepositoryInput } from './github.types.js';

const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 250;
const MAX_RETRY_DELAY_MS = 5_000;

export interface GitHubApiClientOptions {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface GitHubRepositoryHead {
  defaultBranch: string | null;
  commitSha: string | null;
  treeSha: string | null;
}

export interface GitHubBlobInput {
  content: string;
  encoding: string;
  size: number;
}

function normalizeCollection<T>(
  values: unknown,
  normalize: (value: unknown) => T,
): T[] {
  if (!Array.isArray(values)) throw new GitHubIntegrationError('invalid_response');
  return values.map(normalize);
}

function requiredResponseString(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new GitHubIntegrationError('invalid_response');
  }
  return value;
}

function normalizeTreeEntry(value: unknown): GitHubTreeEntry {
  if (!object(value)) throw new GitHubIntegrationError('invalid_response');
  const size = value['size'];
  if (size !== undefined && (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0)) {
    throw new GitHubIntegrationError('invalid_response');
  }
  return {
    path: requiredResponseString(value['path']),
    mode: requiredResponseString(value['mode']),
    type: requiredResponseString(value['type']),
    sha: requiredResponseString(value['sha']),
    size: typeof size === 'number' ? size : null,
  };
}

function normalizeTreeResponse(value: unknown): GitHubTreeResponse {
  if (!object(value)) throw new GitHubIntegrationError('invalid_response');
  const tree = value['tree'];
  const truncated = value['truncated'];
  if (!Array.isArray(tree) || typeof truncated !== 'boolean') {
    throw new GitHubIntegrationError('invalid_response');
  }
  return {
    sha: requiredResponseString(value['sha']),
    entries: tree.map(normalizeTreeEntry),
    truncated,
  };
}

interface GitHubErrorInfo {
  status?: number;
  name?: string;
  code?: string;
  retryAfterMs?: number;
  remaining?: string;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function header(headers: unknown, name: string): string | undefined {
  if (!object(headers)) return undefined;
  const value = Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
  return typeof value === 'string' ? value : undefined;
}

function errorInfo(error: unknown, now: number): GitHubErrorInfo {
  const value = object(error) ? error : null;
  const rawResponse = value?.['response'];
  const response = object(rawResponse) ? rawResponse : null;
  const headers = response?.['headers'];
  const rawStatus = value?.['status'] ?? response?.['status'];
  const status = typeof rawStatus === 'number' ? rawStatus : undefined;
  const retryAfter = header(headers, 'retry-after');
  const reset = header(headers, 'x-ratelimit-reset');
  let retryAfterMs: number | undefined;

  if (retryAfter !== undefined) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) retryAfterMs = Math.ceil(seconds * 1_000);
    else {
      const timestamp = Date.parse(retryAfter);
      if (Number.isFinite(timestamp)) retryAfterMs = Math.max(0, timestamp - now);
    }
  } else if (reset !== undefined && /^\d+$/.test(reset)) {
    retryAfterMs = Math.max(0, Number(reset) * 1_000 - now);
  }

  return {
    status,
    name: typeof value?.['name'] === 'string' ? value['name'] : undefined,
    code: typeof value?.['code'] === 'string' ? value['code'] : undefined,
    retryAfterMs,
    remaining: header(headers, 'x-ratelimit-remaining'),
  };
}

function categoryFor(info: GitHubErrorInfo): GitHubErrorCategory {
  if (info.status === 429 || (info.status === 403 && (info.remaining === '0' || info.retryAfterMs !== undefined))) {
    return 'rate_limited';
  }
  if (info.status === 401) return 'unauthorized';
  if (info.status === 403) return 'forbidden';
  if (info.status === 404) return 'installation_not_found';
  if (info.status !== undefined && info.status >= 500) return 'upstream_unavailable';
  if (
    info.name === 'TimeoutError' ||
    info.name === 'AbortError' ||
    info.code === 'ETIMEDOUT' ||
    info.code === 'ESOCKETTIMEDOUT'
  ) return 'timeout';
  if (info.name === 'RequestError') return 'network_error';
  return 'upstream_unavailable';
}

export class GitHubApiClient {
  private readonly auth: GitHubAppAuthService;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(auth: GitHubAppAuthService, options: GitHubApiClientOptions = {}) {
    this.auth = auth;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  async listInstallations(): Promise<GitHubInstallationInput[]> {
    const client = this.auth.createAppClient();
    const results = await this.withRetry(() =>
      client.paginate(client.rest.apps.listInstallations, { per_page: 100 }),
    );
    return normalizeCollection(results, normalizeInstallation);
  }

  async getInstallation(installationId: number): Promise<GitHubInstallationInput> {
    const client = this.auth.createAppClient();
    const response = await this.withRetry(() =>
      client.rest.apps.getInstallation({ installation_id: installationId }),
    );
    return normalizeInstallation(response.data);
  }

  async listAccessibleRepositories(installationId: number): Promise<GitHubRepositoryInput[]> {
    const client = this.auth.createInstallationClient(installationId);
    const results = await this.withInstallationRetry(client, installationId, () =>
      client.paginate(
        client.rest.apps.listReposAccessibleToInstallation,
        { per_page: 100 },
      ),
    );
    return normalizeCollection(results, normalizeRepository);
  }

  async getRepositoryHead(
    installationId: number,
    owner: string,
    repository: string,
  ): Promise<GitHubRepositoryHead> {
    const client = this.auth.createInstallationClient(installationId);
    return this.withInstallationRetry(client, installationId, async () => {
      const repositoryResponse = await client.rest.repos.get({ owner, repo: repository });
      const defaultBranch = repositoryResponse.data.default_branch;
      if (typeof defaultBranch !== 'string' || defaultBranch.length === 0) {
        return { defaultBranch: null, commitSha: null, treeSha: null };
      }

      const commitResponse = await client.rest.repos.getCommit({
        owner,
        repo: repository,
        ref: defaultBranch,
      });
      return {
        defaultBranch,
        commitSha: requiredResponseString(commitResponse.data.sha),
        treeSha: requiredResponseString(commitResponse.data.commit.tree.sha),
      };
    });
  }

  async getTree(
    installationId: number,
    owner: string,
    repository: string,
    treeSha: string,
    recursive: boolean,
  ): Promise<GitHubTreeResponse> {
    const client = this.auth.createInstallationClient(installationId);
    return this.withInstallationRetry(client, installationId, async () => {
      const parameters = recursive
        ? { owner, repo: repository, tree_sha: treeSha, recursive: '1' }
        : { owner, repo: repository, tree_sha: treeSha };
      const response = await client.rest.git.getTree(parameters);
      return normalizeTreeResponse(response.data);
    });
  }

  async getBlob(
    installationId: number,
    owner: string,
    repository: string,
    blobSha: string,
  ): Promise<GitHubBlobInput> {
    const client = this.auth.createInstallationClient(installationId);
    return this.withInstallationRetry(client, installationId, async () => {
      const response = await client.rest.git.getBlob({
        owner,
        repo: repository,
        file_sha: blobSha,
      });
      const size = response.data.size ?? (
        response.data.encoding === 'base64'
          ? Buffer.from(response.data.content, 'base64').byteLength
          : null
      );
      if (size === null) throw new GitHubIntegrationError('invalid_response');
      return {
        content: response.data.content,
        encoding: response.data.encoding,
        size,
      };
    });
  }

  private async withRetry<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (error instanceof GitHubIntegrationError) throw error;
        const info = errorInfo(error, this.now());
        const category = categoryFor(info);
        const retryable = ['rate_limited', 'upstream_unavailable', 'timeout', 'network_error'].includes(category);
        const retryAfterMs = category === 'rate_limited' ? info.retryAfterMs ?? 60_000 : undefined;
        if (!retryable) throw new GitHubIntegrationError(category);
        if (attempt === MAX_ATTEMPTS) throw new GitHubIntegrationError(category, retryAfterMs);

        const delay = category === 'rate_limited'
          ? retryAfterMs
          : Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
        if (delay === undefined || delay > MAX_RETRY_DELAY_MS) {
          throw new GitHubIntegrationError(category, retryAfterMs);
        }
        await this.sleep(delay);
      }
    }

    throw new GitHubIntegrationError('upstream_unavailable');
  }

  private async withInstallationRetry<T>(
    client: ReturnType<GitHubAppAuthService['createInstallationClient']>,
    installationId: number,
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      return await this.withRetry(operation);
    } catch (error) {
      if (!(error instanceof GitHubIntegrationError) || error.category !== 'unauthorized') {
        throw error;
      }

      try {
        await client.auth({ type: 'installation', installationId, refresh: true });
      } catch {
        throw new GitHubIntegrationError('unauthorized');
      }
      return this.withRetry(operation);
    }
  }
}
