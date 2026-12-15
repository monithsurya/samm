export interface GitHubAccountInput {
  externalId: bigint;
  login: string;
  accountType: string;
  htmlUrl: string | null;
}

export interface GitHubInstallationInput {
  externalId: bigint;
  account: GitHubAccountInput;
  repositorySelection: string;
  permissions: Record<string, string>;
  suspendedAt: Date | null;
  remoteCreatedAt: Date | null;
  remoteUpdatedAt: Date | null;
}

export interface GitHubRepositoryInput {
  externalId: bigint;
  owner: GitHubAccountInput;
  name: string;
  fullName: string;
  description: string | null;
  visibility: string | null;
  isPrivate: boolean;
  defaultBranch: string | null;
  primaryLanguage: string | null;
  htmlUrl: string;
  archived: boolean;
  disabled: boolean;
  remoteCreatedAt: Date | null;
  remoteUpdatedAt: Date | null;
  pushedAt: Date | null;
}
