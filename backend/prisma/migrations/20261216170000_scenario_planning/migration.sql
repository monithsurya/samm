CREATE TYPE "ScenarioStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

CREATE TYPE "ScenarioChangeType" AS ENUM ('MODIFY', 'REMOVE', 'DEPRECATE', 'DISABLE');

CREATE TYPE "ScenarioAnalysisStatus" AS ENUM ('RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED');

CREATE TABLE "Scenario" (
    "id" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT 'default',
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "rationale" TEXT,
    "status" "ScenarioStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Scenario_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Scenario_id_scopeId_key" ON "Scenario" ("id", "scopeId");
CREATE INDEX "Scenario_scopeId_status_updatedAt_idx" ON "Scenario" ("scopeId", "status", "updatedAt");
CREATE INDEX "Scenario_scopeId_name_idx" ON "Scenario" ("scopeId", "name");

CREATE TABLE "ScenarioChange" (
    "id" TEXT NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT 'default',
    "nodeId" TEXT NOT NULL,
    "changeType" "ScenarioChangeType" NOT NULL,
    "description" TEXT,
    "orderIndex" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ScenarioChange_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ScenarioChange_scenarioId_scopeId_fkey"
      FOREIGN KEY ("scenarioId", "scopeId") REFERENCES "Scenario"("id", "scopeId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ScenarioChange_nodeId_scopeId_fkey"
      FOREIGN KEY ("nodeId", "scopeId") REFERENCES "GraphNode"("id", "scopeId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ScenarioChange_id_scopeId_key" ON "ScenarioChange" ("id", "scopeId");
CREATE UNIQUE INDEX "ScenarioChange_scenarioId_nodeId_changeType_key"
  ON "ScenarioChange" ("scenarioId", "nodeId", "changeType");
CREATE INDEX "ScenarioChange_scenarioId_orderIndex_idx" ON "ScenarioChange" ("scenarioId", "orderIndex");
CREATE INDEX "ScenarioChange_scopeId_nodeId_idx" ON "ScenarioChange" ("scopeId", "nodeId");

CREATE TABLE "ScenarioAnalysis" (
    "id" TEXT NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT 'default',
    "scenarioNameSnapshot" TEXT NOT NULL,
    "scenarioDescriptionSnapshot" TEXT NOT NULL,
    "scenarioRationaleSnapshot" TEXT,
    "status" "ScenarioAnalysisStatus" NOT NULL DEFAULT 'RUNNING',
    "rulesetVersion" TEXT NOT NULL,
    "graphFingerprint" TEXT NOT NULL,
    "graphSnapshotInfo" JSONB NOT NULL,
    "sourceCoverage" JSONB NOT NULL,
    "maxDepth" INTEGER NOT NULL,
    "maxNodes" INTEGER NOT NULL,
    "proposedChangeCount" INTEGER NOT NULL DEFAULT 0,
    "uniqueAffectedNodeCount" INTEGER NOT NULL DEFAULT 0,
    "directImpactCount" INTEGER NOT NULL DEFAULT 0,
    "downstreamImpactCount" INTEGER NOT NULL DEFAULT 0,
    "sharedImpactNodeCount" INTEGER NOT NULL DEFAULT 0,
    "exclusiveImpactNodeCount" INTEGER NOT NULL DEFAULT 0,
    "manualReviewCount" INTEGER NOT NULL DEFAULT 0,
    "ambiguousCount" INTEGER NOT NULL DEFAULT 0,
    "staleCount" INTEGER NOT NULL DEFAULT 0,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "changesSnapshot" JSONB NOT NULL,
    "uncertainties" JSONB NOT NULL,
    "summary" JSONB NOT NULL,
    "errorCategory" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "ScenarioAnalysis_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ScenarioAnalysis_scenarioId_scopeId_fkey"
      FOREIGN KEY ("scenarioId", "scopeId") REFERENCES "Scenario"("id", "scopeId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ScenarioAnalysis_id_scopeId_key" ON "ScenarioAnalysis" ("id", "scopeId");
CREATE INDEX "ScenarioAnalysis_scenarioId_scopeId_createdAt_idx"
  ON "ScenarioAnalysis" ("scenarioId", "scopeId", "createdAt");
CREATE INDEX "ScenarioAnalysis_scopeId_status_createdAt_idx"
  ON "ScenarioAnalysis" ("scopeId", "status", "createdAt");

CREATE TABLE "ScenarioImpactFinding" (
    "id" TEXT NOT NULL,
    "scenarioAnalysisId" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT 'default',
    "affectedNodeId" TEXT NOT NULL,
    "affectedNodeCanonicalKey" TEXT NOT NULL,
    "affectedNodeType" "GraphNodeType" NOT NULL,
    "affectedNodeSource" "GraphSource" NOT NULL,
    "affectedNodeDisplayName" TEXT NOT NULL,
    "affectedNodeStatus" "GraphRecordStatus" NOT NULL,
    "isDirect" BOOLEAN NOT NULL,
    "minDepth" INTEGER NOT NULL,
    "isShared" BOOLEAN NOT NULL,
    "contributionCount" INTEGER NOT NULL,
    "bestConfidence" DOUBLE PRECISION NOT NULL,
    "minConfidence" DOUBLE PRECISION NOT NULL,
    "requiresManualReview" BOOLEAN NOT NULL,
    "hasAmbiguousEdge" BOOLEAN NOT NULL DEFAULT false,
    "hasStaleNode" BOOLEAN NOT NULL DEFAULT false,
    "contributingChanges" JSONB NOT NULL,
    "sourceFreshness" JSONB NOT NULL,
    "sortRank" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ScenarioImpactFinding_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ScenarioImpactFinding_bestConfidence_check"
      CHECK ("bestConfidence" >= 0.0 AND "bestConfidence" <= 1.0),
    CONSTRAINT "ScenarioImpactFinding_minConfidence_check"
      CHECK ("minConfidence" >= 0.0 AND "minConfidence" <= 1.0),
    CONSTRAINT "ScenarioImpactFinding_scenarioAnalysisId_scopeId_fkey"
      FOREIGN KEY ("scenarioAnalysisId", "scopeId") REFERENCES "ScenarioAnalysis"("id", "scopeId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ScenarioImpactFinding_affectedNodeId_scopeId_fkey"
      FOREIGN KEY ("affectedNodeId", "scopeId") REFERENCES "GraphNode"("id", "scopeId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ScenarioImpactFinding_scenarioAnalysisId_affectedNodeId_key"
  ON "ScenarioImpactFinding" ("scenarioAnalysisId", "affectedNodeId");
CREATE INDEX "ScenarioImpactFinding_scenarioAnalysisId_sortRank_idx"
  ON "ScenarioImpactFinding" ("scenarioAnalysisId", "sortRank");
CREATE INDEX "ScenarioImpactFinding_scenarioAnalysisId_isShared_isDirect_idx"
  ON "ScenarioImpactFinding" ("scenarioAnalysisId", "isShared", "isDirect");
CREATE INDEX "ScenarioImpactFinding_scopeId_affectedNodeId_idx"
  ON "ScenarioImpactFinding" ("scopeId", "affectedNodeId");
