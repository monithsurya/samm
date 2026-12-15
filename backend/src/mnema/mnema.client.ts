const MNEMA_API_BASE_URL = 'https://api.theboringpeople.in';
const IDENTITY_PATH = '/api/public/v1/me';

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 250;
const MAX_RETRY_DELAY_MS = 5_000;
const RETRYABLE_SERVER_STATUSES = new Set([500, 502, 503, 504]);

export type MnemaApiErrorKind =
  | 'configuration'
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'server_error'
  | 'timeout'
  | 'network_error'
  | 'invalid_response'
  | 'upstream_error';

export class MnemaApiError extends Error {
  readonly kind: MnemaApiErrorKind;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(
    kind: MnemaApiErrorKind,
    message: string,
    options: { status?: number; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = 'MnemaApiError';
    this.kind = kind;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
  }
}

type FetchFunction = typeof fetch;

export interface MnemaHttpClientOptions {
  fetchImpl?: FetchFunction;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseMs?: number;
  maxRetryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (!value) return undefined;

  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1_000);
  }

  const date = Date.parse(value);
  if (!Number.isFinite(date)) return undefined;
  return Math.max(0, date - now);
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError')
  );
}

function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError;
}

export class MnemaHttpClient {
  private readonly fetchImpl: FetchFunction;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly retryBaseMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(options: MnemaHttpClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryBaseMs = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? MAX_RETRY_DELAY_MS;
    this.sleep =
      options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  /** Returns the identity payload as opaque JSON; no undocumented fields are assumed. */
  async getMe(options: { maxAttempts?: number } = {}): Promise<unknown> {
    const apiKey = process.env['MNEMA_API_KEY']?.trim();
    if (!apiKey) {
      throw new MnemaApiError(
        'configuration',
        'Mnema API key is not configured.',
      );
    }

    const maxAttempts = Math.max(
      1,
      Math.min(
        Math.floor(options.maxAttempts ?? this.maxAttempts),
        this.maxAttempts,
      ),
    );
    return this.getJson(`${MNEMA_API_BASE_URL}${IDENTITY_PATH}`, apiKey, maxAttempts);
  }

  private async getJson(
    url: string,
    apiKey: string,
    maxAttempts: number,
  ): Promise<unknown> {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let response: Response;

      try {
        response = await this.fetchImpl(url, {
          method: 'GET',
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${apiKey}`,
          },
          signal: AbortSignal.timeout(this.timeoutMs),
          // Do not forward credentials through an HTTP redirect.
          redirect: 'manual',
        });
      } catch (error) {
        if (isTimeoutError(error)) {
          throw new MnemaApiError('timeout', 'Mnema request timed out.');
        }

        if (isNetworkError(error) && attempt < maxAttempts) {
          await this.sleep(this.backoffDelay(attempt));
          continue;
        }

        throw new MnemaApiError(
          'network_error',
          'Mnema request failed before a response was received.',
        );
      }

      if (response.status === 401) {
        throw new MnemaApiError('unauthorized', 'Mnema rejected the API key.', {
          status: response.status,
        });
      }
      if (response.status === 403) {
        throw new MnemaApiError(
          'forbidden',
          'The Mnema API key lacks permission for this request.',
          { status: response.status },
        );
      }

      const isRateLimited = response.status === 429;
      const isServerError = response.status >= 500 && response.status <= 599;
      if (isRateLimited || isServerError) {
        const kind: MnemaApiErrorKind =
          isRateLimited ? 'rate_limited' : 'server_error';
        const retryAfterMs = parseRetryAfter(
          response.headers.get('retry-after'),
          this.now(),
        );
        const retryable =
          isRateLimited || RETRYABLE_SERVER_STATUSES.has(response.status);

        if (retryable && attempt < maxAttempts) {
          const delay = retryAfterMs ?? this.backoffDelay(attempt);
          // If the server asks us to wait longer than our bounded retry window,
          // stop instead of retrying earlier than requested.
          if (delay <= this.maxRetryDelayMs) {
            await this.sleep(delay);
            continue;
          }
        }

        throw new MnemaApiError(
          kind,
          response.status === 429
            ? 'Mnema rate limit reached.'
            : 'Mnema returned a transient server error.',
          { status: response.status, retryAfterMs },
        );
      }

      if (!response.ok) {
        throw new MnemaApiError(
          'upstream_error',
          'Mnema returned an unsuccessful response.',
          { status: response.status },
        );
      }

      try {
        return await response.json();
      } catch (error) {
        if (isTimeoutError(error)) {
          throw new MnemaApiError('timeout', 'Mnema request timed out.');
        }
        throw new MnemaApiError(
          'invalid_response',
          'Mnema returned a response that was not valid JSON.',
          { status: response.status },
        );
      }
    }

    throw new MnemaApiError('server_error', 'Mnema request attempts were exhausted.');
  }

  private backoffDelay(attempt: number): number {
    return Math.min(
      this.retryBaseMs * 2 ** (attempt - 1),
      this.maxRetryDelayMs,
    );
  }
}
