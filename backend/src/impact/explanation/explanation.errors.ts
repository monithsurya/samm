export type ExplanationErrorCategory =
  | 'invalid_explanation_request'
  | 'impact_analysis_not_found'
  | 'impact_explanation_not_found'
  | 'impact_analysis_incomplete'
  | 'explanation_context_too_large'
  | 'llm_provider_not_configured'
  | 'llm_provider_auth_failed'
  | 'llm_provider_rate_limited'
  | 'llm_provider_timeout'
  | 'llm_provider_unavailable'
  | 'llm_invalid_response'
  | 'llm_invalid_evidence_reference'
  | 'explanation_persistence_error';

export class ExplanationIntegrationError extends Error {
  readonly category: ExplanationErrorCategory;
  readonly retryAfterMs: number | undefined;

  constructor(category: ExplanationErrorCategory, retryAfterMs?: number) {
    super(category);
    this.name = 'ExplanationIntegrationError';
    this.category = category;
    this.retryAfterMs = retryAfterMs;
  }
}
