export type ComponentId =
  | "frontend"
  | "gateway"
  | "backend"
  | "database"
  | "identity"
  | "payments"
  | "cloud"
  | "ai";

export type SystemComponent = {
  id: ComponentId;
  name: string;
  type: string;
  project: string;
  description: string;
  position: { x: number; y: number };
};

export type SystemRelationship = {
  id: string;
  source: ComponentId;
  target: ComponentId;
  label: string;
  description: string;
};

export type DemoRisk = { title: string; detail: string; severity: "High" | "Moderate" | "Low" };

export type DemoReport = {
  id: string;
  title: string;
  project: string;
  date: string;
  status: string;
  risk: "High" | "Moderate" | "Low";
  directComponentIds: ComponentId[];
  indirectComponentIds: ComponentId[];
  summary: string;
  proposedChange: string;
  risks: DemoRisk[];
  confidence: string;
  unknowns: string[];
  validation: string[];
  considerations: string[];
};

export type SavedDemoAnalysis = {
  id: "latest";
  title: string;
  description: string;
  category: string;
  project: string;
  changedComponentIds: ComponentId[];
  reason: string;
  constraints: string;
  configuration: { direct: boolean; extended: boolean; risk: boolean; evidence: boolean };
  createdAt: string;
  risk: "High" | "Moderate" | "Low";
  directComponentIds: ComponentId[];
  indirectComponentIds: ComponentId[];
};

export type DemoScenario = {
  id: string;
  title: string;
  summary: string;
  impact: string;
  risks: string;
  complexity: string;
  componentIds: ComponentId[];
  operations: string;
  tradeoffs: string;
};

export const demoEnvironment = {
  organization: "Northstar Systems",
  workspace: "Nexus workspace",
  environmentLabel: "DEMO ENVIRONMENT",
  notice: "All organization names, values, reports, and architecture shown here are illustrative demo data.",
};

export const systemComponents: SystemComponent[] = [
  {
    id: "frontend",
    name: "Frontend Application",
    type: "Web application",
    project: "Core Platform",
    description: "Browser client that calls the public API and renders workspace experiences.",
    position: { x: 0, y: 220 },
  },
  {
    id: "gateway",
    name: "API Gateway",
    type: "API routing",
    project: "Core Platform",
    description: "Terminates client requests, applies routing policies, and forwards traffic to platform services.",
    position: { x: 200, y: 220 },
  },
  {
    id: "identity",
    name: "Authentication Service",
    type: "Identity service",
    project: "Identity Services",
    description: "Validates access tokens and resolves workspace membership for incoming requests.",
    position: { x: 400, y: 0 },
  },
  {
    id: "backend",
    name: "Backend Service",
    type: "Application service",
    project: "Core Platform",
    description: "Implements workspace APIs and coordinates data, payments, and AI-assisted workflows.",
    position: { x: 400, y: 210 },
  },
  {
    id: "ai",
    name: "AI Service",
    type: "Model service",
    project: "Data & AI Workbench",
    description: "Provides generated summaries to selected backend workflows using a configured model endpoint.",
    position: { x: 600, y: 30 },
  },
  {
    id: "payments",
    name: "Payment Service",
    type: "Domain service",
    project: "Commerce",
    description: "Processes payment events and records transaction references for the core platform.",
    position: { x: 600, y: 290 },
  },
  {
    id: "database",
    name: "PostgreSQL Database",
    type: "Relational database",
    project: "Data Platform",
    description: "Stores workspace records, identity mappings, payment references, and application state.",
    position: { x: 800, y: 180 },
  },
  {
    id: "cloud",
    name: "Cloud Infrastructure",
    type: "Infrastructure",
    project: "Platform Infrastructure",
    description: "Hosts the backend, payment, and AI workloads in the illustrative production environment.",
    position: { x: 600, y: 500 },
  },
];

export const systemRelationships: SystemRelationship[] = [
  { id: "frontend-gateway", source: "frontend", target: "gateway", label: "HTTPS", description: "Browser requests enter through the public API gateway over HTTPS." },
  { id: "gateway-backend", source: "gateway", target: "backend", label: "REST API", description: "The gateway forwards authenticated application requests to the backend service." },
  { id: "gateway-identity", source: "gateway", target: "identity", label: "Token check", description: "The gateway asks the authentication service to validate access tokens." },
  { id: "backend-database", source: "backend", target: "database", label: "SQL reads/writes", description: "The backend reads and writes workspace and application records in PostgreSQL." },
  { id: "identity-database", source: "identity", target: "database", label: "SQL reads", description: "The authentication service reads identity and membership mappings from PostgreSQL." },
  { id: "backend-payments", source: "backend", target: "payments", label: "Service call", description: "The backend delegates payment operations to the payment service." },
  { id: "payments-database", source: "payments", target: "database", label: "SQL writes", description: "The payment service stores transaction references and processing state in PostgreSQL." },
  { id: "backend-ai", source: "backend", target: "ai", label: "Model request", description: "Selected backend workflows send summary requests to the AI service." },
  { id: "backend-cloud", source: "backend", target: "cloud", label: "Hosted on", description: "The backend workload runs on the shared cloud infrastructure." },
  { id: "payments-cloud", source: "payments", target: "cloud", label: "Hosted on", description: "The payment workload runs on the shared cloud infrastructure." },
  { id: "ai-cloud", source: "ai", target: "cloud", label: "Hosted on", description: "The AI integration workload runs on the shared cloud infrastructure." },
];

export const demoReports: DemoReport[] = [
  {
    id: "postgres-mongodb",
    title: "Replace PostgreSQL with MongoDB",
    project: "Data Platform",
    date: "2026-12-14 · sample",
    status: "Completed · demo",
    risk: "High",
    directComponentIds: ["database", "backend", "identity", "payments"],
    indirectComponentIds: ["gateway", "frontend"],
    summary: "This illustrative migration would touch the shared data store and the three services that read or write its records. API routes and the browser client may require follow-up validation through those service dependencies.",
    proposedChange: "Replace the relational PostgreSQL store with a document-oriented MongoDB deployment for the Northstar Systems sample workspace.",
    risks: [
      { title: "Data model and query changes", detail: "Relational joins and transactional assumptions may need redesign across the backend, identity, and payment paths.", severity: "High" },
      { title: "Migration and rollback complexity", detail: "The sample dependency graph does not include a migration pipeline or a tested rollback path.", severity: "High" },
      { title: "Service contract drift", detail: "Changes to persistence behavior may alter response or consistency expectations upstream.", severity: "Moderate" },
    ],
    confidence: "Illustrative confidence: medium. The sample graph identifies service relationships, but does not contain schemas, query traces, or deployment configuration.",
    unknowns: ["Table and document schemas are not represented.", "Traffic patterns and read/write volumes are not available.", "No migration tooling, backup policy, or recovery objectives are included."],
    validation: ["Inventory queries and constraints used by each downstream service.", "Test transactional workflows for payments and identity mappings.", "Rehearse a data migration and rollback using a representative copy.", "Verify API response behavior and latency with the frontend integration."],
    considerations: ["Define an ownership plan for data conversion and backfill.", "Keep an explicit rollback decision point in the deployment plan.", "Coordinate service contract changes with the API gateway and frontend owners."],
  },
  {
    id: "cloud-region-failover",
    title: "Add a secondary cloud region",
    project: "Platform Infrastructure",
    date: "2026-12-08 · sample",
    status: "Review · demo",
    risk: "Moderate",
    directComponentIds: ["cloud", "backend", "payments", "ai"],
    indirectComponentIds: ["gateway", "database", "frontend"],
    summary: "The illustrative failover change affects workloads hosted on the shared cloud platform. The data layer and API entry path need validation because their multi-region behavior is not represented in this sample graph.",
    proposedChange: "Deploy selected Northstar Systems workloads in a secondary cloud region and document a failover procedure.",
    risks: [
      { title: "State replication gaps", detail: "Database replication and conflict handling are outside the available sample context.", severity: "High" },
      { title: "Routing and recovery behavior", detail: "The gateway's region selection and failback policy need to be verified before rollout.", severity: "Moderate" },
    ],
    confidence: "Illustrative confidence: low. Hosting relationships are represented, but no deployment topology or recovery objectives are available.",
    unknowns: ["Data replication mode and recovery point objective are unknown.", "No DNS, load balancing, or failover automation is shown."],
    validation: ["Confirm data replication and recovery objectives with service owners.", "Exercise a region failure in a non-production environment.", "Measure failover and failback behavior for gateway and payment requests."],
    considerations: ["Assign operational ownership for the failover runbook.", "Document region-specific secrets, networking, and service limits."],
  },
  {
    id: "ai-model-update",
    title: "Update the summary model endpoint",
    project: "Data & AI Workbench",
    date: "2026-12-02 · sample",
    status: "Draft · demo",
    risk: "Low",
    directComponentIds: ["ai", "backend"],
    indirectComponentIds: ["gateway", "frontend"],
    summary: "This illustrative model endpoint update is connected to the backend summary workflow. The API and user experience may be affected if output format, latency, or error behavior changes.",
    proposedChange: "Point the sample AI service at a newer model endpoint for workspace summary requests.",
    risks: [
      { title: "Output compatibility", detail: "A response schema or quality change could affect backend parsing and frontend summaries.", severity: "Moderate" },
      { title: "Latency and availability", detail: "The new endpoint's performance and rate limits are not included in this sample.", severity: "Low" },
    ],
    confidence: "Illustrative confidence: medium. The call path is represented, but model contracts and evaluation results are not available.",
    unknowns: ["No model evaluation set or quality threshold is provided.", "Rate limits, latency targets, and fallback behavior are not represented."],
    validation: ["Run a representative evaluation set against the new endpoint.", "Verify response schema handling and timeout behavior.", "Confirm the fallback path before enabling the new model."],
    considerations: ["Roll out to a small traffic segment before broader use.", "Keep endpoint selection configurable during the transition."],
  },
];

export const demoMetrics = [
  { label: "Components discovered", value: systemComponents.length, note: "Illustrative system inventory" },
  { label: "Dependencies mapped", value: systemRelationships.length, note: "Illustrative relationships" },
  { label: "Analyses completed", value: demoReports.filter((report) => report.status.startsWith("Completed")).length, note: "Completed illustrative reports" },
  { label: "Potential risks identified", value: demoReports.reduce((total, report) => total + report.risks.length, 0), note: "Illustrative report risks" },
];

export const demoActivity = [
  { title: "Illustrative report added", detail: "Replace PostgreSQL with MongoDB", date: "2026-12-14 · sample", reportId: "postgres-mongodb" },
  { title: "Illustrative report added", detail: "Add a secondary cloud region", date: "2026-12-08 · sample", reportId: "cloud-region-failover" },
  { title: "Illustrative report added", detail: "Update the summary model endpoint", date: "2026-12-02 · sample", reportId: "ai-model-update" },
];

export const demoScenarios: DemoScenario[] = [
  {
    id: "mongodb",
    title: "Replace PostgreSQL with MongoDB",
    summary: "Move application persistence to a document database.",
    impact: "Requires persistence changes across backend, identity, and payment paths.",
    risks: "High · schema, transaction, and migration behavior need validation.",
    complexity: "High · data model and service contracts change.",
    componentIds: ["database", "backend", "identity", "payments", "gateway"],
    operations: "New backup, index, replication, and recovery procedures would be required.",
    tradeoffs: "Flexible document structures; more migration and consistency work across existing relational workflows.",
  },
  {
    id: "cockroachdb",
    title: "Move to CockroachDB",
    summary: "Adopt a distributed SQL database while retaining relational access patterns.",
    impact: "Touches shared data access and the services that rely on PostgreSQL semantics.",
    risks: "Moderate · SQL compatibility and distributed transaction behavior are unknown.",
    complexity: "High · topology, latency, and migration design require validation.",
    componentIds: ["database", "backend", "identity", "payments", "gateway"],
    operations: "Multi-region replication and operational alerting would need new ownership and runbooks.",
    tradeoffs: "Relational model continuity and distributed availability; additional operational and compatibility considerations.",
  },
  {
    id: "optimize-postgres",
    title: "Optimize the existing PostgreSQL architecture",
    summary: "Keep PostgreSQL and improve indexes, query plans, and read capacity.",
    impact: "Focused changes to database configuration and backend query paths.",
    risks: "Low to moderate · performance gains depend on workload measurements.",
    complexity: "Moderate · database tuning and query review are required.",
    componentIds: ["database", "backend", "identity", "payments"],
    operations: "Existing backup and recovery model remains, with additional query monitoring.",
    tradeoffs: "Preserves current data model and service contracts; may not address every scaling limit.",
  },
];

export const changeCategories = ["Database", "Infrastructure", "Architecture", "API", "AI/ML Model", "Workflow", "Team Structure", "Other"];

export const contextCategories = [
  { label: "Documents & knowledge", status: "Unavailable in preview" },
  { label: "Decisions", status: "Unavailable in preview" },
  { label: "Projects & tasks", status: "Unavailable in preview" },
  { label: "Workflows", status: "Unavailable in preview" },
  { label: "Technical dependencies", status: "Illustrative sample only" },
];

export function componentById(id: string) {
  return systemComponents.find((component) => component.id === id);
}

export function getImpactedComponents(changedIds: ComponentId[]) {
  const impacted = new Set<ComponentId>();
  const direct = new Set<ComponentId>();
  const queue = [...changedIds];

  while (queue.length) {
    const current = queue.shift();
    if (!current) continue;
    for (const relationship of systemRelationships) {
      if (relationship.target !== current || changedIds.includes(relationship.source) || impacted.has(relationship.source)) continue;
      impacted.add(relationship.source);
      if (systemRelationships.some((candidate) => candidate.target === relationship.source)) queue.push(relationship.source);
    }
  }

  for (const id of changedIds) {
    for (const relationship of systemRelationships) {
      if (relationship.target === id && !changedIds.includes(relationship.source)) direct.add(relationship.source);
    }
  }
  return {
    direct: [...direct],
    indirect: [...impacted].filter((id) => !direct.has(id)),
  };
}

export function getComponentRelationships(id: ComponentId) {
  return {
    dependsOn: systemRelationships.filter((relationship) => relationship.source === id),
    usedBy: systemRelationships.filter((relationship) => relationship.target === id),
  };
}
