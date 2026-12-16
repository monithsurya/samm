import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { GitHubAdminGuard } from '../github/github.admin.guard.js';
import {
  parseAnalyzeImpactDto,
  parseFindingsQueryDto,
  parseImpactIdentifier,
  parseImpactScopeId,
} from './impact.dto.js';
import { ImpactExceptionFilter } from './impact.exception-filter.js';
import { ImpactService } from './impact.service.js';

@Controller('impact')
@UseGuards(GitHubAdminGuard)
@UseFilters(ImpactExceptionFilter)
export class ImpactController {
  constructor(private readonly impactService: ImpactService) {}

  @Post('analyze')
  analyze(
    @Body() body: unknown,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    const dto = parseAnalyzeImpactDto(body, rawScopeId);
    return this.impactService.analyze(dto);
  }

  @Get('policy')
  getPolicy() {
    return this.impactService.getPolicy();
  }

  @Get('analyses/:analysisId')
  getAnalysis(
    @Param('analysisId') rawAnalysisId: string,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    return this.impactService.getAnalysis(
      parseImpactScopeId(rawScopeId),
      parseImpactIdentifier(rawAnalysisId),
    );
  }

  @Get('analyses/:analysisId/findings')
  listFindings(
    @Param('analysisId') rawAnalysisId: string,
    @Query('scopeId') rawScopeId?: string | string[],
    @Query('isDirect') rawIsDirect?: string | string[],
    @Query('classification') rawClassification?: string | string[],
    @Query('triageBand') rawTriageBand?: string | string[],
    @Query('requiresManualReview') rawRequiresManualReview?: string | string[],
    @Query('cursor') rawCursor?: string | string[],
    @Query('limit') rawLimit?: string | string[],
  ) {
    const query = parseFindingsQueryDto({
      scopeId: rawScopeId,
      analysisId: rawAnalysisId,
      isDirect: rawIsDirect,
      classification: rawClassification,
      triageBand: rawTriageBand,
      requiresManualReview: rawRequiresManualReview,
      cursor: rawCursor,
      limit: rawLimit,
    });
    return this.impactService.listFindings(query);
  }
}
