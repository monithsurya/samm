import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ExplanationIntegrationError } from './explanation.errors.ts';
import { IMPACT_EXPLANATION_JSON_SCHEMA } from './explanation.schema.ts';
import { GroqReasoningProvider } from './groq.provider.ts';

describe('GroqReasoningProvider (mocked HTTP transport, zero live calls)', () => {
  it('reports unconfigured when GROQ_API_KEY is absent and fails cleanly without crashing startup', async () => {
    const provider = new GroqReasoningProvider({
      env: {},
      fetchImpl: async () => {
        throw new Error('fetch should not be called');
      },
    });
    const descriptor = provider.describe();
    assert.equal(descriptor.provider, 'groq');
    assert.equal(descriptor.model, 'openai/gpt-oss-120b');
    assert.equal(descriptor.reasoningEffort, 'medium');
    assert.equal(descriptor.configured, false);

    await assert.rejects(
      provider.generateStructuredExplanation({
        messages: [{ role: 'user', content: '{}' }],
        jsonSchema: { name: 'impact_explanation_v1', strict: true, schema: IMPACT_EXPLANATION_JSON_SCHEMA },
      }),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError && error.category === 'llm_provider_not_configured',
    );
  });

  it('sends structured output payload with reasoning_effort and parses JSON response without retaining reasoning text', async () => {
    let capturedUrl = '';
    let capturedAuth = '';
    let capturedBody: Record<string, unknown> = {};

    const provider = new GroqReasoningProvider({
      env: {
        GROQ_API_KEY: 'test-key-never-logged',
        GROQ_MODEL: 'openai/gpt-oss-120b',
        GROQ_REASONING_EFFORT: 'high',
        GROQ_TIMEOUT_MS: '15000',
      },
      fetchImpl: async (url, init) => {
        capturedUrl = String(url);
        const headers = init?.headers as Record<string, string>;
        capturedAuth = headers['Authorization'] ?? '';
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ ok: true }),
                  reasoning: 'private chain of thought must not be returned',
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    const result = await provider.generateStructuredExplanation({
      messages: [
        { role: 'system', content: 'system prompt' },
        { role: 'user', content: 'user payload' },
      ],
      jsonSchema: { name: 'impact_explanation_v1', strict: true, schema: IMPACT_EXPLANATION_JSON_SCHEMA },
    });

    assert.equal(capturedUrl, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(capturedAuth, 'Bearer test-key-never-logged');
    assert.equal(capturedBody['model'], 'openai/gpt-oss-120b');
    assert.equal(capturedBody['reasoning_effort'], 'high');
    assert.deepEqual(result.parsedJson, { ok: true });
    assert.equal(result.usage.totalTokens, 150);
  });

  it('fails immediately without retrying on 401/403 authentication errors or 429 rate limits', async () => {
    let authAttempts = 0;
    const authProvider = new GroqReasoningProvider({
      env: { GROQ_API_KEY: 'bad-key' },
      fetchImpl: async () => {
        authAttempts += 1;
        return new Response('unauthorized', { status: 401 });
      },
    });
    await assert.rejects(
      authProvider.generateStructuredExplanation({
        messages: [{ role: 'user', content: '{}' }],
        jsonSchema: { name: 'impact_explanation_v1', strict: true, schema: IMPACT_EXPLANATION_JSON_SCHEMA },
      }),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError && error.category === 'llm_provider_auth_failed',
    );
    assert.equal(authAttempts, 1);

    let rateAttempts = 0;
    const rateProvider = new GroqReasoningProvider({
      env: { GROQ_API_KEY: 'valid-key' },
      fetchImpl: async () => {
        rateAttempts += 1;
        return new Response('rate limit', { status: 429, headers: { 'retry-after': '12' } });
      },
    });
    await assert.rejects(
      rateProvider.generateStructuredExplanation({
        messages: [{ role: 'user', content: '{}' }],
        jsonSchema: { name: 'impact_explanation_v1', strict: true, schema: IMPACT_EXPLANATION_JSON_SCHEMA },
      }),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError &&
        error.category === 'llm_provider_rate_limited' &&
        error.retryAfterMs === 12_000,
    );
    assert.equal(rateAttempts, 1);
  });

  it('aborts and maps timeouts and malformed JSON responses cleanly', async () => {
    const timeoutProvider = new GroqReasoningProvider({
      env: { GROQ_API_KEY: 'valid-key', GROQ_TIMEOUT_MS: '1000' },
      fetchImpl: async () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      },
    });
    await assert.rejects(
      timeoutProvider.generateStructuredExplanation({
        messages: [{ role: 'user', content: '{}' }],
        jsonSchema: { name: 'impact_explanation_v1', strict: true, schema: IMPACT_EXPLANATION_JSON_SCHEMA },
      }),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError && error.category === 'llm_provider_timeout',
    );

    const invalidJsonProvider = new GroqReasoningProvider({
      env: { GROQ_API_KEY: 'valid-key' },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'not-valid-json' } }] }),
          { status: 200 },
        ),
    });
    await assert.rejects(
      invalidJsonProvider.generateStructuredExplanation({
        messages: [{ role: 'user', content: '{}' }],
        jsonSchema: { name: 'impact_explanation_v1', strict: true, schema: IMPACT_EXPLANATION_JSON_SCHEMA },
      }),
      (error: unknown) =>
        error instanceof ExplanationIntegrationError && error.category === 'llm_invalid_response',
    );
  });
});
