CREATE TABLE "GitHubAccount" (
    "id" TEXT NOT NULL,
    "externalId" BIGINT NOT NULL,
    "login" TEXT NOT NULL,
    "accountType" TEXT NOT NULL,
    "htmlUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GitHubAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GitHubInstallation" (
    "id" TEXT NOT NULL,
    "externalId" BIGINT NOT NULL,
    "accountId" TEXT NOT NULL,
    "repositorySelection" TEXT NOT NULL,
    "permissions" JSONB NOT NULL,
    "suspendedAt" TIMESTAMP(3),
    "uninstalledAt" TIMESTAMP(3),
    "remoteCreatedAt" TIMESTAMP(3),
    "remoteUpdatedAt" TIMESTAMP(3),
    "discoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastRepositorySyncAt" TIMESTAMP(3),
    "lastRepositorySyncStatus" TEXT,
    "lastRepositorySyncErrorCategory" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GitHubInstallation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GitHubRepository" (
    "id" TEXT NOT NULL,
    "externalId" BIGINT NOT NULL,
    "ownerAccountId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "description" TEXT,
    "visibility" TEXT,
    "isPrivate" BOOLEAN NOT NULL,
    "defaultBranch" TEXT,
    "primaryLanguage" TEXT,
    "htmlUrl" TEXT NOT NULL,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "disabled" BOOLEAN NOT NULL DEFAULT false,
    "remoteCreatedAt" TIMESTAMP(3),
    "remoteUpdatedAt" TIMESTAMP(3),
    "pushedAt" TIMESTAMP(3),
    "discoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GitHubRepository_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GitHubInstallationRepository" (
    "installationId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "lastDiscoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),
    CONSTRAINT "GitHubInstallationRepository_pkey" PRIMARY KEY ("installationId", "repositoryId")
);

CREATE UNIQUE INDEX "GitHubAccount_externalId_key" ON "GitHubAccount"("externalId");
CREATE INDEX "GitHubAccount_login_idx" ON "GitHubAccount"("login");
CREATE UNIQUE INDEX "GitHubInstallation_externalId_key" ON "GitHubInstallation"("externalId");
CREATE INDEX "GitHubInstallation_accountId_idx" ON "GitHubInstallation"("accountId");
CREATE INDEX "GitHubInstallation_lastRepositorySyncStatus_lastRepositorySyncAt_idx" ON "GitHubInstallation"("lastRepositorySyncStatus", "lastRepositorySyncAt");
CREATE INDEX "GitHubInstallation_uninstalledAt_idx" ON "GitHubInstallation"("uninstalledAt");
CREATE UNIQUE INDEX "GitHubRepository_externalId_key" ON "GitHubRepository"("externalId");
CREATE UNIQUE INDEX "GitHubRepository_fullName_key" ON "GitHubRepository"("fullName");
CREATE INDEX "GitHubRepository_ownerAccountId_name_idx" ON "GitHubRepository"("ownerAccountId", "name");
CREATE INDEX "GitHubRepository_visibility_idx" ON "GitHubRepository"("visibility");
CREATE INDEX "GitHubRepository_pushedAt_idx" ON "GitHubRepository"("pushedAt");
CREATE INDEX "GitHubInstallationRepository_repositoryId_removedAt_idx" ON "GitHubInstallationRepository"("repositoryId", "removedAt");

ALTER TABLE "GitHubInstallation" ADD CONSTRAINT "GitHubInstallation_accountId_fkey"
FOREIGN KEY ("accountId") REFERENCES "GitHubAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GitHubRepository" ADD CONSTRAINT "GitHubRepository_ownerAccountId_fkey"
FOREIGN KEY ("ownerAccountId") REFERENCES "GitHubAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "GitHubInstallationRepository" ADD CONSTRAINT "GitHubInstallationRepository_installationId_fkey"
FOREIGN KEY ("installationId") REFERENCES "GitHubInstallation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GitHubInstallationRepository" ADD CONSTRAINT "GitHubInstallationRepository_repositoryId_fkey"
FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE;
