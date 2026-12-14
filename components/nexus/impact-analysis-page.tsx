import Link from "next/link";
import { ArrowRight, ShieldAlert } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { EmptyState, PageHeader } from "@/components/nexus/shared";

export function ImpactAnalysisPage() {
  return <main className={styles.pageContent}>
    <PageHeader
      eyebrow="CHANGE REVIEW / NEW"
      title="New Impact Analysis"
      description="Review the possible effects of a proposed change across your organization and systems."
      action={<Link className={styles.buttonQuiet} href="/workspace/connected/history">Analysis history <ArrowRight size={14} /></Link>}
    />
    <section className={styles.sectionCard} style={{ maxWidth: 760 }}>
      <EmptyState
        title="Connect a source to begin"
        description="An impact assessment needs organizational context and a mapped system architecture. Connect your sources before submitting a change proposal."
        action={<Link className={styles.buttonPrimary} href="/workspace/connected/connections"><ShieldAlert size={14} /> Manage connections <ArrowRight size={14} /></Link>}
      />
    </section>
  </main>;
}
