import { AuthError } from './auth.errors.js';
import type { SameSitePolicy } from './auth.crypto.js';

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface SessionCookieConfig {
  sessionCookieName: string;
  oauthStateCookieName: string;
  ttlDays: number;
  ttlSeconds: number;
  oauthStateTtlSeconds: number;
  secure: boolean;
  sameSite: SameSitePolicy;
  domain?: string;
}

function normalizeOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function parseBooleanEnv(value: string | undefined): boolean | undefined {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return undefined;
}

function parseSameSite(value: string | undefined): SameSitePolicy {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'none' || normalized === 'strict' || normalized === 'lax') {
    return normalized;
  }
  return 'lax';
}

export function getAllowedFrontendOrigins(): string[] {
  const raw = process.env['FRONTEND_URL']?.trim();
  if (raw) {
    const origins = raw
      .split(',')
      .map((entry) => normalizeOrigin(entry))
      .filter((entry): entry is string => entry !== null);
    if (origins.length > 0) {
      return Array.from(new Set(origins));
    }
  }
  if (process.env['NODE_ENV'] === 'production') {
    return [];
  }
  return ['http://localhost:3000', 'http://127.0.0.1:3000'];
}

export class AuthConfiguration {
  getPrimaryFrontendUrl(): string {
    const origins = getAllowedFrontendOrigins();
    if (origins.length > 0) return origins[0];
    throw new AuthError('configuration', 'FRONTEND_URL is required in production.');
  }

  getAllowedOrigins(): string[] {
    return getAllowedFrontendOrigins();
  }

  isGoogleConfigured(): boolean {
    return this.tryGetGoogleOAuthConfig() !== null;
  }

  getGoogleOAuthConfig(): GoogleOAuthConfig {
    const config = this.tryGetGoogleOAuthConfig();
    if (!config) {
      throw new AuthError('oauth_not_configured');
    }
    return config;
  }

  getSessionCookieConfig(): SessionCookieConfig {
    const isProd = process.env['NODE_ENV'] === 'production';
    const configuredSameSite = parseSameSite(process.env['COOKIE_SAMESITE']);
    const explicitSecure = parseBooleanEnv(process.env['COOKIE_SECURE']);
    const redirectUri = process.env['GOOGLE_REDIRECT_URI']?.trim();
    const primaryFrontend = getAllowedFrontendOrigins()[0];

    const hasHttpsEndpoint =
      (redirectUri !== undefined && redirectUri.startsWith('https://')) ||
      (primaryFrontend !== undefined && primaryFrontend.startsWith('https://'));

    // SameSite=None requires Secure in all modern browsers.
    const secure =
      configuredSameSite === 'none'
        ? true
        : (explicitSecure ?? (isProd || hasHttpsEndpoint));

    const ttlRaw = Number(process.env['SESSION_TTL_DAYS'] ?? '14');
    const ttlDays =
      Number.isFinite(ttlRaw) && ttlRaw >= 1 && ttlRaw <= 90 ? Math.floor(ttlRaw) : 14;

    const configuredName = process.env['SESSION_COOKIE_NAME']?.trim();
    const sessionCookieName =
      configuredName && /^[A-Za-z0-9._-]+$/.test(configuredName) ? configuredName : 'y_session';

    const rawDomain = process.env['COOKIE_DOMAIN']?.trim();
    const domain = rawDomain ? rawDomain : undefined;

    return {
      sessionCookieName,
      oauthStateCookieName: 'y_oauth_state',
      ttlDays,
      ttlSeconds: ttlDays * 24 * 60 * 60,
      oauthStateTtlSeconds: 10 * 60,
      secure,
      sameSite: configuredSameSite,
      domain,
    };
  }

  private tryGetGoogleOAuthConfig(): GoogleOAuthConfig | null {
    const clientId = process.env['GOOGLE_CLIENT_ID']?.trim();
    const clientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim();
    const redirectUri = process.env['GOOGLE_REDIRECT_URI']?.trim();

    if (!clientId || !clientSecret || !redirectUri || !isValidHttpUrl(redirectUri)) {
      return null;
    }

    return { clientId, clientSecret, redirectUri };
  }
}
