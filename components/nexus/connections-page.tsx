import Image from "next/image";
import { ArrowUpRight, ExternalLink, LockKeyhole, ShieldCheck, Waypoints } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { PageHeader, SectionCard, StatusBadge } from "@/components/nexus/shared";

export function ConnectionsPage() {
  return <main className={styles.pageContent}>
    <PageHeader eyebrow="WORKSPACE / CONNECTIONS" title="Connections" description="Manage the sources that provide organizational and technical context to Y." />

    <div className={styles.connectionsGrid}>
      <section className={styles.connectionCard} id="mnema">
        <div className={styles.connectionCardHeader}>
          <div className={styles.connectionLogo}><Image src="/y-logo.svg" width={24} height={20} alt="Y" /><span className={styles.connectionLogoDivider} /><img src="https://mnema.theboringpeople.in/logo-light.svg" alt="Mnema" /></div>
          <div><p className={styles.pageEyebrow}>ORGANIZATIONAL CONTEXT</p><h2>Mnema</h2><p>Knowledge, decisions, and organizational context</p></div>
          <StatusBadge>Not connected</StatusBadge>
        </div>

        <div className={styles.connectionDetailList}>
          <div className={styles.connectionDetailRow}><span>Connection</span><strong>Not established</strong></div>
          <div className={styles.connectionDetailRow}><span>Access</span><strong>No permissions granted</strong></div>
          <div className={styles.connectionDetailRow}><span>Data sync</span><strong>No data synchronized</strong></div>
        </div>

        <div className={styles.connectionActions}>
          <a className={styles.buttonPrimary} href="https://mnema.theboringpeople.in/" target="_blank" rel="noreferrer">Open Mnema <ExternalLink size={14} /></a>
          <span className={styles.connectionActionNote}><LockKeyhole size={13} /> Y has not requested account access.</span>
        </div>
      </section>

      <aside className={styles.connectionSide}>
        <SectionCard title="Access and privacy" description="Current source access for this workspace.">
          <ul className={styles.accessList}>
            <li><Waypoints size={14} /><span><strong>No sources connected</strong><small>Workspace context is currently empty.</small></span></li>
            <li><LockKeyhole size={14} /><span><strong>No credentials stored</strong><small>No passwords, OAuth tokens, or API keys are held by Y.</small></span></li>
            <li><ShieldCheck size={14} /><span><strong>No background sync</strong><small>No external data is being read or copied.</small></span></li>
          </ul>
        </SectionCard>
      </aside>
    </div>
  </main>;
}
