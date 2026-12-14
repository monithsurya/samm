import Image from "next/image";
import Link from "next/link";
import { ArrowRight, Check, CircleHelp, ExternalLink, KeyRound, LockKeyhole, RefreshCw, ShieldCheck, Waypoints } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { DemoBanner, PageHeader, SectionCard, StatusBadge } from "@/components/nexus/shared";
import { contextCategories } from "@/lib/nexus-demo-data";

export function ConnectionsPage() {
  return <main className={styles.pageContent}>
    <PageHeader eyebrow="WORKSPACE / CONNECTIONS" title="Connections" description="Review which context sources are available to Nexus. This frontend preview has no active Mnema integration." action={<Link className={styles.buttonQuiet} href="/workspace">Open Mnema onboarding <ExternalLink size={13} /></Link>} />
    <DemoBanner />
    <div className={styles.connectionsGrid} style={{ marginTop: ".75rem" }}>
      <section className={styles.connectionCard} id="connection-status">
        <div className={styles.connectionCardHeader}>
          <div className={styles.connectionLogo}><Image src="/y-logo.svg" width={24} height={20} alt="Y" /><span className={styles.connectionLogoDivider} /><span className={styles.mnemaMark} aria-label="Mnema">m</span></div>
          <div><p className={styles.pageEyebrow}>PRIMARY CONTEXT SOURCE</p><h2>Mnema</h2><p>Organizational knowledge and decisions</p></div>
          <StatusBadge tone="preview">Not connected</StatusBadge>
        </div>
        <div className={styles.connectionDetailList}>
          <div className={styles.connectionDetailRow}><span>Connection status</span><strong>Preview only · no API session</strong></div>
          <div className={styles.connectionDetailRow}><span>Workspace</span><strong>Nexus workspace · demo</strong></div>
          <div className={styles.connectionDetailRow}><span>Context availability</span><strong>No Mnema content is available</strong></div>
          <div className={styles.connectionDetailRow}><span>Last synchronization</span><strong>Not available · no sync performed</strong></div>
          <div className={styles.connectionDetailRow}><span>Permissions</span><strong>No external permissions granted</strong></div>
          <div className={styles.connectionDetailRow}><span>Credentials</span><strong>No API keys or account credentials collected</strong></div>
        </div>
        <h3 className={styles.contextMiniHeading}>Context categories</h3>
        <ul className={styles.connectionContextList}>{contextCategories.map((item) => <li key={item.label}><span>{item.label}</span><span>{item.label === "Technical dependencies" ? "Illustrative sample" : "Unavailable"}</span></li>)}</ul>
        <div className={styles.connectionActions}>
          <Link className={styles.buttonPrimary} href="/workspace">Review Mnema onboarding <ArrowRight size={14} /></Link>
          <span className={styles.connectionActionNote}><RefreshCw size={13} /> Sync controls are unavailable in preview.</span>
        </div>
      </section>

      <aside className={styles.connectionSide}>
        <SectionCard title="Access and privacy" description="What this prototype does and does not access.">
          <ul className={styles.accessList}>
            <li><LockKeyhole size={14} /><span><strong>No live session</strong><small>The connect flow is a visual prototype only.</small></span></li>
            <li><KeyRound size={14} /><span><strong>No secrets stored</strong><small>No passwords, OAuth tokens, or API keys are collected here.</small></span></li>
            <li><ShieldCheck size={14} /><span><strong>No background sync</strong><small>No Mnema data is read or copied into this preview.</small></span></li>
          </ul>
        </SectionCard>
        <SectionCard title="Other integrations" description="Potential sources shown for product planning only.">
          <div className={styles.integrationList}>
            {["GitHub", "Jira", "AWS"].map((name) => <div className={styles.integrationRow} key={name}><strong>{name}</strong><StatusBadge>Coming later</StatusBadge></div>)}
          </div>
        </SectionCard>
        <div className={styles.connectionHelp}><CircleHelp size={15} /><p>Connection capabilities shown here are not active. Review the onboarding page for the current frontend flow.</p></div>
      </aside>
    </div>
    <p className={styles.pageFooter}><span><Check size={12} /> DEMO CONNECTION STATE</span><span>No successful sync is claimed.</span></p>
  </main>;
}
