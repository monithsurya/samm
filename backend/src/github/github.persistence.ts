import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { GitHubIntegrationError } from './github.errors.js';
import type { GitHubInstallationInput, GitHubRepositoryInput } from './github.types.js';

type Transaction = Prisma.TransactionClient;

async function upsertAccount(tx: Transaction, account: GitHubInstallationInput['account']): Promise<{ id: string }> {
  return tx.gitHubAccount.upsert({
    where: { externalId: account.externalId },
    create: {
      externalId: account.externalId,
      login: account.login,
      accountType: account.accountType,
      htmlUrl: account.htmlUrl,
    },
    update: {
      login: account.login,
      accountType: account.accountType,
      htmlUrl: account.htmlUrl,
    },
    select: { id: true },
  });
}

async function upsertInstallation(tx: Transaction, input: GitHubInstallationInput): Promise<{ id: string }> {
  const account = await upsertAccount(tx, input.account);
  const fields = {
    accountId: account.id,
    repositorySelection: input.repositorySelection,
    permissions: input.permissions as Prisma.InputJsonValue,
    suspendedAt: input.suspendedAt,
    uninstalledAt: null,
    remoteCreatedAt: input.remoteCreatedAt,
    remoteUpdatedAt: input.remoteUpdatedAt,
    discoveredAt: new Date(),
  };
  return tx.gitHubInstallation.upsert({
    where: { externalId: input.externalId },
    create: { ...fields, externalId: input.externalId },
    update: fields,
    select: { id: true },
  });
}

async function upsertRepository(tx: Transaction, input: GitHubRepositoryInput): Promise<{ id: string }> {
  const owner = await upsertAccount(tx, input.owner);
  const fields = {
    ownerAccountId: owner.id,
    name: input.name,
    fullName: input.fullName,
    description: input.description,
    visibility: input.visibility,
    isPrivate: input.isPrivate,
    defaultBranch: input.defaultBranch,
    primaryLanguage: input.primaryLanguage,
    htmlUrl: input.htmlUrl,
    archived: input.archived,
    disabled: input.disabled,
    remoteCreatedAt: input.remoteCreatedAt,
    remoteUpdatedAt: input.remoteUpdatedAt,
    pushedAt: input.pushedAt,
    discoveredAt: new Date(),
  };
  return tx.gitHubRepository.upsert({
    where: { externalId: input.externalId },
    create: { ...fields, externalId: input.externalId },
    update: fields,
    select: { id: true },
  });
}

export class GitHubPersistence {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = prisma;
  }

  async saveInstallations(inputs: GitHubInstallationInput[]): Promise<number> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const previouslyConnected = await tx.gitHubInstallation.findMany({
          where: { uninstalledAt: null },
          select: { id: true, externalId: true },
        });
        for (const input of inputs) await upsertInstallation(tx, input);

        const currentIds = new Set(inputs.map((input) => input.externalId.toString()));
        const removedIds = previouslyConnected
          .filter((installation) => !currentIds.has(installation.externalId.toString()))
          .map((installation) => installation.id);
        if (removedIds.length > 0) {
          const now = new Date();
          await tx.gitHubInstallation.updateMany({
            where: { id: { in: removedIds }, uninstalledAt: null },
            data: { uninstalledAt: now },
          });
          await tx.gitHubInstallationRepository.updateMany({
            where: { installationId: { in: removedIds }, removedAt: null },
            data: { removedAt: now },
          });
        }
      });
      return inputs.length;
    } catch {
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async saveRepositorySnapshot(
    installation: GitHubInstallationInput,
    repositories: GitHubRepositoryInput[],
  ): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const storedInstallation = await upsertInstallation(tx, installation);
        const discoveredRepositoryIds: string[] = [];

        for (const repository of repositories) {
          const storedRepository = await upsertRepository(tx, repository);
          discoveredRepositoryIds.push(storedRepository.id);
          await tx.gitHubInstallationRepository.upsert({
            where: {
              installationId_repositoryId: {
                installationId: storedInstallation.id,
                repositoryId: storedRepository.id,
              },
            },
            create: {
              installationId: storedInstallation.id,
              repositoryId: storedRepository.id,
              lastDiscoveredAt: new Date(),
              removedAt: null,
            },
            update: { lastDiscoveredAt: new Date(), removedAt: null },
          });
        }

        const relationWhere = {
          installationId: storedInstallation.id,
          removedAt: null,
          ...(discoveredRepositoryIds.length > 0
            ? { repositoryId: { notIn: discoveredRepositoryIds } }
            : {}),
        };
        await tx.gitHubInstallationRepository.updateMany({
          where: relationWhere,
          data: { removedAt: new Date() },
        });
        await tx.gitHubInstallation.update({
          where: { id: storedInstallation.id },
          data: {
            lastRepositorySyncAt: new Date(),
            lastRepositorySyncStatus: 'complete',
            lastRepositorySyncErrorCategory: null,
          },
        });
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async markRepositorySyncFailed(installationExternalId: bigint, category: string): Promise<void> {
    try {
      await this.prisma.gitHubInstallation.updateMany({
        where: { externalId: installationExternalId },
        data: {
          lastRepositorySyncAt: new Date(),
          lastRepositorySyncStatus: 'failed',
          lastRepositorySyncErrorCategory: category,
        },
      });
    } catch {
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async listInstallations() {
    try {
      return await this.prisma.gitHubInstallation.findMany({
        orderBy: { discoveredAt: 'desc' },
        select: {
          externalId: true,
          repositorySelection: true,
          suspendedAt: true,
          uninstalledAt: true,
          discoveredAt: true,
          lastRepositorySyncAt: true,
          lastRepositorySyncStatus: true,
          lastRepositorySyncErrorCategory: true,
          account: { select: { externalId: true, login: true, accountType: true } },
          _count: { select: { repositories: { where: { removedAt: null } } } },
        },
      });
    } catch {
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async listRepositories(installationExternalId: bigint) {
    try {
      const installation = await this.prisma.gitHubInstallation.findUnique({
        where: { externalId: installationExternalId },
        select: { id: true },
      });
      if (!installation) throw new GitHubIntegrationError('installation_not_found');

      return await this.prisma.gitHubInstallationRepository.findMany({
        where: { installationId: installation.id, removedAt: null },
        orderBy: { repository: { fullName: 'asc' } },
        select: {
          lastDiscoveredAt: true,
          repository: {
            select: {
              externalId: true,
              name: true,
              fullName: true,
              description: true,
              visibility: true,
              isPrivate: true,
              defaultBranch: true,
              primaryLanguage: true,
              htmlUrl: true,
              archived: true,
              disabled: true,
              remoteUpdatedAt: true,
              pushedAt: true,
            },
          },
        },
      });
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }

  async repositoryStatus(repositoryExternalId: bigint) {
    try {
      const repository = await this.prisma.gitHubRepository.findUnique({
        where: { externalId: repositoryExternalId },
        select: {
          externalId: true,
          fullName: true,
          discoveredAt: true,
          remoteUpdatedAt: true,
          installations: {
            orderBy: { lastDiscoveredAt: 'desc' },
            select: {
              removedAt: true,
              lastDiscoveredAt: true,
              installation: {
                select: {
                  externalId: true,
                  lastRepositorySyncAt: true,
                  lastRepositorySyncStatus: true,
                  lastRepositorySyncErrorCategory: true,
                  account: { select: { login: true, accountType: true } },
                },
              },
            },
          },
        },
      });
      if (!repository) throw new GitHubIntegrationError('repository_not_found');
      return repository;
    } catch (error) {
      if (error instanceof GitHubIntegrationError) throw error;
      throw new GitHubIntegrationError('persistence_error');
    }
  }
}
