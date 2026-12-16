export type ScenarioErrorCategory =
  | 'invalid_scenario_request'
  | 'scenario_not_found'
  | 'scenario_node_not_found'
  | 'scenario_analysis_not_found'
  | 'scenario_analysis_incomplete'
  | 'scenario_has_immutable_analyses'
  | 'scenario_limit_exceeded'
  | 'scenario_conflict'
  | 'scenario_persistence_error';

export class ScenarioIntegrationError extends Error {
  readonly category: ScenarioErrorCategory;

  constructor(category: ScenarioErrorCategory) {
    super(category);
    this.name = 'ScenarioIntegrationError';
    this.category = category;
  }
}
