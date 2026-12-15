import { createAppAuth } from '@octokit/auth-app';
import { Octokit } from '@octokit/rest';
import { GitHubConfiguration } from './github.config.js';
import { GitHubIntegrationError } from './github.errors.js';

const REQUEST_TIMEOUT_MS = 15_000;

export class GitHubAppAuthService {
  private readonly config: GitHubConfiguration;

  constructor(config: GitHubConfiguration) {
    this.config = config;
  }

  createAppClient(): Octokit {
    const credentials = this.config.getAppCredentials();
    try {
      return new Octokit({
        authStrategy: createAppAuth,
        auth: credentials,
        userAgent: 'y-backend-github-integration',
        request: { timeout: REQUEST_TIMEOUT_MS },
      });
    } catch {
      throw new GitHubIntegrationError('configuration');
    }
  }

  createInstallationClient(installationId: number): Octokit {
    const credentials = this.config.getAppCredentials();
    try {
      return new Octokit({
        authStrategy: createAppAuth,
        auth: { ...credentials, installationId },
        userAgent: 'y-backend-github-integration',
        request: { timeout: REQUEST_TIMEOUT_MS },
      });
    } catch {
      throw new GitHubIntegrationError('configuration');
    }
  }
}
