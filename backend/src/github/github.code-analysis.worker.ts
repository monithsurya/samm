import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { GitHubIntegrationError } from './github.errors.js';
import { CodeAnalysisPersistence } from './github.code-analysis.persistence.js';
import { GitHubCodeAnalysisService } from './github.code-analysis.service.js';

const POLL_INTERVAL_MS = 2_000;
const HEARTBEAT_INTERVAL_MS = 25_000;

@Injectable()
export class GitHubCodeAnalysisWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GitHubCodeAnalysisWorker.name);
  private readonly workerId = randomUUID();
  private readonly service: GitHubCodeAnalysisService;
  private readonly persistence: CodeAnalysisPersistence;
  private active = false;

  constructor(service: GitHubCodeAnalysisService, persistence: CodeAnalysisPersistence) {
    this.service = service;
    this.persistence = persistence;
  }

  onModuleInit(): void {
    this.active = true;
    void this.poll();
  }

  onModuleDestroy(): void {
    this.active = false;
  }

  private async poll(): Promise<void> {
    while (this.active) {
      try {
        const runId = await this.persistence.claimNextRun(this.workerId);
        if (!runId) {
          await this.delay(POLL_INTERVAL_MS);
          continue;
        }

        let heartbeatPending = false;
        const heartbeat = setInterval(() => {
          if (heartbeatPending) return;
          heartbeatPending = true;
          void this.persistence.heartbeat(runId, this.workerId)
            .then((renewed) => {
              if (!renewed) this.logger.warn('GitHub code analysis worker lease was lost.');
            })
            .catch(() => this.logger.warn('GitHub code analysis worker lease could not be renewed.'))
            .finally(() => { heartbeatPending = false; });
        }, HEARTBEAT_INTERVAL_MS);

        try {
          await this.service.processRun(runId, this.workerId);
        } catch (error) {
          try {
            await this.service.retryOrFail(runId, this.workerId, error);
          } catch (persistError) {
            this.logger.error(`GitHub code analysis run could not be finalized (${this.safeCategory(persistError)}).`);
          }
        } finally {
          clearInterval(heartbeat);
        }
      } catch (error) {
        this.logger.warn(`GitHub code analysis worker could not claim a run (${this.safeCategory(error)}).`);
        await this.delay(POLL_INTERVAL_MS);
      }
    }
  }

  private safeCategory(error: unknown): string {
    return error instanceof GitHubIntegrationError ? error.category : 'persistence_error';
  }

  private delay(milliseconds: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }
}
