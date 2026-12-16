import {
  Catch,
  HttpStatus,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { ImpactIntegrationError } from './impact.errors.js';

const STATUS_BY_CATEGORY: Record<ImpactIntegrationError['category'], number> = {
  invalid_impact_request: HttpStatus.BAD_REQUEST,
  impact_node_not_found: HttpStatus.NOT_FOUND,
  impact_analysis_not_found: HttpStatus.NOT_FOUND,
  impact_scope_conflict: HttpStatus.CONFLICT,
  impact_persistence_error: HttpStatus.INTERNAL_SERVER_ERROR,
};

@Catch(ImpactIntegrationError)
export class ImpactExceptionFilter implements ExceptionFilter<ImpactIntegrationError> {
  catch(exception: ImpactIntegrationError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{
      status(code: number): { json(body: unknown): void };
    }>();
    const status = STATUS_BY_CATEGORY[exception.category];
    response.status(status).json({ statusCode: status, error: exception.category });
  }
}
