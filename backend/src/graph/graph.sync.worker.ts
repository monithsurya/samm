import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { GraphIntegrationError } from './graph.errors.js';
import { GraphSyncPersistence } from './graph.sync.persistence.js';
import { GraphSyncService } from './graph.sync.service.js';

const POLL_INTERVAL_MS = 2_000;
const HEARTBEAT_INTERVAL_MS = 25_000;

@Injectable()
export class GraphSyncWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GraphSyncWorker.name);
  private readonly workerId = randomUUID();
  private readonly service: GraphSyncService;
  private readonly persistence: GraphSyncPersistence;
  private active = false;

  constructor(service: GraphSyncService, persistence: GraphSyncPersistence) {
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
        const jobId = await this.persistence.claimNextJob(this.workerId);
        if (!jobId) {
          await this.delay(POLL_INTERVAL_MS);
          continue;
        }

        let heartbeatPending = false;
        const heartbeat = setInterval(() => {
          if (heartbeatPending) return;
          heartbeatPending = true;
          void this.persistence.heartbeat(jobId, this.workerId)
            .then((renewed) => {
              if (!renewed) this.logger.warn('Unified graph sync worker lease was lost.');
            })
            .catch(() => this.logger.warn('Unified graph sync worker lease could not be renewed.'))
            .finally(() => { heartbeatPending = false; });
        }, HEARTBEAT_INTERVAL_MS);

        try {
          await this.service.processJob(jobId, this.workerId);
        } catch (error) {
          try {
            await this.service.retryOrFail(jobId, this.workerId, error);
          } catch (persistError) {
            this.logger.error(`Unified graph sync job could not be finalized (${this.safeCategory(persistError)}).`);
          }
        } finally {
          clearInterval(heartbeat);
        }
      } catch (error) {
        this.logger.warn(`Unified graph sync worker could not claim a job (${this.safeCategory(error)}).`);
        await this.delay(POLL_INTERVAL_MS);
      }
    }
  }

  private safeCategory(error: unknown): string {
    return error instanceof GraphIntegrationError ? error.category : 'graph_persistence_error';
  }

  private delay(milliseconds: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }
}
