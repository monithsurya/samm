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
  | 'persistence_error';

export class GitHubIntegrationError extends Error {
  readonly category: GitHubErrorCategory;

  constructor(category: GitHubErrorCategory) {
    super(category);
    this.name = 'GitHubIntegrationError';
    this.category = category;
  }
}
