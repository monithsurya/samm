CREATE TYPE "GraphSource" AS ENUM ('GITHUB', 'MNEMA', 'CROSS_DOMAIN');

CREATE TYPE "GraphNodeType" AS ENUM (
  'ORGANIZATION',
  'PROJECT',
  'DOCUMENT',
  'FOLDER',
  'DECISION',
  'WORKFLOW',
  'TASK',
  'TEAM',
  'SYSTEM',
  'REPOSITORY',
  'SOURCE_FILE',
  'MODULE',
  'PACKAGE',
  'CLASS',
  'FUNCTION',
  'METHOD',
  'INTERFACE',
  'TYPE',
  'API_ENDPOINT',
  'API_SCHEMA',
  'DATABASE_MODEL',
  'DATABASE_TABLE',
  'DATABASE_FIELD',
  'CONFIGURATION',
  'ENVIRONMENT_VARIABLE_REFERENCE'
);

CREATE TYPE "GraphRelationshipType" AS ENUM (
  'CONTAINS',
  'BELONGS_TO',
  'IMPORTS',
  'CALLS',
  'EXTENDS',
  'IMPLEMENTS',
  'DEFINES',
  'EXPOSES',
  'USES',
  'DEPENDS_ON',
  'REFERENCES',
  'RELATES_TO',
  'DOCUMENTS',
  'DOCUMENTED_BY',
  'OWNED_BY',
  'AFFECTS',
  'SUPPORTS',
  'BLOCKS'
);

CREATE TYPE "GraphEdgeCategory" AS ENUM ('TECHNICAL', 'ORGANIZATIONAL', 'CROSS_DOMAIN');

CREATE TYPE "GraphResolutionStatus" AS ENUM ('RESOLVED', 'CANDIDATE', 'AMBIGUOUS', 'UNRESOLVED', 'EXTERNAL');

CREATE TYPE "GraphRecordStatus" AS ENUM ('ACTIVE', 'STALE', 'DELETED');

CREATE TYPE "GraphSyncStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED');

CREATE TYPE "GraphSourceHealthStatus" AS ENUM ('SYNCED', 'PARTIAL', 'PENDING', 'UNAVAILABLE', 'FAILED');

CREATE TABLE "GraphNode" (
    "id" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT 'default',
    "nodeType" "GraphNodeType" NOT NULL,
    "source" "GraphSource" NOT NULL,
    "sourceEntityId" TEXT NOT NULL,
    "externalId" TEXT,
    "repositoryId" TEXT,
    "projectId" TEXT,
    "canonicalKey" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT,
    "metadata" JSONB NOT NULL,
    "sourceRevision" TEXT,
    "status" "GraphRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "lastSyncJobId" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GraphNode_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GraphNode_repositoryId_fkey"
      FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GraphNode_projectId_fkey"
      FOREIGN KEY ("projectId") REFERENCES "MnemaProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "GraphNode_id_scopeId_key" ON "GraphNode" ("id", "scopeId");
CREATE UNIQUE INDEX "GraphNode_scopeId_canonicalKey_key" ON "GraphNode" ("scopeId", "canonicalKey");
CREATE UNIQUE INDEX "GraphNode_scopeId_source_sourceEntityId_key" ON "GraphNode" ("scopeId", "source", "sourceEntityId");
CREATE INDEX "GraphNode_scopeId_nodeType_status_idx" ON "GraphNode" ("scopeId", "nodeType", "status");
CREATE INDEX "GraphNode_scopeId_source_status_idx" ON "GraphNode" ("scopeId", "source", "status");
CREATE INDEX "GraphNode_scopeId_repositoryId_nodeType_idx" ON "GraphNode" ("scopeId", "repositoryId", "nodeType");
CREATE INDEX "GraphNode_scopeId_projectId_nodeType_idx" ON "GraphNode" ("scopeId", "projectId", "nodeType");
CREATE INDEX "GraphNode_scopeId_displayName_idx" ON "GraphNode" ("scopeId", "displayName");

CREATE TABLE "GraphEdge" (
    "id" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT 'default',
    "sourceNodeId" TEXT NOT NULL,
    "targetNodeId" TEXT NOT NULL,
    "relationshipType" "GraphRelationshipType" NOT NULL,
    "edgeCategory" "GraphEdgeCategory" NOT NULL,
    "source" "GraphSource" NOT NULL,
    "repositoryId" TEXT,
    "canonicalKey" TEXT NOT NULL,
    "evidenceType" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "resolutionStatus" "GraphResolutionStatus" NOT NULL,
    "metadata" JSONB NOT NULL,
    "sourceRevision" TEXT,
    "status" "GraphRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "lastSyncJobId" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GraphEdge_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GraphEdge_confidence_check" CHECK ("confidence" >= 0.0 AND "confidence" <= 1.0),
    CONSTRAINT "GraphEdge_sourceNodeId_scopeId_fkey"
      FOREIGN KEY ("sourceNodeId", "scopeId") REFERENCES "GraphNode"("id", "scopeId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GraphEdge_targetNodeId_scopeId_fkey"
      FOREIGN KEY ("targetNodeId", "scopeId") REFERENCES "GraphNode"("id", "scopeId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GraphEdge_repositoryId_fkey"
      FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "GraphEdge_scopeId_canonicalKey_key" ON "GraphEdge" ("scopeId", "canonicalKey");
CREATE INDEX "GraphEdge_scopeId_sourceNodeId_relationshipType_status_idx"
  ON "GraphEdge" ("scopeId", "sourceNodeId", "relationshipType", "status");
CREATE INDEX "GraphEdge_scopeId_targetNodeId_relationshipType_status_idx"
  ON "GraphEdge" ("scopeId", "targetNodeId", "relationshipType", "status");
CREATE INDEX "GraphEdge_scopeId_edgeCategory_resolutionStatus_idx"
  ON "GraphEdge" ("scopeId", "edgeCategory", "resolutionStatus");
CREATE INDEX "GraphEdge_scopeId_source_relationshipType_idx"
  ON "GraphEdge" ("scopeId", "source", "relationshipType");
CREATE INDEX "GraphEdge_scopeId_repositoryId_relationshipType_idx"
  ON "GraphEdge" ("scopeId", "repositoryId", "relationshipType");

CREATE TABLE "GraphSourceSync" (
    "id" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT 'default',
    "source" "GraphSource" NOT NULL,
    "sourceScopeId" TEXT NOT NULL,
    "repositoryId" TEXT,
    "projectId" TEXT,
    "status" "GraphSourceHealthStatus" NOT NULL DEFAULT 'PENDING',
    "lastJobId" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "lastSuccessfulSyncAt" TIMESTAMP(3),
    "processedNodes" INTEGER NOT NULL DEFAULT 0,
    "processedEdges" INTEGER NOT NULL DEFAULT 0,
    "staleNodes" INTEGER NOT NULL DEFAULT 0,
    "staleEdges" INTEGER NOT NULL DEFAULT 0,
    "deletedNodes" INTEGER NOT NULL DEFAULT 0,
    "deletedEdges" INTEGER NOT NULL DEFAULT 0,
    "errorCategory" TEXT,
    "errorMessage" TEXT,
    "sourceRevision" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GraphSourceSync_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GraphSourceSync_repositoryId_fkey"
      FOREIGN KEY ("repositoryId") REFERENCES "GitHubRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GraphSourceSync_projectId_fkey"
      FOREIGN KEY ("projectId") REFERENCES "MnemaProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "GraphSourceSync_scopeId_source_sourceScopeId_key"
  ON "GraphSourceSync" ("scopeId", "source", "sourceScopeId");
CREATE INDEX "GraphSourceSync_scopeId_source_status_idx"
  ON "GraphSourceSync" ("scopeId", "source", "status");

CREATE TABLE "GraphSyncJob" (
    "id" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT 'default',
    "idempotencyKey" TEXT NOT NULL,
    "requestedSources" JSONB NOT NULL,
    "repositoryId" TEXT,
    "status" "GraphSyncStatus" NOT NULL DEFAULT 'QUEUED',
    "currentPhase" TEXT NOT NULL DEFAULT 'prepare',
    "processedNodes" INTEGER NOT NULL DEFAULT 0,
    "processedEdges" INTEGER NOT NULL DEFAULT 0,
    "staleNodes" INTEGER NOT NULL DEFAULT 0,
    "staleEdges" INTEGER NOT NULL DEFAULT 0,
    "deletedNodes" INTEGER NOT NULL DEFAULT 0,
    "deletedEdges" INTEGER NOT NULL DEFAULT 0,
    "crossDomainResolved" INTEGER NOT NULL DEFAULT 0,
    "crossDomainCandidate" INTEGER NOT NULL DEFAULT 0,
    "crossDomainAmbiguous" INTEGER NOT NULL DEFAULT 0,
    "crossDomainUnresolved" INTEGER NOT NULL DEFAULT 0,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "retryAt" TIMESTAMP(3),
    "leaseOwner" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "heartbeatAt" TIMESTAMP(3),
    "errorCategory" TEXT,
    "diagnostics" JSONB,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GraphSyncJob_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GraphSyncJob_scopeId_idempotencyKey_key" ON "GraphSyncJob" ("scopeId", "idempotencyKey");
CREATE INDEX "GraphSyncJob_status_retryAt_createdAt_idx" ON "GraphSyncJob" ("status", "retryAt", "createdAt");
CREATE INDEX "GraphSyncJob_scopeId_createdAt_idx" ON "GraphSyncJob" ("scopeId", "createdAt");
CREATE INDEX "GraphSyncJob_leaseExpiresAt_idx" ON "GraphSyncJob" ("leaseExpiresAt");
CREATE UNIQUE INDEX "GraphSyncJob_one_active_per_scope_idx"
  ON "GraphSyncJob" ("scopeId") WHERE "status" IN ('QUEUED', 'RUNNING');

CREATE TABLE "GraphSyncWorkerLock" (
    "id" TEXT NOT NULL,
    "leaseOwner" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GraphSyncWorkerLock_pkey" PRIMARY KEY ("id")
);

INSERT INTO "GraphSyncWorkerLock" ("id", "leaseOwner", "leaseExpiresAt", "updatedAt")
VALUES ('unified-graph', NULL, NULL, CURRENT_TIMESTAMP);
