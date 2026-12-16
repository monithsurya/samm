import {
  Catch,
  HttpStatus,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { GitHubIntegrationError } from './github.errors.js';

const STATUS_BY_CATEGORY: Record<GitHubIntegrationError['category'], number> = {
  configuration: HttpStatus.SERVICE_UNAVAILABLE,
  invalid_installation_id: HttpStatus.BAD_REQUEST,
  invalid_repository_id: HttpStatus.BAD_REQUEST,
  unauthorized: HttpStatus.BAD_GATEWAY,
  forbidden: HttpStatus.FORBIDDEN,
  installation_not_found: HttpStatus.NOT_FOUND,
  repository_not_found: HttpStatus.NOT_FOUND,
  rate_limited: HttpStatus.SERVICE_UNAVAILABLE,
  upstream_unavailable: HttpStatus.BAD_GATEWAY,
  timeout: HttpStatus.GATEWAY_TIMEOUT,
  network_error: HttpStatus.BAD_GATEWAY,
  invalid_response: HttpStatus.BAD_GATEWAY,
  persistence_error: HttpStatus.INTERNAL_SERVER_ERROR,
  source_encryption_unconfigured: HttpStatus.SERVICE_UNAVAILABLE,
  source_decryption_failed: HttpStatus.INTERNAL_SERVER_ERROR,
  repository_too_large: HttpStatus.PAYLOAD_TOO_LARGE,
  ingestion_job_not_found: HttpStatus.NOT_FOUND,
  invalid_ingestion_request: HttpStatus.BAD_REQUEST,
  ingestion_conflict: HttpStatus.CONFLICT,
  code_analysis_job_not_found: HttpStatus.NOT_FOUND,
  code_analysis_snapshot_not_found: HttpStatus.NOT_FOUND,
  invalid_code_analysis_request: HttpStatus.BAD_REQUEST,
  code_analysis_conflict: HttpStatus.CONFLICT,
};

@Catch(GitHubIntegrationError)
export class GitHubExceptionFilter implements ExceptionFilter<GitHubIntegrationError> {
  catch(exception: GitHubIntegrationError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{
      status(code: number): { json(body: unknown): void };
    }>();
    const status = STATUS_BY_CATEGORY[exception.category];
    response.status(status).json({ statusCode: status, error: exception.category });
  }
}
