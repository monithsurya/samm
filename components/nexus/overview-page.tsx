"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Boxes,
  BriefcaseBusiness,
  Check,
  FileClock,
  FileText,
  GitCompareArrows,
  Network,
  ShieldAlert,
  Waypoints,
} from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { contextCategories, demoActivity, demoMetrics, demoReports, demoEnvironment, systemComponents, type SavedDemoAnalysis } from "@/lib/nexus-demo-data";
import { DemoBanner, StatusBadge } from "@/components/nexus/shared";

const contextIcons = [FileText, BriefcaseBusiness, FileClock, GitCompareArrows, Network];
const quickLinks = [
  { label: "New Impact Analysis", description: "Describe a proposed change", href: "/workspace/connected/analysis", icon: ShieldAlert },
  { label: "Dependency Map", description: "Explore system relationships", href: "/workspace/connected/dependency-map", icon: Network },
  { label: "Compare Scenarios", description: "Review alternative decisions", href: "/workspace/connected/scenarios", icon: GitCompareArrows },
  { label: "Analysis History", description: "Find a previous assessment", href: "/workspace/connected/history", icon: FileClock },
];
const analysisStorageKey = "mnema-nexus-demo-analysis";

function latestReport(latest: SavedDemoAnalysis) {
  return {
    id: "latest",
    title: latest.title,
    project: latest.project,
    date: latest.createdAt,
    status: "Simulated · demo",
    risk: latest.risk,
    directComponentIds: latest.directComponentIds,
    indirectComponentIds: latest.indirectComponentIds,
  };
}

export function OverviewPage() {
  const [latest, setLatest] = useState<SavedDemoAnalysis | null>(null);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(analysisStorageKey);
      if (raw) setLatest(JSON.parse(raw) as SavedDemoAnalysis);
    } catch {
      setLatest(null);
    }
  }, []);
  const reports = useMemo(() => [...(latest ? [latestReport(latest)] : []), ...demoReports], [latest]);
  const activity = useMemo(() => [
    ...(latest ? [{ title: "Simulated analysis submitted", detail: latest.title, date: latest.createdAt, reportId: "latest" }] : []),
    ...demoActivity,
  ], [latest]);

  return (
    <main className={styles.content}>
      <section className={styles.welcomeSection} aria-labelledby="welcome-title">
        <div className={styles.welcomeCopy}>
          <p className={styles.eyebrow}><span className={styles.eyebrowMark} /> ORGANIZATIONAL CHANGE INTELLIGENCE</p>
          <h1 id="welcome-title">Your organization,<br className={styles.desktopBreak} /> understood.</h1>
          <p className={styles.welcomeDescription}>Explore the relationships behind your systems, understand potential consequences and make more informed decisions.</p>
          <div className={styles.welcomeActions}>
            <Link className={styles.primaryAction} href="/workspace/connected/analysis"><ShieldAlert size={15} aria-hidden="true" /> New Impact Analysis <ArrowRight size={14} aria-hidden="true" /></Link>
            <Link className={styles.secondaryAction} href="/workspace/connected/dependency-map">Explore Dependency Map <ArrowRight size={15} aria-hidden="true" /></Link>
          </div>
        </div>
        <div className={styles.welcomeAside}>
          <span className={styles.asideIndex}>NEXUS / 001</span>
          <span className={styles.asideRule} />
          <p>“If I change one thing,<br />what else changes?”</p>
          <span className={styles.asideFoot}>A clearer view before the change.</span>
        </div>
      </section>

      <div className={styles.dashboardNotices}>
        <DemoBanner />
        <Link className={styles.connectionNotice} href="/workspace/connected/connections">
          <span className={styles.connectionNoticeIcon}><Waypoints size={14} aria-hidden="true" /></span>
          <span><strong>Mnema connection</strong><small>Preview only · no live connection or data synchronization</small></span>
          <StatusBadge tone="preview">Not connected</StatusBadge>
          <ArrowUpRight size={14} aria-hidden="true" />
        </Link>
      </div>

      <section className={styles.metricsSection} aria-labelledby="metrics-title">
        <div className={styles.sectionHeading}>
          <div><p className={styles.sectionKicker}>SAMPLE WORKSPACE</p><h2 id="metrics-title">Organizational overview</h2></div>
          <span className={styles.dataState}>Illustrative demo values</span>
        </div>
        <div className={styles.metricsGrid}>
          {demoMetrics.map(({ label, value, note }, index) => {
            const Icon = [Boxes, Network, Activity, ShieldAlert][index];
            const displayedValue = index === 2 ? value + Number(Boolean(latest)) : index === 3 ? value + Number(Boolean(latest?.configuration.risk)) * 2 : value;
            return <article className={styles.metricCard} key={label}>
              <div className={styles.metricTop}><span>{label}</span><Icon size={15} strokeWidth={1.7} aria-hidden="true" /></div>
              <div className={styles.metricValue}>{displayedValue}</div>
              <p>{index >= 2 && latest ? "Includes local simulated result" : note} · demo</p>
            </article>;
          })}
        </div>
      </section>

      <div className={styles.primaryGrid}>
        <section className={styles.panel} aria-labelledby="analyses-title">
          <div className={styles.panelHeader}>
            <div><p className={styles.sectionKicker}>CHANGE REVIEW</p><h2 id="analyses-title">Recent impact analyses</h2></div>
            <Link className={styles.panelLink} href="/workspace/connected/reports">All reports <ArrowRight size={14} aria-hidden="true" /></Link>
          </div>
          <div className={styles.analysisTableWrap}>
            <table className={styles.analysisTable}>
              <caption className={styles.srOnly}>Illustrative impact reports. All rows contain demo data.</caption>
              <thead><tr><th scope="col">CHANGE PROPOSAL</th><th scope="col">STATUS</th><th scope="col">AFFECTED</th><th scope="col">RISK</th><th scope="col">UPDATED</th></tr></thead>
              <tbody>{reports.map((report) => (
                <tr key={report.id}>
                  <td><Link className={styles.proposalLink} href={`/workspace/connected/reports#${report.id}`}>{report.title}</Link><span className={styles.proposalMeta}>{report.project} · sample</span></td>
                  <td><StatusBadge>{report.status}</StatusBadge></td>
                  <td>{new Set([...report.directComponentIds, ...report.indirectComponentIds]).size} <span className={styles.tableSecondary}>components · demo</span></td>
                  <td><StatusBadge tone={report.risk.toLowerCase() as "high" | "moderate" | "low"}>{report.risk} · sample</StatusBadge></td>
                  <td className={styles.sampleDate}>{report.date}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className={styles.demoFootnote}><span>DEMO DATA</span> Reports are examples and do not reflect a real analysis or organization.</div>
        </section>

        <section className={`${styles.panel} ${styles.contextPanel}`} aria-labelledby="context-title">
          <div className={styles.panelHeader}>
            <div><p className={styles.sectionKicker}>AVAILABLE INPUTS</p><h2 id="context-title">Organizational context</h2></div>
            <StatusBadge tone="preview">Preview only</StatusBadge>
          </div>
          <p className={styles.contextDescription}>No Mnema data is connected. The architecture below is sample content.</p>
          <ul className={styles.contextList}>
            {contextCategories.map((item, index) => {
              const Icon = contextIcons[index];
              return <li key={item.label}><span className={styles.contextName}><Icon size={15} strokeWidth={1.7} aria-hidden="true" />{item.label}</span><span className={styles.unavailable}>{index === 4 ? `${systemComponents.length} sample components` : "Unavailable"}</span></li>;
            })}
          </ul>
          <div className={styles.syncFootnote}><Check size={13} aria-hidden="true" /><span>No credentials requested or synchronization performed.</span></div>
        </section>
      </div>

      <section className={styles.quickSection} aria-labelledby="quick-title">
        <div className={styles.sectionHeading}><div><p className={styles.sectionKicker}>NEXT STEPS</p><h2 id="quick-title">Quick actions</h2></div></div>
        <div className={styles.quickGrid}>{quickLinks.map(({ label, description, href, icon: Icon }) => (
          <Link className={styles.quickAction} href={href} key={label}>
            <span className={styles.quickIcon}><Icon size={17} strokeWidth={1.7} aria-hidden="true" /></span>
            <span className={styles.quickText}><strong>{label}</strong><small>{description}</small></span>
            <ArrowUpRight size={15} className={styles.quickArrow} aria-hidden="true" />
          </Link>
        ))}</div>
      </section>

      <section className={styles.activityPanel} aria-labelledby="activity-title">
        <div className={styles.panelHeader}><div><p className={styles.sectionKicker}>WORKSPACE LOG · SAMPLE</p><h2 id="activity-title">Recent activity</h2></div><Activity size={15} className={styles.activityMark} aria-hidden="true" /></div>
      <ol className={styles.activityList}>{activity.map((event) => (
          <li key={event.reportId}>
            <span className={styles.activityDot} />
            <span className={styles.activityText}><strong>{event.title}</strong><small>{event.detail}</small></span>
            <span className={styles.activityDate}>{event.date}</span>
            <Link href={`/workspace/connected/reports#${event.reportId}`} aria-label={`Open report: ${event.detail}`}><ArrowUpRight size={14} /></Link>
          </li>
        ))}</ol>
      </section>

      <footer className={styles.pageFooter}><span>MNEMA NEXUS · FRONTEND DEMO</span><span>{demoEnvironment.organization} is fictional.</span></footer>
    </main>
  );
}
