CREATE TYPE "ImpactChangeType" AS ENUM ('MODIFY', 'REMOVE');

CREATE TYPE "ImpactAnalysisStatus" AS ENUM ('RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED');

CREATE TYPE "ImpactClassification" AS ENUM (
  'DIRECT_DEPENDENCY',
  'INDIRECT_DEPENDENCY',
  'BREAKING_DEPENDENCY',
  'CASCADE_CONTAINMENT',
  'DOCUMENTATION_IMPACT',
  'SPECIFICATION_ALIGNMENT',
  'CANDIDATE_IMPACT',
  'AMBIGUOUS_REVIEW'
);

CREATE TYPE "ImpactTriageBand" AS ENUM ('HIGH', 'MEDIUM', 'LOW', 'REVIEW');

CREATE TABLE "ImpactAnalysisRun" (
    "id" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT 'default',
    "rootNodeId" TEXT NOT NULL,
    "rootNodeCanonicalKey" TEXT NOT NULL,
    "rootNodeType" "GraphNodeType" NOT NULL,
    "rootNodeDisplayName" TEXT NOT NULL,
    "rootNodeStatus" "GraphRecordStatus" NOT NULL,
    "changeType" "ImpactChangeType" NOT NULL,
    "rulesetVersion" TEXT NOT NULL,
    "status" "ImpactAnalysisStatus" NOT NULL DEFAULT 'RUNNING',
    "maxDepth" INTEGER NOT NULL,
    "maxNodes" INTEGER NOT NULL,
    "directAffectedCount" INTEGER NOT NULL DEFAULT 0,
    "indirectAffectedCount" INTEGER NOT NULL DEFAULT 0,
    "totalFindings" INTEGER NOT NULL DEFAULT 0,
    "manualReviewCount" INTEGER NOT NULL DEFAULT 0,
    "ambiguousCount" INTEGER NOT NULL DEFAULT 0,
    "staleCount" INTEGER NOT NULL DEFAULT 0,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "graphSnapshotInfo" JSONB NOT NULL,
    "sourceCoverage" JSONB NOT NULL,
    "summary" JSONB NOT NULL,
    "errorCategory" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "ImpactAnalysisRun_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ImpactAnalysisRun_rootNodeId_scopeId_fkey"
      FOREIGN KEY ("rootNodeId", "scopeId") REFERENCES "GraphNode"("id", "scopeId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ImpactAnalysisRun_id_scopeId_key" ON "ImpactAnalysisRun" ("id", "scopeId");
CREATE INDEX "ImpactAnalysisRun_scopeId_rootNodeId_createdAt_idx"
  ON "ImpactAnalysisRun" ("scopeId", "rootNodeId", "createdAt");
CREATE INDEX "ImpactAnalysisRun_scopeId_status_createdAt_idx"
  ON "ImpactAnalysisRun" ("scopeId", "status", "createdAt");

CREATE TABLE "ImpactFinding" (
    "id" TEXT NOT NULL,
    "analysisId" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT 'default',
    "affectedNodeId" TEXT NOT NULL,
    "affectedNodeCanonicalKey" TEXT NOT NULL,
    "affectedNodeType" "GraphNodeType" NOT NULL,
    "affectedNodeSource" "GraphSource" NOT NULL,
    "affectedNodeDisplayName" TEXT NOT NULL,
    "affectedNodeStatus" "GraphRecordStatus" NOT NULL,
    "repositoryId" TEXT,
    "projectId" TEXT,
    "isDirect" BOOLEAN NOT NULL,
    "depth" INTEGER NOT NULL,
    "classification" "ImpactClassification" NOT NULL,
    "triageBand" "ImpactTriageBand" NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "requiresManualReview" BOOLEAN NOT NULL,
    "hasAmbiguousEdge" BOOLEAN NOT NULL DEFAULT false,
    "hasStaleNode" BOOLEAN NOT NULL DEFAULT false,
    "relationshipPath" JSONB NOT NULL,
    "alternatePathCount" INTEGER NOT NULL DEFAULT 0,
    "alternatePaths" JSONB NOT NULL,
    "explanations" JSONB NOT NULL,
    "evidenceRefs" JSONB NOT NULL,
    "sourceFreshness" JSONB NOT NULL,
    "sortRank" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ImpactFinding_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ImpactFinding_confidence_check" CHECK ("confidence" >= 0.0 AND "confidence" <= 1.0),
    CONSTRAINT "ImpactFinding_analysisId_scopeId_fkey"
      FOREIGN KEY ("analysisId", "scopeId") REFERENCES "ImpactAnalysisRun"("id", "scopeId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImpactFinding_affectedNodeId_scopeId_fkey"
      FOREIGN KEY ("affectedNodeId", "scopeId") REFERENCES "GraphNode"("id", "scopeId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ImpactFinding_analysisId_affectedNodeId_key"
  ON "ImpactFinding" ("analysisId", "affectedNodeId");
CREATE INDEX "ImpactFinding_analysisId_sortRank_idx"
  ON "ImpactFinding" ("analysisId", "sortRank");
CREATE INDEX "ImpactFinding_analysisId_isDirect_depth_idx"
  ON "ImpactFinding" ("analysisId", "isDirect", "depth");
CREATE INDEX "ImpactFinding_scopeId_affectedNodeId_idx"
  ON "ImpactFinding" ("scopeId", "affectedNodeId");
