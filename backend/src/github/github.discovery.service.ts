import type { GitHubApiClient } from './github.api-client.js';
import { GitHubIntegrationError } from './github.errors.js';
import type { GitHubPersistence } from './github.persistence.js';
import type { GitHubInstallationInput, GitHubRepositoryInput } from './github.types.js';

export class GitHubDiscoveryService {
  private readonly client: GitHubApiClient;
  private readonly persistence: GitHubPersistence;

  constructor(client: GitHubApiClient, persistence: GitHubPersistence) {
    this.client = client;
    this.persistence = persistence;
  }

  async discoverInstallations(): Promise<{ installations: number }> {
    const installations = await this.client.listInstallations();
    const saved = await this.persistence.saveInstallations(installations);
    return { installations: saved };
  }

  async synchronizeRepositories(installationId: number): Promise<{
    installationId: string;
    repositories: number;
    syncedAt: string;
    status: 'complete';
  }> {
    let installationExternalId = BigInt(installationId);
    let installation: GitHubInstallationInput;
    let repositories: GitHubRepositoryInput[];

    try {
      installation = await this.client.getInstallation(installationId);
      installationExternalId = installation.externalId;
      repositories = await this.client.listAccessibleRepositories(installationId);
    } catch (error) {
      if (error instanceof GitHubIntegrationError) {
        await this.persistence.markRepositorySyncFailed(installationExternalId, error.category);
      }
      throw error;
    }

    await this.persistence.saveRepositorySnapshot(installation, repositories);
    return {
      installationId: installation.externalId.toString(),
      repositories: repositories.length,
      syncedAt: new Date().toISOString(),
      status: 'complete',
    };
  }

  listInstallations() {
    return this.persistence.listInstallations();
  }

  listRepositories(installationExternalId: bigint) {
    return this.persistence.listRepositories(installationExternalId);
  }

  repositoryStatus(repositoryExternalId: bigint) {
    return this.persistence.repositoryStatus(repositoryExternalId);
  }
}
