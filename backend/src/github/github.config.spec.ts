import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { GitHubConfiguration } from './github.config.ts';
import { GitHubIntegrationError } from './github.errors.ts';

const previousAppId = process.env['GITHUB_APP_ID'];
const previousPrivateKey = process.env['GITHUB_APP_PRIVATE_KEY'];

afterEach(() => {
  if (previousAppId === undefined) delete process.env['GITHUB_APP_ID'];
  else process.env['GITHUB_APP_ID'] = previousAppId;
  if (previousPrivateKey === undefined) delete process.env['GITHUB_APP_PRIVATE_KEY'];
  else process.env['GITHUB_APP_PRIVATE_KEY'] = previousPrivateKey;
});

describe('GitHubConfiguration', () => {
  it('reports only configuration presence and normalizes escaped PEM newlines', () => {
    const key = '-----BEGIN PRIVATE KEY-----\\nplaceholder\\n-----END PRIVATE KEY-----';
    process.env['GITHUB_APP_ID'] = '12345';
    process.env['GITHUB_APP_PRIVATE_KEY'] = key;
    const configuration = new GitHubConfiguration();
    assert.equal(configuration.isAppConfigured(), true);
    assert.deepEqual(configuration.getAppCredentials(), {
      appId: 12345,
      privateKey: '-----BEGIN PRIVATE KEY-----\nplaceholder\n-----END PRIVATE KEY-----',
    });
  });

  it('fails closed for missing or malformed App credentials without returning them', () => {
    process.env['GITHUB_APP_ID'] = 'not-an-id';
    process.env['GITHUB_APP_PRIVATE_KEY'] = 'private secret text';
    const configuration = new GitHubConfiguration();
    assert.equal(configuration.isAppConfigured(), false);
    assert.throws(() => configuration.getAppCredentials(), (error: unknown) => {
      assert.ok(error instanceof GitHubIntegrationError);
      assert.equal(error.category, 'configuration');
      assert.equal(error.message.includes('private secret text'), false);
      return true;
    });
  });
});
