import type { ReactNode } from "react";
import { FlaskConical, Info } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { demoEnvironment } from "@/lib/nexus-demo-data";

export function DemoBanner({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`${styles.demoBanner} ${compact ? styles.demoBannerCompact : ""}`} role="note">
      <FlaskConical size={14} aria-hidden="true" />
      <span><strong>{demoEnvironment.environmentLabel}</strong>{!compact && ` · ${demoEnvironment.notice}`}</span>
    </div>
  );
}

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

export function SectionHeading({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <div className={styles.sectionTitleRow}>
      <div><h2>{title}</h2>{description && <p>{description}</p>}</div>
      {action}
    </div>
  );
}

export function StatusBadge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "high" | "moderate" | "low" | "preview" }) {
  const toneClass = {
    neutral: styles.statusNeutral,
    high: styles.statusHigh,
    moderate: styles.statusModerate,
    low: styles.statusLow,
    preview: styles.statusPreview,
  }[tone];
  return <span className={`${styles.statusBadge} ${toneClass}`}>{children}</span>;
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
      <SectionHeading title={title} description={description} action={action} />
      {children}
    </section>
  );
}
