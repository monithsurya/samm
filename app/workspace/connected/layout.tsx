import type { Metadata } from "next";
import { NexusShell } from "@/components/nexus/nexus-shell";

export const metadata: Metadata = {
  title: "Mnema Nexus | Change Intelligence",
  description: "Understand organizational context, system dependencies, and the impact of change.",
};

export default function ConnectedWorkspaceLayout({ children }: { children: React.ReactNode }) {
  return <NexusShell>{children}</NexusShell>;
}
