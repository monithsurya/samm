import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { AuthConfiguration } from './auth.config.js';
import { AuthError } from './auth.errors.js';
import { sha256Hex } from './auth.crypto.js';
import { AuthService } from './auth.service.js';
import type { GoogleOAuthClientLike } from './auth.google.client.js';
import type { AuthPersistenceLike, OAuthStateRecord, PublicUserRecord } from './auth.persistence.js';

const ENV_KEYS = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REDIRECT_URI',
  'FRONTEND_URL',
  'COOKIE_SECURE',
  'COOKIE_SAMESITE',
  'NODE_ENV',
];

const savedEnv = new Map<string, string | undefined>();
for (const key of ENV_KEYS) {
  savedEnv.set(key, process.env[key]);
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function createInMemoryHarness() {
  const oauthStates = new Map<
    string,
    OAuthStateRecord & { expiresAt: Date; usedAt: Date | null }
  >();
  const sessions = new Map<
    string,
    { id: string; userId: string; expiresAt: Date; lastSeenAt: Date; revokedAt: Date | null; user: PublicUserRecord }
  >();
  const usersByEmail = new Map<string, PublicUserRecord>();

  const persistence: AuthPersistenceLike = {
    async createOAuthState(input) {
      oauthStates.set(input.stateHash, {
        id: `state-${oauthStates.size + 1}`,
        provider: input.provider,
        codeVerifier: input.codeVerifier,
        nonce: input.nonce,
        redirectPath: input.redirectPath,
        browserBindingHash: input.browserBindingHash,
        expiresAt: input.expiresAt,
        usedAt: null,
      });
    },
    async consumeOAuthState(input) {
      const record = oauthStates.get(input.stateHash);
      if (
        !record ||
        record.provider !== input.provider ||
        record.usedAt !== null ||
        record.expiresAt.getTime() <= input.now.getTime()
      ) {
        throw new AuthError('invalid_state');
      }
      record.usedAt = input.now;
      if (record.browserBindingHash !== input.browserBindingHash) {
        throw new AuthError('invalid_state');
      }
      return record;
    },
    async upsertGoogleUser(input) {
      const existing = usersByEmail.get(input.email);
      if (existing) {
        const updated = { ...existing, lastLoginAt: input.now };
        usersByEmail.set(input.email, updated);
        return updated;
      }
      const created: PublicUserRecord = {
        id: `user-${usersByEmail.size + 1}`,
        email: input.email,
        emailVerified: input.emailVerified,
        name: input.name,
        avatarUrl: input.avatarUrl,
        provider: 'google',
        lastLoginAt: input.now,
        createdAt: input.now,
      };
      usersByEmail.set(input.email, created);
      return created;
    },
    async createSession(input) {
      const user = Array.from(usersByEmail.values()).find((entry) => entry.id === input.userId)!;
      const id = `session-${sessions.size + 1}`;
      sessions.set(input.tokenHash, {
        id,
        userId: input.userId,
        expiresAt: input.expiresAt,
        lastSeenAt: input.now,
        revokedAt: null,
        user,
      });
      return { id, expiresAt: input.expiresAt };
    },
    async findActiveSession(tokenHash, now) {
      const session = sessions.get(tokenHash);
      if (!session || session.revokedAt !== null || session.expiresAt.getTime() <= now.getTime()) {
        return null;
      }
      return {
        id: session.id,
        userId: session.userId,
        expiresAt: session.expiresAt,
        lastSeenAt: session.lastSeenAt,
        user: session.user,
      };
    },
    async touchSession(sessionId, now) {
      for (const session of sessions.values()) {
        if (session.id === sessionId) session.lastSeenAt = now;
      }
    },
    async revokeSession(tokenHash, now) {
      const session = sessions.get(tokenHash);
      if (session) session.revokedAt = now;
    },
  };

  const googleClient: GoogleOAuthClientLike = {
    buildAuthorizationUrl({ config, state, nonce, codeChallenge }) {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.searchParams.set('client_id', config.clientId);
      url.searchParams.set('redirect_uri', config.redirectUri);
      url.searchParams.set('state', state);
      url.searchParams.set('nonce', nonce);
      url.searchParams.set('code_challenge', codeChallenge);
      return url.toString();
    },
    async exchangeCodeAndVerify({ nonce }) {
      return {
        claims: {
          iss: 'https://accounts.google.com',
          aud: 'test-client-id',
          sub: 'google-12345',
          email: 'ada@example.com',
          emailVerified: true,
          name: 'Ada Lovelace',
          picture: 'https://lh3.googleusercontent.com/ada.png',
          nonce,
          exp: Math.floor(Date.now() / 1000) + 3600,
          iat: Math.floor(Date.now() / 1000),
        },
        scope: 'openid email profile',
      };
    },
  };

  const config = new AuthConfiguration();
  const service = new AuthService(
    config,
    googleClient as never,
    persistence as never,
  );

  return { service, oauthStates, sessions, usersByEmail };
}

describe('AuthService', () => {
  it('fails closed when Google OAuth credentials are not configured', async () => {
    delete process.env['GOOGLE_CLIENT_ID'];
    delete process.env['GOOGLE_CLIENT_SECRET'];
    delete process.env['GOOGLE_REDIRECT_URI'];
    process.env['FRONTEND_URL'] = 'http://localhost:3000';

    const { service } = createInMemoryHarness();
    assert.deepEqual(service.getStatus(), { googleConfigured: false, provider: 'google' });

    await assert.rejects(
      () => service.startGoogleAuth('/workspace'),
      (error: unknown) => error instanceof AuthError && error.category === 'oauth_not_configured',
    );
  });

  it('runs the full start -> callback -> resolveSession -> logout lifecycle securely', async () => {
    process.env['GOOGLE_CLIENT_ID'] = 'test-client-id';
    process.env['GOOGLE_CLIENT_SECRET'] = 'super-secret-value';
    process.env['GOOGLE_REDIRECT_URI'] = 'http://localhost:3001/auth/google/callback';
    process.env['FRONTEND_URL'] = 'http://localhost:3000';
    process.env['COOKIE_SECURE'] = 'false';

    const { service, sessions } = createInMemoryHarness();
    assert.deepEqual(service.getStatus(), { googleConfigured: true, provider: 'google' });

    const start = await service.startGoogleAuth('/workspace/connected');
    const authUrl = new URL(start.authorizationUrl);
    const state = authUrl.searchParams.get('state')!;
    assert.ok(state);
    assert.equal(start.setCookies.length, 1);
    assert.ok(start.setCookies[0].includes('HttpOnly'));
    const bindingCookiePair = start.setCookies[0].split(';')[0];

    // Wrong browser cookie must fail closed
    await assert.rejects(
      () =>
        service.handleGoogleCallback({
          code: 'auth-code-1',
          state,
          cookieHeader: 'y_oauth_state=wrong-browser-token',
        }),
      (error: unknown) => error instanceof AuthError && error.category === 'invalid_state',
    );

    // Replaying an already-consumed state fails closed
    await assert.rejects(
      () =>
        service.handleGoogleCallback({
          code: 'auth-code-1',
          state,
          cookieHeader: bindingCookiePair,
        }),
      (error: unknown) => error instanceof AuthError && error.category === 'invalid_state',
    );

    // Fresh OAuth flow succeeds
    const freshStart = await service.startGoogleAuth('/workspace/connected');
    const freshState = new URL(freshStart.authorizationUrl).searchParams.get('state')!;
    const freshBindingPair = freshStart.setCookies[0].split(';')[0];

    const callbackResult = await service.handleGoogleCallback({
      code: 'auth-code-2',
      state: freshState,
      cookieHeader: freshBindingPair,
      userAgent: 'TestBrowser/1.0',
      ipAddress: '127.0.0.1',
    });

    assert.equal(callbackResult.redirectUrl, 'http://localhost:3000/workspace/connected');
    assert.equal(callbackResult.user.email, 'ada@example.com');
    const sessionCookie = callbackResult.setCookies.find((cookie) => cookie.startsWith('y_session='));
    assert.ok(sessionCookie, 'expected y_session Set-Cookie header');
    assert.ok(sessionCookie.includes('HttpOnly'));

    const sessionCookiePair = sessionCookie.split(';')[0];
    const rawSessionToken = decodeURIComponent(sessionCookiePair.slice('y_session='.length));

    // Only hashed token is persisted — never the raw token
    assert.equal(sessions.has(rawSessionToken), false);
    assert.equal(sessions.has(sha256Hex(rawSessionToken)), true);

    // Active session resolves user
    const resolved = await service.resolveSession(sessionCookiePair);
    assert.ok(resolved, 'expected active session');
    assert.equal(resolved.user.email, 'ada@example.com');

    // Logout revokes session server-side
    const logoutResult = await service.logout(sessionCookiePair);
    assert.ok(logoutResult.setCookies.some((cookie) => cookie.includes('Max-Age=0')));
    assert.equal(await service.resolveSession(sessionCookiePair), null);
  });

  it('rejects cross-origin CSRF logout requests and allows configured origins', () => {
    process.env['FRONTEND_URL'] = 'http://localhost:3000';
    const { service } = createInMemoryHarness();
    assert.equal(service.verifyCsrfOrigin('http://localhost:3000', undefined), true);
    assert.equal(service.verifyCsrfOrigin('https://evil.example', undefined), false);
    assert.equal(service.verifyCsrfOrigin(undefined, 'https://evil.example/page'), false);
    assert.equal(service.verifyCsrfOrigin(undefined, 'http://localhost:3000/workspace'), true);
  });
});
