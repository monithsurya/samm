import type { ReasoningEffort } from './explanation.types.js';

export interface LlmChatMessage {
  role: 'system' | 'user';
  content: string;
}

export interface LlmJsonSchemaFormat {
  name: string;
  strict: boolean;
  schema: Record<string, unknown>;
}

export interface LlmReasoningRequest {
  messages: readonly LlmChatMessage[];
  jsonSchema: LlmJsonSchemaFormat;
  reasoningEffort?: ReasoningEffort;
}

export interface LlmReasoningResult {
  provider: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  parsedJson: unknown;
  usage: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
  };
}

export interface LlmProviderDescriptor {
  provider: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  configured: boolean;
}

export interface LlmReasoningProvider {
  describe(): LlmProviderDescriptor;
  generateStructuredExplanation(request: LlmReasoningRequest): Promise<LlmReasoningResult>;
}
