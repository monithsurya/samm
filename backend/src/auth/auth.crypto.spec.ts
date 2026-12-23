import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  formatSetCookie,
  generatePkcePair,
  parseCookies,
  sanitizeReturnTo,
  verifyGoogleIdToken,
  type GoogleJwks,
} from './auth.crypto.js';
import { AuthError } from './auth.errors.js';

function createSignedJwt(
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  kid = 'test-key-1',
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString(
    'base64url',
  );
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = Buffer.from(`${header}.${body}`, 'ascii');
  const signature = sign('RSA-SHA256', signingInput, privateKey).toString('base64url');
  return `${header}.${body}.${signature}`;
}

describe('auth.crypto', () => {
  it('generates distinct PKCE verifiers and valid base64url S256 challenges', () => {
    const first = generatePkcePair();
    const second = generatePkcePair();
    assert.notEqual(first.codeVerifier, second.codeVerifier);
    assert.match(first.codeVerifier, /^[A-Za-z0-9_-]{43,}$/);
    assert.match(first.codeChallenge, /^[A-Za-z0-9_-]{43}$/);
  });

  it('sanitizes returnTo paths and blocks open redirects', () => {
    assert.equal(sanitizeReturnTo('/workspace'), '/workspace');
    assert.equal(sanitizeReturnTo('/workspace/connected/settings'), '/workspace/connected/settings');
    assert.equal(sanitizeReturnTo('/workspace?tab=overview#top'), '/workspace?tab=overview#top');
    assert.equal(sanitizeReturnTo('//evil.example/phish'), '/workspace');
    assert.equal(sanitizeReturnTo('https://evil.example/phish'), '/workspace');
    assert.equal(sanitizeReturnTo('/\\evil.example'), '/workspace');
    assert.equal(sanitizeReturnTo('/signin'), '/workspace');
    assert.equal(sanitizeReturnTo('/signin?error=x'), '/workspace');
    assert.equal(sanitizeReturnTo('/workspace\r\nSet-Cookie: evil=1'), '/workspace');
    assert.equal(sanitizeReturnTo(undefined), '/workspace');
  });

  it('parses and formats cookies securely', () => {
    const parsed = parseCookies('a=1; y_session=abc%2Bdef; empty=');
    assert.equal(parsed['a'], '1');
    assert.equal(parsed['y_session'], 'abc+def');

    const header = formatSetCookie('y_session', 'secret-token', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 3600,
    });
    assert.ok(header.includes('y_session=secret-token'));
    assert.ok(header.includes('HttpOnly'));
    assert.ok(header.includes('Secure'));
    assert.ok(header.includes('SameSite=Lax'));
    assert.ok(header.includes('Path=/'));
    assert.ok(header.includes('Max-Age=3600'));

    const cleared = formatSetCookie('y_session', '', { maxAge: 0, sameSite: 'none', secure: true });
    assert.ok(cleared.includes('Max-Age=0'));
    assert.ok(cleared.includes('Expires=Thu, 01 Jan 1970 00:00:00 GMT'));
    assert.ok(cleared.includes('SameSite=None'));
  });

  it('verifies a valid RS256 Google ID token and rejects tampered or invalid claims', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = publicKey.export({ format: 'jwk' });
    const jwks: GoogleJwks = {
      keys: [{ ...jwk, kid: 'test-key-1', alg: 'RS256', use: 'sig' }],
    };

    const nowSeconds = 1_700_000_000;
    const basePayload = {
      iss: 'https://accounts.google.com',
      aud: 'client-id.apps.googleusercontent.com',
      sub: 'google-sub-123',
      email: 'Engineer@Example.COM',
      email_verified: true,
      name: 'Ada Lovelace',
      picture: 'https://lh3.googleusercontent.com/avatar.png',
      nonce: 'expected-nonce-123',
      iat: nowSeconds - 10,
      exp: nowSeconds + 3600,
    };

    const validJwt = createSignedJwt(basePayload, privateKey);
    const claims = verifyGoogleIdToken(validJwt, jwks, {
      clientId: 'client-id.apps.googleusercontent.com',
      nonce: 'expected-nonce-123',
      nowSeconds,
    });
    assert.equal(claims.sub, 'google-sub-123');
    assert.equal(claims.email, 'engineer@example.com');
    assert.equal(claims.emailVerified, true);
    assert.equal(claims.name, 'Ada Lovelace');

    // Wrong nonce
    assert.throws(
      () =>
        verifyGoogleIdToken(validJwt, jwks, {
          clientId: 'client-id.apps.googleusercontent.com',
          nonce: 'wrong-nonce',
          nowSeconds,
        }),
      (err: unknown) => err instanceof AuthError && err.category === 'invalid_token',
    );

    // Wrong audience
    assert.throws(
      () =>
        verifyGoogleIdToken(validJwt, jwks, {
          clientId: 'other-client-id',
          nonce: 'expected-nonce-123',
          nowSeconds,
        }),
      (err: unknown) => err instanceof AuthError && err.category === 'invalid_token',
    );

    // Expired
    assert.throws(
      () =>
        verifyGoogleIdToken(validJwt, jwks, {
          clientId: 'client-id.apps.googleusercontent.com',
          nonce: 'expected-nonce-123',
          nowSeconds: nowSeconds + 4000,
        }),
      (err: unknown) => err instanceof AuthError && err.category === 'invalid_token',
    );

    // Unverified email
    const unverifiedJwt = createSignedJwt({ ...basePayload, email_verified: false }, privateKey);
    assert.throws(
      () =>
        verifyGoogleIdToken(unverifiedJwt, jwks, {
          clientId: 'client-id.apps.googleusercontent.com',
          nonce: 'expected-nonce-123',
          nowSeconds,
        }),
      (err: unknown) => err instanceof AuthError && err.category === 'unverified_email',
    );

    // Invalid issuer
    const wrongIssuerJwt = createSignedJwt({ ...basePayload, iss: 'https://evil.example' }, privateKey);
    assert.throws(
      () =>
        verifyGoogleIdToken(wrongIssuerJwt, jwks, {
          clientId: 'client-id.apps.googleusercontent.com',
          nonce: 'expected-nonce-123',
          nowSeconds,
        }),
      (err: unknown) => err instanceof AuthError && err.category === 'invalid_token',
    );

    // Tampered signature (flip a byte in the middle of the signature so real bits change)
    const [h, p, s] = validJwt.split('.');
    const sigBytes = Buffer.from(s, 'base64url');
    sigBytes[Math.floor(sigBytes.length / 2)] ^= 0xff;
    const tampered = `${h}.${p}.${sigBytes.toString('base64url')}`;
    assert.throws(
      () =>
        verifyGoogleIdToken(tampered, jwks, {
          clientId: 'client-id.apps.googleusercontent.com',
          nonce: 'expected-nonce-123',
          nowSeconds,
        }),
      (err: unknown) => err instanceof AuthError && err.category === 'invalid_token',
    );
  });
});
