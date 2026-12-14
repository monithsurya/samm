import Link from "next/link";
import { ArrowRight, FileText } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { EmptyState, PageHeader } from "@/components/nexus/shared";

export function ReportsPage() {
  return <main className={styles.pageContent}>
    <PageHeader eyebrow="CHANGE REVIEW / REPORT LIBRARY" title="Impact Reports" description="Review findings and supporting evidence from completed impact analyses." action={<Link className={styles.buttonQuiet} href="/workspace/connected/history">Analysis History <ArrowRight size={14} /></Link>} />
    <section className={styles.sectionCard}>
      <EmptyState
        title="No reports yet"
        description="Reports will appear here after an impact analysis has been completed. Connect your sources to get started."
        action={<Link className={styles.buttonPrimary} href="/workspace/connected/connections"><FileText size={14} /> Connect a source <ArrowRight size={14} /></Link>}
      />
    </section>
  </main>;
}
