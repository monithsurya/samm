CREATE TABLE "MnemaProject" (
    "id" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "repository" TEXT,
    "metadata" JSONB NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MnemaProject_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MnemaFolder" (
    "id" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "parentExternalId" TEXT,
    "name" TEXT NOT NULL,
    "path" TEXT,
    "metadata" JSONB NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MnemaFolder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MnemaDocument" (
    "id" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "folderId" TEXT,
    "folderExternalId" TEXT,
    "title" TEXT NOT NULL,
    "markdown" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "sourceReference" TEXT,
    "metadata" JSONB NOT NULL,
    "remoteUpdatedAt" TIMESTAMP(3),
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MnemaDocument_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MnemaDocumentVersion" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "externalId" TEXT,
    "fingerprint" TEXT NOT NULL,
    "label" TEXT,
    "remoteCreatedAt" TIMESTAMP(3),
    "contentHash" TEXT,
    "markdown" TEXT,
    "metadata" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MnemaDocumentVersion_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MnemaSyncRun" (
    "id" TEXT NOT NULL,
    "runKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "projects" INTEGER NOT NULL DEFAULT 0,
    "folders" INTEGER NOT NULL DEFAULT 0,
    "documents" INTEGER NOT NULL DEFAULT 0,
    "versions" INTEGER NOT NULL DEFAULT 0,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "summary" JSONB,
    CONSTRAINT "MnemaSyncRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MnemaSyncFailure" (
    "id" TEXT NOT NULL,
    "runKey" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "externalId" TEXT,
    "category" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MnemaSyncFailure_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MnemaProject_externalId_key" ON "MnemaProject"("externalId");
CREATE UNIQUE INDEX "MnemaFolder_projectId_externalId_key" ON "MnemaFolder"("projectId", "externalId");
CREATE INDEX "MnemaFolder_projectId_parentExternalId_idx" ON "MnemaFolder"("projectId", "parentExternalId");
CREATE UNIQUE INDEX "MnemaDocument_projectId_externalId_key" ON "MnemaDocument"("projectId", "externalId");
CREATE INDEX "MnemaDocument_projectId_folderExternalId_idx" ON "MnemaDocument"("projectId", "folderExternalId");
CREATE UNIQUE INDEX "MnemaDocumentVersion_documentId_fingerprint_key" ON "MnemaDocumentVersion"("documentId", "fingerprint");
CREATE INDEX "MnemaDocumentVersion_documentId_remoteCreatedAt_idx" ON "MnemaDocumentVersion"("documentId", "remoteCreatedAt");
CREATE UNIQUE INDEX "MnemaSyncRun_runKey_key" ON "MnemaSyncRun"("runKey");
CREATE INDEX "MnemaSyncFailure_runKey_stage_idx" ON "MnemaSyncFailure"("runKey", "stage");
CREATE INDEX "MnemaSyncFailure_externalId_idx" ON "MnemaSyncFailure"("externalId");

ALTER TABLE "MnemaFolder" ADD CONSTRAINT "MnemaFolder_projectId_fkey"
FOREIGN KEY ("projectId") REFERENCES "MnemaProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MnemaDocument" ADD CONSTRAINT "MnemaDocument_projectId_fkey"
FOREIGN KEY ("projectId") REFERENCES "MnemaProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MnemaDocument" ADD CONSTRAINT "MnemaDocument_folderId_fkey"
FOREIGN KEY ("folderId") REFERENCES "MnemaFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "MnemaDocumentVersion" ADD CONSTRAINT "MnemaDocumentVersion_documentId_fkey"
FOREIGN KEY ("documentId") REFERENCES "MnemaDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
