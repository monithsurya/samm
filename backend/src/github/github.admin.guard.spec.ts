import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { ServiceUnavailableException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { GitHubAdminGuard } from './github.admin.guard.ts';

const previousToken = process.env['Y_GITHUB_ADMIN_TOKEN'];

afterEach(() => {
  if (previousToken === undefined) delete process.env['Y_GITHUB_ADMIN_TOKEN'];
  else process.env['Y_GITHUB_ADMIN_TOKEN'] = previousToken;
});

function context(authorization?: string): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers: authorization ? { authorization } : {} }),
    }),
  } as unknown as ExecutionContext;
}

describe('GitHubAdminGuard', () => {
  it('fails closed when the operator token is missing or too short', () => {
    delete process.env['Y_GITHUB_ADMIN_TOKEN'];
    assert.throws(() => new GitHubAdminGuard().canActivate(context()), ServiceUnavailableException);
    process.env['Y_GITHUB_ADMIN_TOKEN'] = 'short';
    assert.throws(() => new GitHubAdminGuard().canActivate(context()), ServiceUnavailableException);
  });

  it('accepts only a matching bearer token and does not echo rejected credentials', () => {
    const token = 'x'.repeat(48);
    process.env['Y_GITHUB_ADMIN_TOKEN'] = token;
    const guard = new GitHubAdminGuard();
    assert.equal(guard.canActivate(context(`Bearer ${token}`)), true);
    assert.throws(() => guard.canActivate(context('Bearer wrong-secret')), (error: unknown) => {
      assert.ok(error instanceof UnauthorizedException);
      assert.equal(error.message.includes('wrong-secret'), false);
      return true;
    });
  });
});
