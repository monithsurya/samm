import { ExplanationIntegrationError } from './explanation.errors.js';
import type {
  LlmProviderDescriptor,
  LlmReasoningProvider,
  LlmReasoningRequest,
  LlmReasoningResult,
} from './explanation.provider.js';
import type { ReasoningEffort } from './explanation.types.js';

const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const DEFAULT_GROQ_TIMEOUT_MS = 30_000;
const MIN_GROQ_TIMEOUT_MS = 1_000;
const MAX_GROQ_TIMEOUT_MS = 120_000;
const DEFAULT_REASONING_EFFORT: ReasoningEffort = 'medium';
const MAX_TRANSIENT_ATTEMPTS = 2;

const EFFORT_MAP = new Map<string, ReasoningEffort>([
  ['low', 'low'],
  ['medium', 'medium'],
  ['high', 'high'],
]);

type FetchFunction = typeof fetch;

export interface GroqProviderOptions {
  fetchImpl?: FetchFunction;
  env?: NodeJS.ProcessEnv;
}

interface GroqResolvedConfig {
  apiKey: string | null;
  model: string;
  baseUrl: string;
  timeoutMs: number;
  reasoningEffort: ReasoningEffort;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1_000, 300_000);
    }
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    const delta = timestamp - Date.now();
    if (delta > 0) return Math.min(delta, 300_000);
  }
  return undefined;
}

function integerOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export class GroqReasoningProvider implements LlmReasoningProvider {
  private readonly fetchImpl: FetchFunction;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: GroqProviderOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.env = options.env ?? process.env;
  }

  describe(): LlmProviderDescriptor {
    const config = this.readConfig();
    return {
      provider: 'groq',
      model: config.model,
      reasoningEffort: config.reasoningEffort,
      configured: config.apiKey !== null,
    };
  }

  async generateStructuredExplanation(request: LlmReasoningRequest): Promise<LlmReasoningResult> {
    const config = this.readConfig();
    if (!config.apiKey) {
      throw new ExplanationIntegrationError('llm_provider_not_configured');
    }

    const effort = request.reasoningEffort ?? config.reasoningEffort;
    const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const body = JSON.stringify({
      model: config.model,
      messages: request.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
      reasoning_effort: effort,
      response_format: {
        type: 'json_schema',
        json_schema: request.jsonSchema,
      },
    });

    for (let attempt = 1; attempt <= MAX_TRANSIENT_ATTEMPTS; attempt += 1) {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), config.timeoutMs);

      try {
        const response = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json',
          },
          body,
          signal: controller.signal,
        });

        if (response.status === 401 || response.status === 403) {
          throw new ExplanationIntegrationError('llm_provider_auth_failed');
        }
        if (response.status === 429) {
          const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
          throw new ExplanationIntegrationError('llm_provider_rate_limited', retryAfterMs);
        }
        if (response.status >= 500) {
          if (attempt < MAX_TRANSIENT_ATTEMPTS) continue;
          throw new ExplanationIntegrationError('llm_provider_unavailable');
        }
        if (!response.ok) {
          throw new ExplanationIntegrationError('llm_invalid_response');
        }

        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          throw new ExplanationIntegrationError('llm_invalid_response');
        }

        const parsed = this.extractStructuredContent(payload);
        return {
          provider: 'groq',
          model: config.model,
          reasoningEffort: effort,
          parsedJson: parsed.contentJson,
          usage: parsed.usage,
        };
      } catch (error) {
        if (error instanceof ExplanationIntegrationError) throw error;
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          if (attempt < MAX_TRANSIENT_ATTEMPTS) continue;
          throw new ExplanationIntegrationError('llm_provider_timeout');
        }
        if (attempt < MAX_TRANSIENT_ATTEMPTS) continue;
        throw new ExplanationIntegrationError('llm_provider_unavailable');
      } finally {
        clearTimeout(timeoutHandle);
      }
    }

    throw new ExplanationIntegrationError('llm_provider_unavailable');
  }

  private extractStructuredContent(payload: unknown): {
    contentJson: unknown;
    usage: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null };
  } {
    if (!isRecord(payload)) {
      throw new ExplanationIntegrationError('llm_invalid_response');
    }
    const choices = payload['choices'];
    if (!Array.isArray(choices) || choices.length === 0 || !isRecord(choices[0])) {
      throw new ExplanationIntegrationError('llm_invalid_response');
    }
    const message = choices[0]['message'];
    if (!isRecord(message) || typeof message['content'] !== 'string') {
      throw new ExplanationIntegrationError('llm_invalid_response');
    }

    let contentJson: unknown;
    try {
      contentJson = JSON.parse(message['content']);
    } catch {
      throw new ExplanationIntegrationError('llm_invalid_response');
    }

    const usageObj = isRecord(payload['usage']) ? payload['usage'] : null;
    return {
      contentJson,
      usage: {
        promptTokens: usageObj ? integerOrNull(usageObj['prompt_tokens']) : null,
        completionTokens: usageObj ? integerOrNull(usageObj['completion_tokens']) : null,
        totalTokens: usageObj ? integerOrNull(usageObj['total_tokens']) : null,
      },
    };
  }

  private readConfig(): GroqResolvedConfig {
    const rawKey = this.env['GROQ_API_KEY']?.trim();
    const apiKey = rawKey && rawKey.length > 0 ? rawKey : null;

    const rawModel = this.env['GROQ_MODEL']?.trim();
    const model = rawModel && rawModel.length > 0 ? rawModel : DEFAULT_GROQ_MODEL;

    const rawBaseUrl = this.env['GROQ_API_BASE_URL']?.trim();
    const baseUrl = rawBaseUrl && /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/.*)?$/.test(rawBaseUrl)
      ? rawBaseUrl
      : DEFAULT_GROQ_BASE_URL;

    const rawTimeout = this.env['GROQ_TIMEOUT_MS']?.trim();
    const parsedTimeout = rawTimeout && /^\d+$/.test(rawTimeout) ? Number(rawTimeout) : DEFAULT_GROQ_TIMEOUT_MS;
    const timeoutMs = Number.isSafeInteger(parsedTimeout)
      ? Math.max(MIN_GROQ_TIMEOUT_MS, Math.min(MAX_GROQ_TIMEOUT_MS, parsedTimeout))
      : DEFAULT_GROQ_TIMEOUT_MS;

    const rawEffort = this.env['GROQ_REASONING_EFFORT']?.trim().toLowerCase();
    const reasoningEffort = (rawEffort ? EFFORT_MAP.get(rawEffort) : undefined) ?? DEFAULT_REASONING_EFFORT;

    return {
      apiKey,
      model,
      baseUrl,
      timeoutMs,
      reasoningEffort,
    };
  }
}
