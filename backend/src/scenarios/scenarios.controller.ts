import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { GitHubAdminGuard } from '../github/github.admin.guard.js';
import { ScenariosComparisonService } from './scenarios.comparison.service.js';
import {
  parseAnalyzeScenarioDto,
  parseCompareScenariosDto,
  parseCreateScenarioDto,
  parseScenarioCursor,
  parseScenarioId,
  parseScenarioLimit,
  parseScenarioScopeId,
  parseScenarioStatus,
  parseUpdateScenarioDto,
} from './scenarios.dto.js';
import { ScenarioIntegrationError } from './scenarios.errors.js';
import { ScenarioExceptionFilter } from './scenarios.exception-filter.js';
import { ScenariosService } from './scenarios.service.js';

function parseSearchQuery(raw: string | string[] | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > 200) {
    throw new ScenarioIntegrationError('invalid_scenario_request');
  }
  return trimmed;
}

@Controller('scenarios')
@UseGuards(GitHubAdminGuard)
@UseFilters(ScenarioExceptionFilter)
export class ScenariosController {
  constructor(
    private readonly scenariosService: ScenariosService,
    private readonly comparisonService: ScenariosComparisonService,
  ) {}

  @Post()
  createScenario(
    @Body() body: unknown,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    const dto = parseCreateScenarioDto(body, rawScopeId);
    return this.scenariosService.createScenario(dto);
  }

  @Get()
  listScenarios(
    @Query('scopeId') rawScopeId?: string | string[],
    @Query('status') rawStatus?: string | string[],
    @Query('q') rawQuery?: string | string[],
    @Query('cursor') rawCursor?: string | string[],
    @Query('limit') rawLimit?: string | string[],
  ) {
    return this.scenariosService.listScenarios({
      scopeId: parseScenarioScopeId(rawScopeId),
      status: parseScenarioStatus(rawStatus),
      q: parseSearchQuery(rawQuery),
      cursor: parseScenarioCursor(rawCursor),
      limit: parseScenarioLimit(rawLimit),
    });
  }

  @Post('compare')
  compareScenarios(
    @Body() body: unknown,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    const dto = parseCompareScenariosDto(body, rawScopeId);
    return this.comparisonService.compare(dto);
  }

  @Get(':scenarioId')
  getScenario(
    @Param('scenarioId') rawScenarioId: string,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    return this.scenariosService.getScenario(
      parseScenarioScopeId(rawScopeId),
      parseScenarioId(rawScenarioId),
    );
  }

  @Patch(':scenarioId')
  updateScenario(
    @Param('scenarioId') rawScenarioId: string,
    @Body() body: unknown,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    const dto = parseUpdateScenarioDto(rawScenarioId, body, rawScopeId);
    return this.scenariosService.updateScenario(dto);
  }

  @Delete(':scenarioId')
  deleteScenario(
    @Param('scenarioId') rawScenarioId: string,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    return this.scenariosService.deleteScenario(
      parseScenarioScopeId(rawScopeId),
      parseScenarioId(rawScenarioId),
    );
  }

  @Post(':scenarioId/analyze')
  analyzeScenario(
    @Param('scenarioId') rawScenarioId: string,
    @Body() body: unknown,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    const dto = parseAnalyzeScenarioDto(rawScenarioId, body, rawScopeId);
    return this.scenariosService.analyzeScenario(dto);
  }

  @Get(':scenarioId/analyses/:analysisId')
  getScenarioAnalysis(
    @Param('scenarioId') rawScenarioId: string,
    @Param('analysisId') rawAnalysisId: string,
    @Query('scopeId') rawScopeId?: string | string[],
  ) {
    return this.scenariosService.getScenarioAnalysis(
      parseScenarioScopeId(rawScopeId),
      parseScenarioId(rawScenarioId),
      parseScenarioId(rawAnalysisId),
    );
  }

  @Get(':scenarioId/analyses')
  listScenarioAnalyses(
    @Param('scenarioId') rawScenarioId: string,
    @Query('scopeId') rawScopeId?: string | string[],
    @Query('cursor') rawCursor?: string | string[],
    @Query('limit') rawLimit?: string | string[],
  ) {
    return this.scenariosService.listScenarioAnalyses({
      scopeId: parseScenarioScopeId(rawScopeId),
      scenarioId: parseScenarioId(rawScenarioId),
      cursor: parseScenarioCursor(rawCursor),
      limit: parseScenarioLimit(rawLimit),
    });
  }
}
