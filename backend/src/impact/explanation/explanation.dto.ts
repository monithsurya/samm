import { DEFAULT_GRAPH_SCOPE, isValidScopeId } from '../../graph/graph.identity.js';
import { ExplanationIntegrationError } from './explanation.errors.js';

export interface GenerateExplanationDto {
  scopeId: string;
  analysisId: string;
  forceRegenerate: boolean;
}

export function parseExplanationScopeId(raw: string | string[] | undefined): string {
  if (raw === undefined) return DEFAULT_GRAPH_SCOPE;
  if (typeof raw !== 'string' || !isValidScopeId(raw)) {
    throw new ExplanationIntegrationError('invalid_explanation_request');
  }
  return raw;
}

export function parseExplanationAnalysisId(raw: unknown): string {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new ExplanationIntegrationError('invalid_explanation_request');
  }
  return raw;
}

export function parseGenerateExplanationDto(params: {
  analysisId: string;
  rawScopeId?: string | string[];
  body?: unknown;
}): GenerateExplanationDto {
  const analysisId = parseExplanationAnalysisId(params.analysisId);
  const scopeId = parseExplanationScopeId(params.rawScopeId);
  let forceRegenerate = false;

  if (params.body !== undefined) {
    if (typeof params.body !== 'object' || params.body === null || Array.isArray(params.body)) {
      throw new ExplanationIntegrationError('invalid_explanation_request');
    }
    const obj = Object.fromEntries(Object.entries(params.body));
    if ('forceRegenerate' in obj && obj['forceRegenerate'] !== undefined) {
      if (typeof obj['forceRegenerate'] !== 'boolean') {
        throw new ExplanationIntegrationError('invalid_explanation_request');
      }
      forceRegenerate = obj['forceRegenerate'];
    }
  }

  return {
    scopeId,
    analysisId,
    forceRegenerate,
  };
}
