import {
  Catch,
  HttpStatus,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { ScenarioIntegrationError } from './scenarios.errors.js';

const STATUS_BY_CATEGORY: Record<ScenarioIntegrationError['category'], number> = {
  invalid_scenario_request: HttpStatus.BAD_REQUEST,
  scenario_not_found: HttpStatus.NOT_FOUND,
  scenario_node_not_found: HttpStatus.NOT_FOUND,
  scenario_analysis_not_found: HttpStatus.NOT_FOUND,
  scenario_analysis_incomplete: HttpStatus.CONFLICT,
  scenario_has_immutable_analyses: HttpStatus.CONFLICT,
  scenario_limit_exceeded: HttpStatus.UNPROCESSABLE_ENTITY,
  scenario_conflict: HttpStatus.CONFLICT,
  scenario_persistence_error: HttpStatus.INTERNAL_SERVER_ERROR,
};

@Catch(ScenarioIntegrationError)
export class ScenarioExceptionFilter implements ExceptionFilter<ScenarioIntegrationError> {
  catch(exception: ScenarioIntegrationError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{
      status(code: number): { json(body: unknown): void };
    }>();
    const status = STATUS_BY_CATEGORY[exception.category];
    response.status(status).json({ statusCode: status, error: exception.category });
  }
}
