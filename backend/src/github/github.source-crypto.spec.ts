import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GitHubIntegrationError } from './github.errors.ts';
import {
  decryptSourceContent,
  encryptSourceContent,
  sha256SourceContent,
} from './github.source-crypto.ts';

describe('GitHub source content encryption', () => {
  it('encrypts and decrypts content with repository and blob-bound authenticated encryption', () => {
    const previousKey = process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
    process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = Buffer.alloc(32, 7).toString('base64');
    try {
      const cleartext = Buffer.from('safe source sample', 'utf8');
      const encrypted = encryptSourceContent('repository-1', 'blob-1', cleartext);
      const decrypted = decryptSourceContent('repository-1', 'blob-1', encrypted);
      assert.deepEqual(decrypted, cleartext);
      assert.equal(encrypted.contentHashSha256, sha256SourceContent(cleartext));
      assert.notDeepEqual(encrypted.ciphertext, cleartext);
      decrypted.fill(0);

      assert.throws(
        () => decryptSourceContent('repository-2', 'blob-1', encrypted),
        (error: unknown) => error instanceof GitHubIntegrationError && error.category === 'source_decryption_failed',
      );
    } finally {
      if (previousKey === undefined) delete process.env['GITHUB_SOURCE_ENCRYPTION_KEY'];
      else process.env['GITHUB_SOURCE_ENCRYPTION_KEY'] = previousKey;
    }
  });
});
