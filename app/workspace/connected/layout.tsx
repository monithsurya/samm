import type { Metadata } from "next";
import "@xyflow/react/dist/style.css";
import { NexusShell } from "@/components/nexus/nexus-shell";

export const metadata: Metadata = {
  title: "Mnema Nexus | Change Intelligence",
  description: "Explore illustrative organizational context, system dependencies, and change scenarios in the Mnema Nexus frontend demo.",
};

export default function ConnectedWorkspaceLayout({ children }: { children: React.ReactNode }) {
  return <NexusShell>{children}</NexusShell>;
}
