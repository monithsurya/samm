import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';
import { AuthError } from './auth.errors.js';

export type SameSitePolicy = 'lax' | 'strict' | 'none';

export interface CookieOptions {
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: SameSitePolicy;
  path?: string;
  maxAge?: number;
  domain?: string;
}

export interface GoogleJwk extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
  kty?: string;
}

export interface GoogleJwks {
  keys: GoogleJwk[];
}

export interface VerifiedIdTokenClaims {
  iss: string;
  aud: string;
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
  nonce: string | null;
  exp: number;
  iat: number;
}

const VALID_GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const MAX_COOKIE_HEADER_LENGTH = 16_384;
const MAX_RETURN_TO_LENGTH = 512;
const CLOCK_SKEW_SECONDS = 60;

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = generateOpaqueToken(32);
  const codeChallenge = createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function timingSafeEqualStrings(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(left, 'utf8').digest();
  const rightDigest = createHash('sha256').update(right, 'utf8').digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

/**
 * Ensures post-login redirects stay strictly within relative application paths,
 * blocking protocol-relative URLs, external origins, backslashes, and control characters.
 */
export function sanitizeReturnTo(raw: unknown, fallback = '/workspace'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_RETURN_TO_LENGTH ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, 'http://y.local');
    if (parsed.origin !== 'http://y.local') return fallback;
    // Prevent looping back to sign-in after signing in.
    if (parsed.pathname === '/signin' || parsed.pathname.startsWith('/signin/')) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader || cookieHeader.length > MAX_COOKIE_HEADER_LENGTH) {
    return result;
  }

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    if (!key) continue;
    const rawValue = part.slice(eqIndex + 1).trim();
    try {
      result[key] = decodeURIComponent(rawValue);
    } catch {
      result[key] = rawValue;
    }
  }
  return result;
}

export function formatSetCookie(name: string, value: string, options: CookieOptions = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path ?? '/'}`);
  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
    if (options.maxAge <= 0) {
      parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    }
  }
  if (options.domain) {
    parts.push(`Domain=${options.domain}`);
  }
  if (options.httpOnly !== false) {
    parts.push('HttpOnly');
  }
  if (options.secure) {
    parts.push('Secure');
  }
  const sameSite = options.sameSite ?? 'lax';
  parts.push(`SameSite=${sameSite.charAt(0).toUpperCase()}${sameSite.slice(1)}`);
  return parts.join('; ');
}

function decodeBase64UrlJson<T>(segment: string): T {
  const decoded = Buffer.from(segment, 'base64url').toString('utf8');
  return JSON.parse(decoded) as T;
}

export function extractJwtHeader(jwt: string): { alg?: string; kid?: string; typ?: string } {
  const segments = jwt.split('.');
  if (segments.length !== 3 || !segments[0]) {
    throw new AuthError('invalid_token');
  }
  try {
    return decodeBase64UrlJson<{ alg?: string; kid?: string; typ?: string }>(segments[0]);
  } catch {
    throw new AuthError('invalid_token');
  }
}

export function verifyGoogleIdToken(
  jwt: string,
  jwks: GoogleJwks,
  expected: {
    clientId: string;
    nonce: string;
    nowSeconds?: number;
  },
): VerifiedIdTokenClaims {
  const segments = jwt.split('.');
  if (segments.length !== 3 || !segments[0] || !segments[1] || !segments[2]) {
    throw new AuthError('invalid_token');
  }

  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(segments[0]);
    payload = decodeBase64UrlJson<Record<string, unknown>>(segments[1]);
  } catch {
    throw new AuthError('invalid_token');
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new AuthError('invalid_token');
  }

  const jwk = jwks.keys.find(
    (key) => key.kid === header.kid && key.kty === 'RSA' && (!key.use || key.use === 'sig'),
  );
  if (!jwk) {
    throw new AuthError('invalid_token');
  }

  const signingInput = Buffer.from(`${segments[0]}.${segments[1]}`, 'ascii');
  const signature = Buffer.from(segments[2], 'base64url');
  let signatureValid = false;
  try {
    const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
    signatureValid = verify('RSA-SHA256', signingInput, publicKey, signature);
  } catch {
    throw new AuthError('invalid_token');
  }

  if (!signatureValid) {
    throw new AuthError('invalid_token');
  }

  const iss = typeof payload['iss'] === 'string' ? payload['iss'] : '';
  if (!VALID_GOOGLE_ISSUERS.has(iss)) {
    throw new AuthError('invalid_token');
  }

  const aud = payload['aud'];
  const audMatches =
    aud === expected.clientId ||
    (Array.isArray(aud) && aud.includes(expected.clientId) && payload['azp'] === expected.clientId);
  if (!audMatches) {
    throw new AuthError('invalid_token');
  }

  const nowSeconds = expected.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = typeof payload['exp'] === 'number' ? payload['exp'] : NaN;
  const iat = typeof payload['iat'] === 'number' ? payload['iat'] : NaN;
  if (!Number.isFinite(exp) || exp <= nowSeconds - CLOCK_SKEW_SECONDS) {
    throw new AuthError('invalid_token');
  }
  if (!Number.isFinite(iat) || iat > nowSeconds + CLOCK_SKEW_SECONDS) {
    throw new AuthError('invalid_token');
  }

  const nonce = typeof payload['nonce'] === 'string' ? payload['nonce'] : null;
  if (!nonce || !timingSafeEqualStrings(nonce, expected.nonce)) {
    throw new AuthError('invalid_token');
  }

  const sub = typeof payload['sub'] === 'string' ? payload['sub'].trim() : '';
  const email = typeof payload['email'] === 'string' ? payload['email'].trim().toLowerCase() : '';
  const emailVerified = payload['email_verified'] === true;

  if (!sub || !email) {
    throw new AuthError('invalid_token');
  }
  if (!emailVerified) {
    throw new AuthError('unverified_email');
  }

  const rawName = typeof payload['name'] === 'string' ? payload['name'].trim() : '';
  const rawPicture = typeof payload['picture'] === 'string' ? payload['picture'].trim() : '';
  const safePicture = rawPicture && rawPicture.startsWith('https://') ? rawPicture.slice(0, 1024) : null;

  return {
    iss,
    aud: expected.clientId,
    sub,
    email,
    emailVerified,
    name: rawName ? rawName.slice(0, 200) : null,
    picture: safePicture,
    nonce,
    exp,
    iat,
  };
}

export function sanitizeUserAgent(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned ? cleaned.slice(0, 512) : null;
}

export function sanitizeIpAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const first = raw.split(',')[0]?.trim() ?? '';
  return first ? first.slice(0, 64) : null;
}
