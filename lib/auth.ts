export interface AuthUser {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  avatarUrl: string | null;
  provider: string;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AuthSessionResponse {
  user: AuthUser;
  session: {
    expiresAt: string;
  };
}

export interface AuthStatusResponse {
  googleConfigured: boolean;
  provider: "google";
}

const DEFAULT_API_URL = "http://localhost:3001";

export function getApiBaseUrl(): string {
  const raw = process.env.NEXT_PUBLIC_API_URL?.trim();
  const base = raw && raw.length > 0 ? raw : DEFAULT_API_URL;
  return base.replace(/\/+$/, "");
}

export function sanitizeReturnTo(raw: string | null | undefined, fallback = "/workspace"): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return fallback;
  }
  if (trimmed === "/signin" || trimmed.startsWith("/signin/") || trimmed.startsWith("/signin?")) {
    return fallback;
  }
  return trimmed;
}

export function buildGoogleSignInUrl(returnTo?: string): string {
  const safeReturnTo = sanitizeReturnTo(returnTo, "/workspace");
  const url = new URL("/auth/google", `${getApiBaseUrl()}/`);
  url.searchParams.set("returnTo", safeReturnTo);
  return url.toString();
}

export async function fetchAuthStatus(signal?: AbortSignal): Promise<AuthStatusResponse | null> {
  try {
    const response = await fetch(`${getApiBaseUrl()}/auth/status`, {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      signal,
    });
    if (!response.ok) return null;
    return (await response.json()) as AuthStatusResponse;
  } catch {
    return null;
  }
}

export async function fetchCurrentSession(signal?: AbortSignal): Promise<AuthSessionResponse | null> {
  const response = await fetch(`${getApiBaseUrl()}/auth/me`, {
    method: "GET",
    credentials: "include",
    cache: "no-store",
    signal,
  });

  if (response.status === 401) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`session_check_failed_${response.status}`);
  }
  return (await response.json()) as AuthSessionResponse;
}

export async function logoutSession(): Promise<void> {
  const response = await fetch(`${getApiBaseUrl()}/auth/logout`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`logout_failed_${response.status}`);
  }
}

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  oauth_not_configured: "Google sign-in is not configured on the server yet. Add your Google OAuth credentials to enable it.",
  oauth_denied: "Sign-in was canceled before access was granted. You can try again whenever you are ready.",
  invalid_state: "Your sign-in session expired or could not be verified. Please try again.",
  oauth_exchange_failed: "We could not complete sign-in with Google right now. Please try again in a moment.",
  invalid_token: "The sign-in response from Google could not be verified. Please try again.",
  unverified_email: "Please use a Google account with a verified email address.",
  account_suspended: "This account is currently unable to sign in. Please contact support.",
  database: "Authentication is temporarily unavailable. Please try again shortly.",
  unauthorized: "Please sign in to continue.",
  session_expired: "Your session has expired. Please sign in again.",
};

export function getAuthErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  return AUTH_ERROR_MESSAGES[code] ?? "We could not sign you in. Please try again.";
}
