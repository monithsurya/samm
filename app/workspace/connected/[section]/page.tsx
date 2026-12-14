import { notFound } from "next/navigation";
import { NexusSectionPage } from "@/components/nexus/nexus-section-page";

const sections = ["analysis", "dependency-map", "reports", "scenarios", "history", "connections", "settings"];
export const dynamicParams = false;

export function generateStaticParams() {
  return sections.map((section) => ({ section }));
}

export default async function ConnectedWorkspaceSection({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (!sections.includes(section)) notFound();
  return <NexusSectionPage section={section} />;
}
