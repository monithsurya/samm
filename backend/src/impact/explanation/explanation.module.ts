import { Module } from '@nestjs/common';
import { GitHubAdminGuard } from '../../github/github.admin.guard.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ExplanationController } from './explanation.controller.js';
import { ExplanationExceptionFilter } from './explanation.exception-filter.js';
import { ExplanationPersistence } from './explanation.persistence.js';
import type { LlmReasoningProvider } from './explanation.provider.js';
import {
  ExplanationService,
  LLM_REASONING_PROVIDER_TOKEN,
} from './explanation.service.js';
import { GroqReasoningProvider } from './groq.provider.js';

@Module({
  imports: [PrismaModule],
  controllers: [ExplanationController],
  providers: [
    {
      provide: ExplanationPersistence,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new ExplanationPersistence(prisma),
    },
    {
      provide: LLM_REASONING_PROVIDER_TOKEN,
      useFactory: () => new GroqReasoningProvider(),
    },
    {
      provide: ExplanationService,
      inject: [ExplanationPersistence, LLM_REASONING_PROVIDER_TOKEN],
      useFactory: (persistence: ExplanationPersistence, provider: LlmReasoningProvider) =>
        new ExplanationService(persistence, provider),
    },
    GitHubAdminGuard,
    ExplanationExceptionFilter,
  ],
})
export class ExplanationModule {}
