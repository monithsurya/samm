import { AnalysisHistoryPage } from "@/components/nexus/analysis-history-page";
import { DependencyMapPage } from "@/components/nexus/dependency-map-page";
import { ConnectionsPage } from "@/components/nexus/connections-page";
import { ImpactAnalysisPage } from "@/components/nexus/impact-analysis-page";
import { ReportsPage } from "@/components/nexus/reports-page";
import { ScenarioLabPage } from "@/components/nexus/scenario-lab-page";
import { SettingsPage } from "@/components/nexus/settings-page";

const pages = {
  analysis: ImpactAnalysisPage,
  "dependency-map": DependencyMapPage,
  reports: ReportsPage,
  scenarios: ScenarioLabPage,
  history: AnalysisHistoryPage,
  connections: ConnectionsPage,
  settings: SettingsPage,
} as const;

export function NexusSectionPage({ section }: { section: string }) {
  const Page = pages[section as keyof typeof pages];
  if (!Page) return null;
  return <Page />;
}
