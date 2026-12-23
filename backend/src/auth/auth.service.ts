import type { AuthConfiguration } from './auth.config.js';
import {
  formatSetCookie,
  generateOpaqueToken,
  generatePkcePair,
  parseCookies,
  sanitizeIpAddress,
  sanitizeReturnTo,
  sanitizeUserAgent,
  sha256Hex,
} from './auth.crypto.js';
import { AuthError, type AuthErrorCategory } from './auth.errors.js';
import type { GoogleOAuthClientLike } from './auth.google.client.js';
import type { AuthPersistenceLike, PublicUserRecord } from './auth.persistence.js';

export interface AuthenticatedContext {
  user: PublicUserRecord;
  session: {
    id: string;
    expiresAt: Date;
  };
}

export interface AuthStatusResponse {
  googleConfigured: boolean;
  provider: 'google';
}

export interface StartGoogleAuthResult {
  authorizationUrl: string;
  setCookies: string[];
}

export interface GoogleCallbackResult {
  redirectUrl: string;
  setCookies: string[];
  user: PublicUserRecord;
}

const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export class AuthService {
  private readonly config: AuthConfiguration;
  private readonly googleClient: GoogleOAuthClientLike;
  private readonly persistence: AuthPersistenceLike;

  constructor(
    config: AuthConfiguration,
    googleClient: GoogleOAuthClientLike,
    persistence: AuthPersistenceLike,
  ) {
    this.config = config;
    this.googleClient = googleClient;
    this.persistence = persistence;
  }

  getStatus(): AuthStatusResponse {
    return {
      googleConfigured: this.config.isGoogleConfigured(),
      provider: 'google',
    };
  }

  async startGoogleAuth(returnTo?: string): Promise<StartGoogleAuthResult> {
    const oauthConfig = this.config.getGoogleOAuthConfig();
    const cookieConfig = this.config.getSessionCookieConfig();
    const now = new Date();
    const state = generateOpaqueToken(32);
    const browserBindingToken = generateOpaqueToken(32);
    const nonce = generateOpaqueToken(24);
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const redirectPath = sanitizeReturnTo(returnTo, '/workspace');

    await this.persistence.createOAuthState({
      provider: 'google',
      stateHash: sha256Hex(state),
      browserBindingHash: sha256Hex(browserBindingToken),
      codeVerifier,
      nonce,
      redirectPath,
      expiresAt: new Date(now.getTime() + cookieConfig.oauthStateTtlSeconds * 1000),
    });

    const authorizationUrl = this.googleClient.buildAuthorizationUrl({
      config: oauthConfig,
      state,
      nonce,
      codeChallenge,
    });

    const bindingCookie = formatSetCookie(cookieConfig.oauthStateCookieName, browserBindingToken, {
      httpOnly: true,
      secure: cookieConfig.secure,
      sameSite: 'lax',
      path: '/auth/google/callback',
      maxAge: cookieConfig.oauthStateTtlSeconds,
      domain: cookieConfig.domain,
    });

    return {
      authorizationUrl,
      setCookies: [bindingCookie],
    };
  }

  async handleGoogleCallback(input: {
    code?: string;
    state?: string;
    error?: string;
    cookieHeader?: string;
    userAgent?: string;
    ipAddress?: string;
  }): Promise<GoogleCallbackResult> {
    const oauthConfig = this.config.getGoogleOAuthConfig();
    const cookieConfig = this.config.getSessionCookieConfig();
    const cookies = parseCookies(input.cookieHeader);
    const browserBindingToken = cookies[cookieConfig.oauthStateCookieName];
    const now = new Date();

    if (input.error) {
      if (input.error === 'access_denied') {
        throw new AuthError('oauth_denied');
      }
      throw new AuthError('oauth_exchange_failed');
    }

    if (!input.state || !input.code || !browserBindingToken) {
      throw new AuthError('invalid_state');
    }

    const oauthState = await this.persistence.consumeOAuthState({
      provider: 'google',
      stateHash: sha256Hex(input.state),
      browserBindingHash: sha256Hex(browserBindingToken),
      now,
    });

    const { claims, scope } = await this.googleClient.exchangeCodeAndVerify({
      config: oauthConfig,
      code: input.code,
      codeVerifier: oauthState.codeVerifier,
      nonce: oauthState.nonce,
    });

    const user = await this.persistence.upsertGoogleUser({
      providerAccountId: claims.sub,
      email: claims.email,
      emailVerified: claims.emailVerified,
      name: claims.name,
      avatarUrl: claims.picture,
      scope,
      now,
    });

    const rawSessionToken = generateOpaqueToken(32);
    const expiresAt = new Date(now.getTime() + cookieConfig.ttlSeconds * 1000);
    await this.persistence.createSession({
      userId: user.id,
      tokenHash: sha256Hex(rawSessionToken),
      expiresAt,
      userAgent: sanitizeUserAgent(input.userAgent),
      ipAddress: sanitizeIpAddress(input.ipAddress),
      now,
    });

    const sessionCookie = formatSetCookie(cookieConfig.sessionCookieName, rawSessionToken, {
      httpOnly: true,
      secure: cookieConfig.secure,
      sameSite: cookieConfig.sameSite,
      path: '/',
      maxAge: cookieConfig.ttlSeconds,
      domain: cookieConfig.domain,
    });

    const clearStateCookie = this.buildClearOAuthStateCookie();
    const frontendUrl = this.config.getPrimaryFrontendUrl();
    const safePath = sanitizeReturnTo(oauthState.redirectPath, '/workspace');

    return {
      redirectUrl: new URL(safePath, frontendUrl).toString(),
      setCookies: [sessionCookie, clearStateCookie],
      user,
    };
  }

  async resolveSession(cookieHeader: string | undefined): Promise<AuthenticatedContext | null> {
    const cookieConfig = this.config.getSessionCookieConfig();
    const cookies = parseCookies(cookieHeader);
    const rawToken = cookies[cookieConfig.sessionCookieName];
    if (!rawToken || rawToken.length < 20 || rawToken.length > 256) {
      return null;
    }

    const now = new Date();
    const session = await this.persistence.findActiveSession(sha256Hex(rawToken), now);
    if (!session) {
      return null;
    }

    if (now.getTime() - session.lastSeenAt.getTime() > SESSION_TOUCH_INTERVAL_MS) {
      void this.persistence.touchSession(session.id, now);
    }

    return {
      user: session.user,
      session: {
        id: session.id,
        expiresAt: session.expiresAt,
      },
    };
  }

  async logout(cookieHeader: string | undefined): Promise<{ setCookies: string[] }> {
    const cookieConfig = this.config.getSessionCookieConfig();
    const cookies = parseCookies(cookieHeader);
    const rawToken = cookies[cookieConfig.sessionCookieName];
    if (rawToken && rawToken.length >= 20 && rawToken.length <= 256) {
      await this.persistence.revokeSession(sha256Hex(rawToken), new Date());
    }

    return {
      setCookies: [this.buildClearSessionCookie(), this.buildClearOAuthStateCookie()],
    };
  }

  verifyCsrfOrigin(originHeader: string | undefined, refererHeader: string | undefined): boolean {
    const allowedOrigins = this.config.getAllowedOrigins();
    if (allowedOrigins.length === 0) {
      return false;
    }

    if (originHeader) {
      try {
        return allowedOrigins.includes(new URL(originHeader).origin);
      } catch {
        return false;
      }
    }

    if (refererHeader) {
      try {
        return allowedOrigins.includes(new URL(refererHeader).origin);
      } catch {
        return false;
      }
    }

    // Non-browser clients without Origin/Referer cannot trigger cookie-CSRF via browsers.
    return true;
  }

  buildClearOAuthStateCookie(): string {
    const cookieConfig = this.config.getSessionCookieConfig();
    return formatSetCookie(cookieConfig.oauthStateCookieName, '', {
      httpOnly: true,
      secure: cookieConfig.secure,
      sameSite: 'lax',
      path: '/auth/google/callback',
      maxAge: 0,
      domain: cookieConfig.domain,
    });
  }

  buildClearSessionCookie(): string {
    const cookieConfig = this.config.getSessionCookieConfig();
    return formatSetCookie(cookieConfig.sessionCookieName, '', {
      httpOnly: true,
      secure: cookieConfig.secure,
      sameSite: cookieConfig.sameSite,
      path: '/',
      maxAge: 0,
      domain: cookieConfig.domain,
    });
  }

  buildSignInErrorRedirect(error: unknown): string {
    const category: AuthErrorCategory =
      error instanceof AuthError ? error.category : 'oauth_exchange_failed';
    const frontendUrl = this.config.getPrimaryFrontendUrl();
    const target = new URL('/signin', frontendUrl);
    target.searchParams.set('error', category);
    return target.toString();
  }
}
