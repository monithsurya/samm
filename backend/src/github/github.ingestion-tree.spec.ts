import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getCompleteTree, type GitHubTreeResponse } from './github.ingestion-tree.ts';

const response = (sha: string, entries: GitHubTreeResponse['entries'], truncated = false): GitHubTreeResponse => ({
  sha,
  entries,
  truncated,
});

describe('GitHub repository tree discovery', () => {
  it('uses a complete recursive tree response directly', async () => {
    const calls: Array<{ sha: string; recursive: boolean }> = [];
    const tree = await getCompleteTree('root', async (sha, recursive) => {
      calls.push({ sha, recursive });
      return response('root', [
        { path: 'src/app.ts', mode: '100644', type: 'blob', sha: 'blob-1', size: 10 },
      ]);
    });

    assert.deepEqual(calls, [{ sha: 'root', recursive: true }]);
    assert.equal(tree.usedTruncatedFallback, false);
    assert.equal(tree.entries[0]?.path, 'src/app.ts');
  });

  it('walks subtrees after GitHub truncates the recursive response', async () => {
    const calls: Array<{ sha: string; recursive: boolean }> = [];
    const tree = await getCompleteTree('root', async (sha, recursive) => {
      calls.push({ sha, recursive });
      if (recursive) return response('root', [], true);
      if (sha === 'root') {
        return response('root', [
          { path: 'README.md', mode: '100644', type: 'blob', sha: 'readme', size: 4 },
          { path: 'src', mode: '040000', type: 'tree', sha: 'src-tree', size: null },
        ]);
      }
      return response('src-tree', [
        { path: 'index.ts', mode: '100644', type: 'blob', sha: 'index', size: 8 },
      ]);
    });

    assert.equal(tree.usedTruncatedFallback, true);
    assert.deepEqual(tree.entries.map((entry) => entry.path).sort(), ['README.md', 'src', 'src/index.ts']);
    assert.deepEqual(calls, [
      { sha: 'root', recursive: true },
      { sha: 'root', recursive: false },
      { sha: 'src-tree', recursive: false },
    ]);
  });
});
