export type ImpactErrorCategory =
  | 'invalid_impact_request'
  | 'impact_node_not_found'
  | 'impact_analysis_not_found'
  | 'impact_scope_conflict'
  | 'impact_persistence_error';

export class ImpactIntegrationError extends Error {
  readonly category: ImpactErrorCategory;

  constructor(category: ImpactErrorCategory) {
    super(category);
    this.name = 'ImpactIntegrationError';
    this.category = category;
  }
}
