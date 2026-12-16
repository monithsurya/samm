CREATE TABLE "GitHubRepositoryIngestion" (
    "repositoryId" TEXT NOT NULL,
    "activeJobId" TEXT,
    "defaultBranch" TEXT,
    "lastSuccessfulCommitSha" TEXT,
    "lastSuccessfulTreeSha" TEXT,
    "lastSuccessfulAt" TIMESTAMP(3),
    "lastJobStatus" TEXT,
    "lastErrorCategory" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GitHubRepositoryIngestion_pkey" PRIMARY KEY ("repositoryId"),
    CONSTRAINT "GitHubRepositoryIngestion_repositoryId_fkey"
      FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "GitHubIngestionJob" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "phase" TEXT NOT NULL DEFAULT 'resolve_head',
    "outcome" TEXT,
    "defaultBranch" TEXT,
    "commitSha" TEXT,
    "treeSha" TEXT,
    "baseCommitSha" TEXT,
    "treeTruncatedFallback" BOOLEAN NOT NULL DEFAULT false,
    "totalFiles" INTEGER NOT NULL DEFAULT 0,
    "eligibleFiles" INTEGER NOT NULL DEFAULT 0,
    "processedFiles" INTEGER NOT NULL DEFAULT 0,
    "ingestedFiles" INTEGER NOT NULL DEFAULT 0,
    "skippedFiles" INTEGER NOT NULL DEFAULT 0,
    "failedFiles" INTEGER NOT NULL DEFAULT 0,
    "deletedFiles" INTEGER NOT NULL DEFAULT 0,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "retryAt" TIMESTAMP(3),
    "leaseOwner" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "heartbeatAt" TIMESTAMP(3),
    "errorCategory" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "GitHubIngestionJob_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GitHubIngestionJob_repositoryId_fkey"
      FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GitHubIngestionJob_status_check"
      CHECK ("status" IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
    CONSTRAINT "GitHubIngestionJob_phase_check"
      CHECK ("phase" IN ('resolve_head', 'discover_tree', 'ingest_files', 'finalize')),
    CONSTRAINT "GitHubIngestionJob_counters_check"
      CHECK ("totalFiles" >= 0 AND "eligibleFiles" >= 0 AND "processedFiles" >= 0 AND
             "ingestedFiles" >= 0 AND "skippedFiles" >= 0 AND "failedFiles" >= 0 AND
             "deletedFiles" >= 0 AND "attemptCount" >= 0)
);

CREATE TABLE "GitHubSourceBlob" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "blobSha" TEXT NOT NULL,
    "contentHashSha256" TEXT,
    "size" BIGINT NOT NULL,
    "ciphertext" BYTEA,
    "iv" BYTEA,
    "authTag" BYTEA,
    "encryptionKeyVersion" TEXT,
    "scannerVersion" INTEGER NOT NULL DEFAULT 1,
    "scanStatus" TEXT NOT NULL,
    "skipReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GitHubSourceBlob_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GitHubSourceBlob_repositoryId_fkey"
      FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GitHubSourceBlob_scanStatus_check"
      CHECK ("scanStatus" IN ('safe', 'secret', 'binary', 'oversized')),
    CONSTRAINT "GitHubSourceBlob_size_check"
      CHECK ("size" >= 0),
    CONSTRAINT "GitHubSourceBlob_encrypted_content_check"
      CHECK (
        ("scanStatus" = 'safe' AND "contentHashSha256" IS NOT NULL AND "ciphertext" IS NOT NULL AND
         "iv" IS NOT NULL AND "authTag" IS NOT NULL AND "encryptionKeyVersion" IS NOT NULL AND "skipReason" IS NULL)
        OR
        ("scanStatus" IN ('secret', 'binary', 'oversized') AND "contentHashSha256" IS NULL AND "ciphertext" IS NULL AND
         "iv" IS NULL AND "authTag" IS NULL AND "encryptionKeyVersion" IS NULL AND "skipReason" IS NOT NULL)
      )
);

CREATE TABLE "GitHubIngestionFile" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "entryType" TEXT NOT NULL,
    "blobSha" TEXT,
    "size" BIGINT,
    "eligible" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "skipReason" TEXT,
    "errorCategory" TEXT,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "sourceBlobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GitHubIngestionFile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GitHubIngestionFile_jobId_fkey"
      FOREIGN KEY ("jobId") REFERENCES "GitHubIngestionJob"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GitHubIngestionFile_sourceBlobId_fkey"
      FOREIGN KEY ("sourceBlobId") REFERENCES "GitHubSourceBlob"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "GitHubIngestionFile_status_check"
      CHECK ("status" IN ('pending', 'ingested', 'skipped', 'failed', 'deleted')),
    CONSTRAINT "GitHubIngestionFile_attemptCount_check"
      CHECK ("attemptCount" >= 0)
);

CREATE TABLE "GitHubIngestionWorkerLock" (
    "id" TEXT NOT NULL,
    "leaseOwner" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GitHubIngestionWorkerLock_pkey" PRIMARY KEY ("id")
);

INSERT INTO "GitHubIngestionWorkerLock" ("id", "updatedAt")
VALUES ('source-ingestion', CURRENT_TIMESTAMP);

CREATE UNIQUE INDEX "GitHubIngestionJob_repositoryId_idempotencyKey_key"
  ON "GitHubIngestionJob"("repositoryId", "idempotencyKey");
CREATE INDEX "GitHubIngestionJob_status_retryAt_createdAt_idx"
  ON "GitHubIngestionJob"("status", "retryAt", "createdAt");
CREATE INDEX "GitHubIngestionJob_repositoryId_createdAt_idx"
  ON "GitHubIngestionJob"("repositoryId", "createdAt");
CREATE INDEX "GitHubIngestionJob_leaseExpiresAt_idx"
  ON "GitHubIngestionJob"("leaseExpiresAt");
CREATE INDEX "GitHubRepositoryIngestion_lastJobStatus_lastSuccessfulAt_idx"
  ON "GitHubRepositoryIngestion"("lastJobStatus", "lastSuccessfulAt");
CREATE UNIQUE INDEX "GitHubSourceBlob_repositoryId_blobSha_key"
  ON "GitHubSourceBlob"("repositoryId", "blobSha");
CREATE INDEX "GitHubSourceBlob_repositoryId_scanStatus_idx"
  ON "GitHubSourceBlob"("repositoryId", "scanStatus");
CREATE UNIQUE INDEX "GitHubIngestionFile_jobId_path_key"
  ON "GitHubIngestionFile"("jobId", "path");
CREATE INDEX "GitHubIngestionFile_jobId_status_path_idx"
  ON "GitHubIngestionFile"("jobId", "status", "path");
CREATE INDEX "GitHubIngestionFile_sourceBlobId_idx"
  ON "GitHubIngestionFile"("sourceBlobId");
CREATE INDEX "GitHubIngestionFile_blobSha_idx"
  ON "GitHubIngestionFile"("blobSha");
