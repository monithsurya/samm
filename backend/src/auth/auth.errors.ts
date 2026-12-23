export type AuthErrorCategory =
  | 'configuration'
  | 'oauth_not_configured'
  | 'oauth_denied'
  | 'invalid_state'
  | 'oauth_exchange_failed'
  | 'invalid_token'
  | 'unverified_email'
  | 'account_suspended'
  | 'unauthorized'
  | 'csrf_rejected'
  | 'database';

export class AuthError extends Error {
  readonly category: AuthErrorCategory;

  constructor(category: AuthErrorCategory, message?: string) {
    super(message ?? category);
    this.category = category;
    this.name = 'AuthError';
  }
}
