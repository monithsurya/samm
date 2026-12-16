export type GraphErrorCategory =
  | 'invalid_graph_request'
  | 'graph_node_not_found'
  | 'graph_sync_job_not_found'
  | 'graph_sync_conflict'
  | 'graph_repository_not_found'
  | 'graph_persistence_error';

export class GraphIntegrationError extends Error {
  readonly category: GraphErrorCategory;

  constructor(category: GraphErrorCategory) {
    super(category);
    this.name = 'GraphIntegrationError';
    this.category = category;
  }
}
