import { AuthError } from './auth.errors.js';
import {
  extractJwtHeader,
  verifyGoogleIdToken,
  type GoogleJwks,
  type VerifiedIdTokenClaims,
} from './auth.crypto.js';
import type { GoogleOAuthConfig } from './auth.config.js';

export const GOOGLE_AUTHORIZATION_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const GOOGLE_OAUTH_SCOPES = 'openid email profile';

interface TokenExchangeResponse {
  id_token?: unknown;
  scope?: unknown;
  token_type?: unknown;
}

interface JwksCache {
  jwks: GoogleJwks;
  expiresAtMs: number;
}

function parseMaxAgeMs(cacheControlHeader: string | null): number {
  if (!cacheControlHeader) return 60 * 60 * 1000;
  const match = /max-age=(\d+)/i.exec(cacheControlHeader);
  if (!match) return 60 * 60 * 1000;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds < 60) return 60 * 1000;
  return Math.min(seconds * 1000, 24 * 60 * 60 * 1000);
}

export interface GoogleOAuthClientLike {
  buildAuthorizationUrl(params: {
    config: GoogleOAuthConfig;
    state: string;
    nonce: string;
    codeChallenge: string;
  }): string;
  exchangeCodeAndVerify(params: {
    config: GoogleOAuthConfig;
    code: string;
    codeVerifier: string;
    nonce: string;
  }): Promise<{ claims: VerifiedIdTokenClaims; scope: string | null }>;
}

export class GoogleOAuthClient implements GoogleOAuthClientLike {
  private jwksCache: JwksCache | null = null;

  buildAuthorizationUrl(params: {
    config: GoogleOAuthConfig;
    state: string;
    nonce: string;
    codeChallenge: string;
  }): string {
    const url = new URL(GOOGLE_AUTHORIZATION_URL);
    url.searchParams.set('client_id', params.config.clientId);
    url.searchParams.set('redirect_uri', params.config.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', GOOGLE_OAUTH_SCOPES);
    url.searchParams.set('state', params.state);
    url.searchParams.set('nonce', params.nonce);
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('access_type', 'online');
    url.searchParams.set('prompt', 'select_account');
    return url.toString();
  }

  async exchangeCodeAndVerify(params: {
    config: GoogleOAuthConfig;
    code: string;
    codeVerifier: string;
    nonce: string;
  }): Promise<{ claims: VerifiedIdTokenClaims; scope: string | null }> {
    const body = new URLSearchParams({
      code: params.code,
      client_id: params.config.clientId,
      client_secret: params.config.clientSecret,
      redirect_uri: params.config.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: params.codeVerifier,
    });

    let response: Response;
    try {
      response = await fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new AuthError('oauth_exchange_failed');
    }

    if (!response.ok) {
      throw new AuthError('oauth_exchange_failed');
    }

    let tokenData: TokenExchangeResponse;
    try {
      tokenData = (await response.json()) as TokenExchangeResponse;
    } catch {
      throw new AuthError('oauth_exchange_failed');
    }

    const idToken = typeof tokenData.id_token === 'string' ? tokenData.id_token : '';
    if (!idToken) {
      throw new AuthError('invalid_token');
    }

    const header = extractJwtHeader(idToken);
    let jwks = await this.getJwks(false);
    if (!header.kid || !jwks.keys.some((key) => key.kid === header.kid)) {
      jwks = await this.getJwks(true);
    }

    const claims = verifyGoogleIdToken(idToken, jwks, {
      clientId: params.config.clientId,
      nonce: params.nonce,
    });

    const scope = typeof tokenData.scope === 'string' ? tokenData.scope.slice(0, 512) : null;
    return { claims, scope };
  }

  private async getJwks(forceRefresh: boolean): Promise<GoogleJwks> {
    const nowMs = Date.now();
    if (!forceRefresh && this.jwksCache && this.jwksCache.expiresAtMs > nowMs) {
      return this.jwksCache.jwks;
    }

    let response: Response;
    try {
      response = await fetch(GOOGLE_JWKS_URL, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      throw new AuthError('oauth_exchange_failed');
    }

    if (!response.ok) {
      throw new AuthError('oauth_exchange_failed');
    }

    let jwks: GoogleJwks;
    try {
      jwks = (await response.json()) as GoogleJwks;
    } catch {
      throw new AuthError('invalid_token');
    }

    if (!Array.isArray(jwks.keys) || jwks.keys.length === 0) {
      throw new AuthError('invalid_token');
    }

    this.jwksCache = {
      jwks,
      expiresAtMs: nowMs + parseMaxAgeMs(response.headers.get('cache-control')),
    };
    return jwks;
  }
}
