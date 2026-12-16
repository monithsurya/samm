import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { ExplanationIntegrationError } from './explanation.errors.js';
import type {
  ExplanationJsonValue,
  ImpactExplanationPayload,
} from './explanation.types.js';

function toInputJson(value: unknown): Prisma.InputJsonValue {
  const cloned: unknown = JSON.parse(JSON.stringify(value));
  return cloned as Prisma.InputJsonValue;
}

export class ExplanationPersistence {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = prisma;
  }

  async getAnalysisWithFindings(scopeId: string, analysisId: string) {
    const run = await this.prisma.impactAnalysisRun.findUnique({
      where: { id_scopeId: { id: analysisId, scopeId } },
    });
    if (!run) throw new ExplanationIntegrationError('impact_analysis_not_found');
    if (run.status === 'RUNNING' || run.status === 'FAILED') {
      throw new ExplanationIntegrationError('impact_analysis_incomplete');
    }

    const findings = await this.prisma.impactFinding.findMany({
      where: { analysisId: run.id, scopeId },
      orderBy: { sortRank: 'asc' },
    });

    return { run, findings };
  }

  async assertAnalysisExists(scopeId: string, analysisId: string): Promise<void> {
    const run = await this.prisma.impactAnalysisRun.findUnique({
      where: { id_scopeId: { id: analysisId, scopeId } },
      select: { id: true },
    });
    if (!run) throw new ExplanationIntegrationError('impact_analysis_not_found');
  }

  async findCachedExplanation(params: {
    analysisId: string;
    scopeId: string;
    sourceFingerprint: string;
    model: string;
    promptVersion: string;
    schemaVersion: string;
  }) {
    return this.prisma.impactExplanation.findFirst({
      where: {
        analysisId: params.analysisId,
        scopeId: params.scopeId,
        sourceFingerprint: params.sourceFingerprint,
        model: params.model,
        promptVersion: params.promptVersion,
        schemaVersion: params.schemaVersion,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getLatestExplanation(scopeId: string, analysisId: string) {
    await this.assertAnalysisExists(scopeId, analysisId);
    const explanation = await this.prisma.impactExplanation.findFirst({
      where: { analysisId, scopeId },
      orderBy: { createdAt: 'desc' },
    });
    if (!explanation) throw new ExplanationIntegrationError('impact_explanation_not_found');
    return explanation;
  }

  async saveExplanation(params: {
    analysisId: string;
    scopeId: string;
    provider: string;
    model: string;
    promptVersion: string;
    schemaVersion: string;
    sourceFingerprint: string;
    reasoningEffort: string | null;
    explanation: ImpactExplanationPayload;
    metadata: Record<string, ExplanationJsonValue>;
  }) {
    try {
      return await this.prisma.impactExplanation.create({
        data: {
          analysisId: params.analysisId,
          scopeId: params.scopeId,
          provider: params.provider,
          model: params.model,
          promptVersion: params.promptVersion,
          schemaVersion: params.schemaVersion,
          sourceFingerprint: params.sourceFingerprint,
          reasoningEffort: params.reasoningEffort,
          explanation: toInputJson(params.explanation),
          metadata: toInputJson(params.metadata),
        },
      });
    } catch {
      throw new ExplanationIntegrationError('explanation_persistence_error');
    }
  }
}
