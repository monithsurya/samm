import {
  Catch,
  HttpStatus,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { ExplanationIntegrationError } from './explanation.errors.js';

const STATUS_BY_CATEGORY: Record<ExplanationIntegrationError['category'], number> = {
  invalid_explanation_request: HttpStatus.BAD_REQUEST,
  impact_analysis_not_found: HttpStatus.NOT_FOUND,
  impact_explanation_not_found: HttpStatus.NOT_FOUND,
  impact_analysis_incomplete: HttpStatus.CONFLICT,
  explanation_context_too_large: HttpStatus.UNPROCESSABLE_ENTITY,
  llm_provider_not_configured: HttpStatus.SERVICE_UNAVAILABLE,
  llm_provider_auth_failed: HttpStatus.BAD_GATEWAY,
  llm_provider_rate_limited: HttpStatus.TOO_MANY_REQUESTS,
  llm_provider_timeout: HttpStatus.GATEWAY_TIMEOUT,
  llm_provider_unavailable: HttpStatus.BAD_GATEWAY,
  llm_invalid_response: HttpStatus.BAD_GATEWAY,
  llm_invalid_evidence_reference: HttpStatus.BAD_GATEWAY,
  explanation_persistence_error: HttpStatus.INTERNAL_SERVER_ERROR,
};

@Catch(ExplanationIntegrationError)
export class ExplanationExceptionFilter implements ExceptionFilter<ExplanationIntegrationError> {
  catch(exception: ExplanationIntegrationError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{
      status(code: number): { json(body: unknown): void };
    }>();
    const status = STATUS_BY_CATEGORY[exception.category];
    response.status(status).json({
      statusCode: status,
      error: exception.category,
      ...(exception.retryAfterMs !== undefined ? { retryAfterMs: exception.retryAfterMs } : {}),
    });
  }
}
