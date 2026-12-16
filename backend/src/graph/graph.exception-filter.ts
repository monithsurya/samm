import {
  Catch,
  HttpStatus,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { GraphIntegrationError } from './graph.errors.js';

const STATUS_BY_CATEGORY: Record<GraphIntegrationError['category'], number> = {
  invalid_graph_request: HttpStatus.BAD_REQUEST,
  graph_node_not_found: HttpStatus.NOT_FOUND,
  graph_sync_job_not_found: HttpStatus.NOT_FOUND,
  graph_repository_not_found: HttpStatus.NOT_FOUND,
  graph_sync_conflict: HttpStatus.CONFLICT,
  graph_persistence_error: HttpStatus.INTERNAL_SERVER_ERROR,
};

@Catch(GraphIntegrationError)
export class GraphExceptionFilter implements ExceptionFilter<GraphIntegrationError> {
  catch(exception: GraphIntegrationError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{
      status(code: number): { json(body: unknown): void };
    }>();
    const status = STATUS_BY_CATEGORY[exception.category];
    response.status(status).json({ statusCode: status, error: exception.category });
  }
}
