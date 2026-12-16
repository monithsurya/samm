import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifySourceFile,
  containsLikelySecret,
  decodeGitHubBlob,
} from './github.ingestion-content.ts';
import type { GitHubTreeEntry } from './github.ingestion-tree.ts';

function entry(path: string, overrides: Partial<GitHubTreeEntry> = {}): GitHubTreeEntry {
  return {
    path,
    mode: '100644',
    type: 'blob',
    sha: 'blob-sha',
    size: 24,
    ...overrides,
  };
}

describe('GitHub source file filtering and decoding', () => {
  it('keeps source, safe configuration and project manifests while excluding sensitive and generated paths', () => {
    assert.deepEqual(classifySourceFile(entry('src/server.ts')), { eligible: true });
    assert.deepEqual(classifySourceFile(entry('config/app.yaml')), { eligible: true });
    assert.deepEqual(classifySourceFile(entry('prisma/schema.prisma')), { eligible: true });
    assert.deepEqual(classifySourceFile(entry('pnpm-lock.yaml')), { eligible: true });
    assert.deepEqual(classifySourceFile(entry('.env.production')), {
      eligible: false,
      reason: 'sensitive_path',
    });
    assert.deepEqual(classifySourceFile(entry('deploy/id_rsa')), {
      eligible: false,
      reason: 'sensitive_path',
    });
    assert.deepEqual(classifySourceFile(entry('config/credentials.yml')), {
      eligible: false,
      reason: 'sensitive_path',
    });
    assert.deepEqual(classifySourceFile(entry('config/api-key.json')), {
      eligible: false,
      reason: 'sensitive_path',
    });
    assert.deepEqual(classifySourceFile(entry('dist/server.js')), {
      eligible: false,
      reason: 'generated',
    });
    assert.deepEqual(classifySourceFile(entry('assets/logo.png')), {
      eligible: false,
      reason: 'unsupported_type',
    });
    assert.deepEqual(classifySourceFile(entry('src/link.ts', { mode: '120000' })), {
      eligible: false,
      reason: 'symlink',
    });
  });

  it('detects common secret formats without returning or persisting their values', () => {
    const syntheticToken = `ghp_${'A'.repeat(36)}`;
    assert.equal(containsLikelySecret(`token = "${syntheticToken}"`), true);
    assert.equal(containsLikelySecret('AWS_SECRET_ACCESS_KEY = "aB3dE7gH1jK5mN9pQ2rT6vX0"'), true);
    assert.equal(containsLikelySecret('-----BEGIN PRIVATE KEY-----\nredacted'), true);
    assert.equal(containsLikelySecret('const token = process.env.GITHUB_ACCESS_TOKEN;'), false);
    assert.equal(containsLikelySecret('export function add(a: number, b: number) { return a + b; }'), false);
  });

  it('decodes valid UTF-8 blobs and classifies binary data without decoding it as source text', () => {
    const text = Buffer.from('const enabled = true;\n', 'utf8');
    const decoded = decodeGitHubBlob({
      content: text.toString('base64'),
      encoding: 'base64',
      size: text.length,
    }, text.length);
    assert.equal(decoded.kind, 'text');
    if (decoded.kind === 'text') {
      assert.equal(decoded.text, 'const enabled = true;\n');
      decoded.bytes.fill(0);
    }

    const binary = Buffer.from([0, 255, 1]);
    assert.deepEqual(decodeGitHubBlob({
      content: binary.toString('base64'),
      encoding: 'base64',
      size: binary.length,
    }, binary.length), { kind: 'binary' });
  });
});
