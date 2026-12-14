import type { ReactNode } from "react";
import { Info } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";

export function PageHeader({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className={styles.pageHeader}>
      <div>
        <p className={styles.pageEyebrow}>{eyebrow}</p>
        <h1>{title}</h1>
        <p className={styles.pageDescription}>{description}</p>
      </div>
      {action && <div className={styles.pageHeaderAction}>{action}</div>}
    </div>
  );
}

export function StatusBadge({ children }: { children: ReactNode }) {
  return <span className={`${styles.statusBadge} ${styles.statusNeutral}`}>{children}</span>;
}

export function EmptyState({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return (
    <div className={styles.emptyState}>
      <span><Info size={16} aria-hidden="true" /></span>
      <div><strong>{title}</strong><p>{description}</p>{action}</div>
    </div>
  );
}

export function SectionCard({ title, description, children, action }: { title: string; description?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className={styles.sectionCard}>
      <div className={styles.sectionTitleRow}>
        <div><h2>{title}</h2>{description && <p>{description}</p>}</div>
        {action}
      </div>
      {children}
    </section>
  );
}
