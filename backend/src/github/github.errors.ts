export type GitHubErrorCategory =
  | 'configuration'
  | 'invalid_installation_id'
  | 'invalid_repository_id'
  | 'unauthorized'
  | 'forbidden'
  | 'installation_not_found'
  | 'repository_not_found'
  | 'rate_limited'
  | 'upstream_unavailable'
  | 'timeout'
  | 'network_error'
  | 'invalid_response'
  | 'persistence_error'
  | 'source_encryption_unconfigured'
  | 'source_decryption_failed'
  | 'repository_too_large'
  | 'ingestion_job_not_found'
  | 'invalid_ingestion_request'
  | 'ingestion_conflict'
  | 'code_analysis_job_not_found'
  | 'code_analysis_snapshot_not_found'
  | 'invalid_code_analysis_request'
  | 'code_analysis_conflict';

export class GitHubIntegrationError extends Error {
  readonly category: GitHubErrorCategory;
  readonly retryAfterMs: number | undefined;

  constructor(category: GitHubErrorCategory, retryAfterMs?: number) {
    super(category);
    this.name = 'GitHubIntegrationError';
    this.category = category;
    this.retryAfterMs = retryAfterMs;
  }
}
