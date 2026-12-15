import { GitHubIntegrationError } from './github.errors.js';

export interface GitHubAppCredentials {
  appId: number;
  privateKey: string;
}

export class GitHubConfiguration {
  isAppConfigured(): boolean {
    return this.tryGetAppCredentials() !== null;
  }

  getAppCredentials(): GitHubAppCredentials {
    const credentials = this.tryGetAppCredentials();
    if (!credentials) throw new GitHubIntegrationError('configuration');
    return credentials;
  }

  private tryGetAppCredentials(): GitHubAppCredentials | null {
    const appIdValue = process.env['GITHUB_APP_ID']?.trim();
    const appId = Number(appIdValue);
    const privateKey = process.env['GITHUB_APP_PRIVATE_KEY']?.trim().replace(/\\n/g, '\n');

    if (
      !appIdValue ||
      !/^\d+$/.test(appIdValue) ||
      !Number.isSafeInteger(appId) ||
      appId < 1 ||
      !privateKey ||
      !/^-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(privateKey) ||
      !/-----END (?:RSA )?PRIVATE KEY-----\s*$/.test(privateKey)
    ) {
      return null;
    }

    return { appId, privateKey };
  }
}
