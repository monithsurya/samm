CREATE TYPE "CodeAnalysisStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED');
CREATE TYPE "CodeFileParserStatus" AS ENUM ('PENDING', 'RUNNING', 'PARSED', 'UNSUPPORTED', 'FAILED', 'SKIPPED');
CREATE TYPE "CodeResolutionState" AS ENUM ('RESOLVED', 'EXTERNAL', 'UNRESOLVED', 'AMBIGUOUS');

CREATE UNIQUE INDEX "GitHubIngestionJob_id_repositoryId_key"
  ON "GitHubIngestionJob" ("id", "repositoryId");

CREATE TABLE "CodeAnalysisRun" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "ingestionJobId" TEXT NOT NULL,
    "commitSha" TEXT NOT NULL,
    "baseCommitSha" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "pipelineVersion" TEXT NOT NULL,
    "status" "CodeAnalysisStatus" NOT NULL DEFAULT 'QUEUED',
    "currentPhase" TEXT NOT NULL DEFAULT 'prepare_files',
    "totalFiles" INTEGER NOT NULL DEFAULT 0,
    "processedFiles" INTEGER NOT NULL DEFAULT 0,
    "parsedFiles" INTEGER NOT NULL DEFAULT 0,
    "skippedFiles" INTEGER NOT NULL DEFAULT 0,
    "unsupportedFiles" INTEGER NOT NULL DEFAULT 0,
    "failedFiles" INTEGER NOT NULL DEFAULT 0,
    "entityCount" INTEGER NOT NULL DEFAULT 0,
    "relationshipCount" INTEGER NOT NULL DEFAULT 0,
    "resolvedCount" INTEGER NOT NULL DEFAULT 0,
    "unresolvedCount" INTEGER NOT NULL DEFAULT 0,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "retryAt" TIMESTAMP(3),
    "leaseOwner" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "heartbeatAt" TIMESTAMP(3),
    "failureCategory" TEXT,
    "diagnostics" JSONB,
    "parserVersions" JSONB NOT NULL,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CodeAnalysisRun_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CodeAnalysisRun_repositoryId_fkey"
      FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CodeAnalysisRun_ingestionJobId_repositoryId_fkey"
      FOREIGN KEY ("ingestionJobId", "repositoryId") REFERENCES "GitHubIngestionJob"("id", "repositoryId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "CodeAnalysisRun_repositoryId_idempotencyKey_key"
  ON "CodeAnalysisRun" ("repositoryId", "idempotencyKey");
CREATE UNIQUE INDEX "CodeAnalysisRun_id_repositoryId_key"
  ON "CodeAnalysisRun" ("id", "repositoryId");
CREATE UNIQUE INDEX "CodeAnalysisRun_id_repositoryId_commitSha_key"
  ON "CodeAnalysisRun" ("id", "repositoryId", "commitSha");
CREATE INDEX "CodeAnalysisRun_status_retryAt_createdAt_idx"
  ON "CodeAnalysisRun" ("status", "retryAt", "createdAt");
CREATE INDEX "CodeAnalysisRun_repositoryId_commitSha_createdAt_idx"
  ON "CodeAnalysisRun" ("repositoryId", "commitSha", "createdAt");
CREATE INDEX "CodeAnalysisRun_leaseExpiresAt_idx" ON "CodeAnalysisRun" ("leaseExpiresAt");
CREATE UNIQUE INDEX "CodeAnalysisRun_one_active_per_repository_idx"
  ON "CodeAnalysisRun" ("repositoryId") WHERE "status" IN ('QUEUED', 'RUNNING');

CREATE TABLE "GitHubCodeAnalysisPromotion" (
    "repositoryId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GitHubCodeAnalysisPromotion_pkey" PRIMARY KEY ("repositoryId"),
    CONSTRAINT "GitHubCodeAnalysisPromotion_runId_key" UNIQUE ("runId"),
    CONSTRAINT "GitHubCodeAnalysisPromotion_repositoryId_fkey"
      FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GitHubCodeAnalysisPromotion_runId_repositoryId_fkey"
      FOREIGN KEY ("runId", "repositoryId") REFERENCES "CodeAnalysisRun"("id", "repositoryId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "GitHubCodeAnalysisPromotion_runId_repositoryId_key"
  ON "GitHubCodeAnalysisPromotion" ("runId", "repositoryId");

CREATE TABLE "CodeFileAnalysis" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "commitSha" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "blobSha" TEXT,
    "sourceSize" BIGINT,
    "language" TEXT,
    "parserStatus" "CodeFileParserStatus" NOT NULL DEFAULT 'PENDING',
    "parserVersion" TEXT,
    "extractorVersion" TEXT,
    "symbolCount" INTEGER NOT NULL DEFAULT 0,
    "relationshipCount" INTEGER NOT NULL DEFAULT 0,
    "diagnosticCount" INTEGER NOT NULL DEFAULT 0,
    "skipReason" TEXT,
    "cacheSourceFileId" TEXT,
    "parseFacts" JSONB,
    "diagnostics" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CodeFileAnalysis_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CodeFileAnalysis_runId_repositoryId_commitSha_fkey"
      FOREIGN KEY ("runId", "repositoryId", "commitSha") REFERENCES "CodeAnalysisRun"("id", "repositoryId", "commitSha") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CodeFileAnalysis_repositoryId_fkey"
      FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "CodeFileAnalysis_runId_path_key" ON "CodeFileAnalysis" ("runId", "path");
CREATE INDEX "CodeFileAnalysis_repositoryId_blobSha_parserVersion_extractorVersion_idx"
  ON "CodeFileAnalysis" ("repositoryId", "blobSha", "parserVersion", "extractorVersion");
CREATE INDEX "CodeFileAnalysis_runId_parserStatus_path_idx"
  ON "CodeFileAnalysis" ("runId", "parserStatus", "path");

CREATE TABLE "CodeEntity" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "commitSha" TEXT NOT NULL,
    "identityKey" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "qualifiedName" TEXT,
    "path" TEXT NOT NULL,
    "startLine" INTEGER,
    "endLine" INTEGER,
    "language" TEXT,
    "visibility" TEXT,
    "extractorName" TEXT NOT NULL,
    "extractorVersion" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CodeEntity_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CodeEntity_runId_repositoryId_commitSha_fkey"
      FOREIGN KEY ("runId", "repositoryId", "commitSha") REFERENCES "CodeAnalysisRun"("id", "repositoryId", "commitSha") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CodeEntity_repositoryId_fkey"
      FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CodeEntity_runId_path_fkey"
      FOREIGN KEY ("runId", "path") REFERENCES "CodeFileAnalysis"("runId", "path") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "CodeEntity_id_runId_key" ON "CodeEntity" ("id", "runId");
CREATE UNIQUE INDEX "CodeEntity_runId_identityKey_key" ON "CodeEntity" ("runId", "identityKey");
CREATE INDEX "CodeEntity_runId_entityType_name_idx" ON "CodeEntity" ("runId", "entityType", "name");
CREATE INDEX "CodeEntity_runId_path_startLine_idx" ON "CodeEntity" ("runId", "path", "startLine");
CREATE INDEX "CodeEntity_runId_qualifiedName_idx" ON "CodeEntity" ("runId", "qualifiedName");
CREATE INDEX "CodeEntity_repositoryId_commitSha_entityType_idx" ON "CodeEntity" ("repositoryId", "commitSha", "entityType");

CREATE TABLE "CodeRelationship" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "commitSha" TEXT NOT NULL,
    "identityKey" TEXT NOT NULL,
    "sourceEntityId" TEXT NOT NULL,
    "targetEntityId" TEXT,
    "targetRunId" TEXT,
    "relationshipType" TEXT NOT NULL,
    "resolutionState" "CodeResolutionState" NOT NULL,
    "unresolvedReference" TEXT,
    "evidenceFilePath" TEXT NOT NULL,
    "evidenceStartLine" INTEGER,
    "evidenceEndLine" INTEGER,
    "extractorName" TEXT NOT NULL,
    "extractorVersion" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CodeRelationship_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CodeRelationship_snapshot_fkey"
      FOREIGN KEY ("runId", "repositoryId", "commitSha") REFERENCES "CodeAnalysisRun"("id", "repositoryId", "commitSha") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CodeRelationship_repositoryId_fkey"
      FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CodeRelationship_sourceEntityId_runId_fkey"
      FOREIGN KEY ("sourceEntityId", "runId") REFERENCES "CodeEntity"("id", "runId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CodeRelationship_targetEntityId_targetRunId_fkey"
      FOREIGN KEY ("targetEntityId", "targetRunId") REFERENCES "CodeEntity"("id", "runId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CodeRelationship_target_snapshot_check"
      CHECK (("targetEntityId" IS NULL AND "targetRunId" IS NULL) OR ("targetEntityId" IS NOT NULL AND "targetRunId" = "runId")),
    CONSTRAINT "CodeRelationship_resolved_target_check"
      CHECK ("resolutionState" <> 'RESOLVED' OR "targetEntityId" IS NOT NULL)
);

CREATE UNIQUE INDEX "CodeRelationship_runId_identityKey_key"
  ON "CodeRelationship" ("runId", "identityKey");
CREATE INDEX "CodeRelationship_runId_sourceEntityId_relationshipType_idx"
  ON "CodeRelationship" ("runId", "sourceEntityId", "relationshipType");
CREATE INDEX "CodeRelationship_runId_targetEntityId_relationshipType_idx"
  ON "CodeRelationship" ("runId", "targetEntityId", "relationshipType");
CREATE INDEX "CodeRelationship_runId_relationshipType_resolutionState_idx"
  ON "CodeRelationship" ("runId", "relationshipType", "resolutionState");
CREATE INDEX "CodeRelationship_repositoryId_commitSha_idx"
  ON "CodeRelationship" ("repositoryId", "commitSha");

CREATE TABLE "CodeAnalysisWorkerLock" (
    "id" TEXT NOT NULL,
    "leaseOwner" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CodeAnalysisWorkerLock_pkey" PRIMARY KEY ("id")
);

INSERT INTO "CodeAnalysisWorkerLock" ("id", "leaseOwner", "leaseExpiresAt", "updatedAt")
VALUES ('code-analysis', NULL, NULL, CURRENT_TIMESTAMP);
