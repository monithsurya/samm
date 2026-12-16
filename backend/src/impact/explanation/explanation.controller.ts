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
import { GitHubAdminGuard } from '../../github/github.admin.guard.js';
import {
  parseExplanationAnalysisId,
  parseExplanationScopeId,
  parseGenerateExplanationDto,
} from './explanation.dto.js';
import { ExplanationExceptionFilter } from './explanation.exception-filter.js';
import { ExplanationService } from './explanation.service.js';

@Controller('impact/analyses/:analysisId/explanation')
@UseGuards(GitHubAdminGuard)
@UseFilters(ExplanationExceptionFilter)
export class ExplanationController {
  constructor(private readonly explanationService: ExplanationService) {}

  @Post()
  generate(
    @Param('analysisId') rawAnalysisId: string,
    @Query('scopeId') rawScopeId?: string | string[],
    @Body() body?: unknown,
  ) {
    const dto = parseGenerateExplanationDto({
      analysisId: rawAnalysisId,
      rawScopeId,
      body,
    });
    return this.explanationService.generateExplanation(dto);
  }

  @Get()
  getLatest(
    @Param('analysisId') rawAnalysisId: string,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    return this.explanationService.getExplanation(
      parseExplanationScopeId(rawScopeId),
      parseExplanationAnalysisId(rawAnalysisId),
    );
  }
}
