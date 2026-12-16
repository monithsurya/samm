CREATE TABLE "ImpactExplanation" (
    "id" TEXT NOT NULL,
    "analysisId" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT 'default',
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "schemaVersion" TEXT NOT NULL,
    "sourceFingerprint" TEXT NOT NULL,
    "reasoningEffort" TEXT,
    "explanation" JSONB NOT NULL,
    "metadata" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ImpactExplanation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ImpactExplanation_analysisId_scopeId_fkey"
      FOREIGN KEY ("analysisId", "scopeId") REFERENCES "ImpactAnalysisRun"("id", "scopeId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ImpactExplanation_analysisId_scopeId_createdAt_idx"
  ON "ImpactExplanation" ("analysisId", "scopeId", "createdAt");
CREATE INDEX "ImpactExplanation_cache_lookup_idx"
  ON "ImpactExplanation" ("analysisId", "sourceFingerprint", "model", "promptVersion", "createdAt");
