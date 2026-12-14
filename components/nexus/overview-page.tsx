import Link from "next/link";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Boxes,
  FileClock,
  GitCompareArrows,
  Network,
  ShieldAlert,
  Waypoints,
} from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { EmptyState, StatusBadge } from "@/components/nexus/shared";

const quickLinks = [
  { label: "New Impact Analysis", description: "Assess a proposed change", href: "/workspace/connected/analysis", icon: ShieldAlert },
  { label: "Dependency Map", description: "Explore system relationships", href: "/workspace/connected/dependency-map", icon: Network },
  { label: "Compare Scenarios", description: "Review alternative decisions", href: "/workspace/connected/scenarios", icon: GitCompareArrows },
  { label: "Analysis History", description: "Find a previous assessment", href: "/workspace/connected/history", icon: FileClock },
];

const metrics = [
  { label: "Sources connected", icon: Waypoints },
  { label: "Systems mapped", icon: Boxes },
  { label: "Impact analyses", icon: Activity },
  { label: "Reports created", icon: ShieldAlert },
];

export function OverviewPage() {
  return (
    <main className={styles.content}>
      <section className={styles.welcomeSection} aria-labelledby="welcome-title">
        <div className={styles.welcomeCopy}>
          <p className={styles.eyebrow}><span className={styles.eyebrowMark} /> ORGANIZATIONAL CHANGE INTELLIGENCE</p>
          <h1 id="welcome-title">Understand the impact<br className={styles.desktopBreak} /> of change.</h1>
          <p className={styles.welcomeDescription}>Bring organizational context and technical dependencies together before important decisions move forward.</p>
          <div className={styles.welcomeActions}>
            <Link className={styles.primaryAction} href="/workspace/connected/analysis"><ShieldAlert size={15} aria-hidden="true" /> New Impact Analysis <ArrowRight size={14} aria-hidden="true" /></Link>
            <Link className={styles.secondaryAction} href="/workspace/connected/connections">Connect a source <ArrowRight size={15} aria-hidden="true" /></Link>
          </div>
        </div>
        <div className={styles.welcomeAside}>
          <span className={styles.asideIndex}>NEXUS / 001</span>
          <span className={styles.asideRule} />
          <p>“If I change one thing,<br />what else changes?”</p>
          <span className={styles.asideFoot}>A clearer view before the change.</span>
        </div>
      </section>

      <Link className={styles.connectionNotice} href="/workspace/connected/connections">
        <span className={styles.connectionNoticeIcon}><Waypoints size={14} aria-hidden="true" /></span>
        <span><strong>Connect your organization</strong><small>Add Mnema and technical sources to begin.</small></span>
        <StatusBadge>Not connected</StatusBadge>
        <ArrowUpRight size={14} aria-hidden="true" />
      </Link>

      <section className={styles.metricsSection} aria-labelledby="metrics-title">
        <div className={styles.sectionHeading}>
          <div><p className={styles.sectionKicker}>WORKSPACE</p><h2 id="metrics-title">Organizational overview</h2></div>
        </div>
        <div className={styles.metricsGrid}>
          {metrics.map(({ label, icon: Icon }) => <article className={styles.metricCard} key={label}>
            <div className={styles.metricTop}><span>{label}</span><Icon size={14} aria-hidden="true" /></div>
            <div className={styles.metricValue}>0</div>
            <p>Connect a source to get started</p>
          </article>)}
        </div>
      </section>

      <div className={styles.primaryGrid}>
        <section className={styles.panel} aria-labelledby="analyses-title">
          <div className={styles.panelHeader}>
            <div><p className={styles.sectionKicker}>CHANGE REVIEW</p><h2 id="analyses-title">Recent impact analyses</h2></div>
            <Link className={styles.panelLink} href="/workspace/connected/history">View history <ArrowRight size={14} aria-hidden="true" /></Link>
          </div>
          <div style={{ marginTop: ".9rem" }}>
            <EmptyState title="No analyses yet" description="Connect organizational and technical sources before creating an impact assessment." action={<Link href="/workspace/connected/connections">Manage connections <ArrowRight size={13} /></Link>} />
          </div>
        </section>

        <section className={`${styles.panel} ${styles.contextPanel}`} aria-labelledby="context-title">
          <div className={styles.panelHeader}>
            <div><p className={styles.sectionKicker}>SOURCES</p><h2 id="context-title">Organizational context</h2></div>
            <StatusBadge>Not connected</StatusBadge>
          </div>
          <p className={styles.contextDescription}>No source has been connected to this workspace.</p>
          <div className={styles.syncFootnote}><Waypoints size={13} aria-hidden="true" /><span>Connect Mnema to make organizational context available.</span></div>
          <Link className={styles.inlineLink} href="/workspace/connected/connections">Open connections <ArrowRight size={13} /></Link>
        </section>
      </div>

      <section className={styles.quickSection} aria-labelledby="quick-title">
        <div className={styles.sectionHeading}><div><p className={styles.sectionKicker}>WORKSPACE</p><h2 id="quick-title">Quick actions</h2></div></div>
        <div className={styles.quickGrid}>{quickLinks.map(({ label, description, href, icon: Icon }) => (
          <Link className={styles.quickAction} href={href} key={label}>
            <span className={styles.quickIcon}><Icon size={17} strokeWidth={1.7} aria-hidden="true" /></span>
            <span className={styles.quickText}><strong>{label}</strong><small>{description}</small></span>
            <ArrowUpRight size={15} className={styles.quickArrow} aria-hidden="true" />
          </Link>
        ))}</div>
      </section>

      <section className={styles.activityPanel} aria-labelledby="activity-title">
        <div className={styles.panelHeader}><div><p className={styles.sectionKicker}>WORKSPACE</p><h2 id="activity-title">Recent activity</h2></div><Activity size={15} className={styles.activityMark} aria-hidden="true" /></div>
        <div style={{ marginTop: ".75rem" }}><EmptyState title="Nothing to show yet" description="Workspace activity will appear here as sources are connected and analyses are completed." /></div>
      </section>
    </main>
  );
}
