import Link from "next/link";
import { ArrowRight, Network } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { EmptyState, PageHeader } from "@/components/nexus/shared";

export function DependencyMapPage() {
  return <main className={styles.pageContent}>
    <PageHeader eyebrow="SYSTEMS / DEPENDENCIES" title="Dependency Map" description="Explore how your services, data stores, and infrastructure relate to one another." />
    <section className={styles.sectionCard}>
      <EmptyState
        title="No systems mapped yet"
        description="Connect a repository or another technical source to build a dependency map for your workspace."
        action={<Link className={styles.buttonPrimary} href="/workspace/connected/connections"><Network size={14} /> Manage connections <ArrowRight size={14} /></Link>}
      />
    </section>
  </main>;
}
