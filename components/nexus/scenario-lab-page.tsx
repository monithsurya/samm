import Link from "next/link";
import { ArrowRight, GitCompareArrows } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { EmptyState, PageHeader } from "@/components/nexus/shared";

export function ScenarioLabPage() {
  return <main className={styles.pageContent}>
    <PageHeader eyebrow="DECISION SUPPORT / SCENARIOS" title="Scenario Lab" description="Compare possible approaches and understand their trade-offs before committing to a change." />
    <section className={styles.sectionCard}>
      <EmptyState
        title="No scenarios to compare"
        description="Create scenarios after your workspace has organizational context and a system dependency map."
        action={<Link className={styles.buttonPrimary} href="/workspace/connected/connections"><GitCompareArrows size={14} /> Connect a source <ArrowRight size={14} /></Link>}
      />
    </section>
  </main>;
}
