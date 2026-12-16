import { GitHubIntegrationError } from './github.errors.js';

export interface GitHubTreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size: number | null;
}

export interface GitHubTreeResponse {
  sha: string;
  entries: GitHubTreeEntry[];
  truncated: boolean;
}

export type GitHubTreeReader = (
  treeSha: string,
  recursive: boolean,
) => Promise<GitHubTreeResponse>;

export interface CompleteTreeResult {
  entries: GitHubTreeEntry[];
  usedTruncatedFallback: boolean;
}

const MAX_TREE_ENTRIES = 200_000;
const MAX_TREE_OBJECTS = 20_000;
const TREE_REQUEST_CONCURRENCY = 2;

export async function getCompleteTree(
  rootTreeSha: string,
  readTree: GitHubTreeReader,
): Promise<CompleteTreeResult> {
  const recursive = await readTree(rootTreeSha, true);
  if (!recursive.truncated) {
    if (recursive.entries.length > MAX_TREE_ENTRIES) {
      throw new GitHubIntegrationError('repository_too_large');
    }
    return { entries: recursive.entries, usedTruncatedFallback: false };
  }

  const entries: GitHubTreeEntry[] = [];
  const pending = [{ treeSha: rootTreeSha, prefix: '' }];
  const visited = new Set<string>();
  let requestedTrees = 0;

  while (pending.length > 0) {
    const batch = pending.splice(0, TREE_REQUEST_CONCURRENCY);
    const pages = await Promise.all(batch.map(async (item) => {
      const visitKey = `${item.prefix}\0${item.treeSha}`;
      if (visited.has(visitKey)) return { item, response: null };
      visited.add(visitKey);
      requestedTrees += 1;
      if (requestedTrees > MAX_TREE_OBJECTS) {
        throw new GitHubIntegrationError('repository_too_large');
      }
      return { item, response: await readTree(item.treeSha, false) };
    }));

    for (const { item, response } of pages) {
      if (!response) continue;
      if (response.truncated) throw new GitHubIntegrationError('repository_too_large');

      for (const entry of response.entries) {
        const path = item.prefix ? `${item.prefix}/${entry.path}` : entry.path;
        const fullEntry = { ...entry, path };
        entries.push(fullEntry);
        if (entries.length > MAX_TREE_ENTRIES) {
          throw new GitHubIntegrationError('repository_too_large');
        }
        if (entry.type === 'tree') {
          pending.push({ treeSha: entry.sha, prefix: path });
        }
      }
    }
  }

  return { entries, usedTruncatedFallback: true };
}
