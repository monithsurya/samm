import Link from "next/link";
import { ArrowRight, FileClock } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { EmptyState, PageHeader } from "@/components/nexus/shared";

export function AnalysisHistoryPage() {
  return <main className={styles.pageContent}>
    <PageHeader eyebrow="CHANGE REVIEW / HISTORY" title="Analysis History" description="Find and revisit completed change assessments." action={<Link className={styles.buttonQuiet} href="/workspace/connected/reports">Impact Reports <ArrowRight size={14} /></Link>} />
    <section className={styles.sectionCard}>
      <EmptyState
        title="No analyses yet"
        description="Completed assessments will be collected here. Connect your organizational and technical sources to begin."
        action={<Link className={styles.buttonPrimary} href="/workspace/connected/connections"><FileClock size={14} /> Manage connections <ArrowRight size={14} /></Link>}
      />
    </section>
  </main>;
}
