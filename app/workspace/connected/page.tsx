"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  Boxes,
  BriefcaseBusiness,
  Check,
  ChevronDown,
  CircleHelp,
  Clock3,
  FileClock,
  FileText,
  GitBranch,
  GitCompareArrows,
  LayoutDashboard,
  ListChecks,
  Menu,
  Network,
  Plus,
  Search,
  Settings2,
  ShieldAlert,
  X,
  Zap,
} from "lucide-react";
import styles from "./dashboard.module.css";

type DialogInfo = { title: string; detail: string };

const primaryNavigation = [
  { label: "Overview", icon: LayoutDashboard, active: true },
  { label: "New Impact Analysis", icon: Plus },
  { label: "Dependency Map", icon: Network },
  { label: "Impact Reports", icon: FileText },
  { label: "Scenario Lab", icon: GitCompareArrows },
  { label: "Analysis History", icon: FileClock },
];

const workspaceNavigation = [
  { label: "Connections", icon: GitBranch },
  { label: "Settings", icon: Settings2 },
];

const metrics = [
  { label: "Components discovered", icon: Boxes },
  { label: "Dependencies mapped", icon: Network },
  { label: "Analyses completed", icon: Activity },
  { label: "Potential risks identified", icon: ShieldAlert },
];

const contextSources = [
  { label: "Documents & knowledge", icon: FileText },
  { label: "Decisions", icon: ListChecks },
  { label: "Projects & tasks", icon: BriefcaseBusiness },
  { label: "Workflows", icon: GitCompareArrows },
  { label: "Technical dependencies", icon: Network },
];

const quickActions = [
  { label: "Start an impact analysis", hint: "Assess a proposed change", icon: Zap },
  { label: "Explore dependency map", hint: "See connected systems", icon: Network },
  { label: "Compare scenarios", hint: "Review possible outcomes", icon: GitCompareArrows },
  { label: "View analysis history", hint: "Revisit past analyses", icon: Clock3 },
];

export default function ConnectedWorkspacePage() {
  const [dialog, setDialog] = useState<DialogInfo | null>(null);
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);

  useEffect(() => {
    if (!dialog) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDialog(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [dialog]);

  const showComingSoon = (label: string) => {
    setMobileNavigationOpen(false);
    setDialog({
      title: label,
      detail: "This area is part of the Mnema Nexus prototype and is not available yet.",
    });
  };

  return (
    <div className={styles.appShell}>
      {mobileNavigationOpen && (
        <button
          className={styles.mobileScrim}
          aria-label="Close navigation"
          onClick={() => setMobileNavigationOpen(false)}
        />
      )}

      <aside className={`${styles.sidebar} ${mobileNavigationOpen ? styles.sidebarOpen : ""}`} aria-label="Workspace navigation">
        <a className={styles.brand} href="/" aria-label="Mnema Nexus home">
          <span className={styles.brandMark}><Image src="/y-logo.svg" alt="" width={23} height={19} /></span>
          <span className={styles.brandText}><strong>Mnema Nexus</strong><small>CHANGE INTELLIGENCE</small></span>
        </a>

        <button className={styles.workspacePicker} onClick={() => showComingSoon("Workspace settings")}>
          <span className={styles.workspaceGlyph}>N</span>
          <span className={styles.workspaceIdentity}><strong>Nexus workspace</strong><small>Preview environment</small></span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>

        <nav className={styles.navigation} aria-label="Main navigation">
          <p className={styles.navLabel}>WORKSPACE</p>
          <div className={styles.navGroup}>
            {primaryNavigation.map(({ label, icon: Icon, active }) => (
              <button
                className={`${styles.navItem} ${active ? styles.navItemActive : ""}`}
                key={label}
                aria-current={active ? "page" : undefined}
                onClick={() => active ? setMobileNavigationOpen(false) : showComingSoon(label)}
              >
                <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                <span>{label}</span>
                {!active && <span className={styles.soonDot} aria-label="Coming soon" />}
              </button>
            ))}
          </div>

          <p className={`${styles.navLabel} ${styles.navLabelSecondary}`}>MANAGE</p>
          <div className={styles.navGroup}>
            {workspaceNavigation.map(({ label, icon: Icon }) => (
              <button className={styles.navItem} key={label} onClick={() => showComingSoon(label)}>
                <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                <span>{label}</span>
                <span className={styles.soonDot} aria-label="Coming soon" />
              </button>
            ))}
          </div>
        </nav>

        <div className={styles.sidebarBottom}>
          <div className={styles.connectionMini}>
            <span className={styles.connectionMiniIcon}><Check size={13} aria-hidden="true" /></span>
            <span><strong>Mnema flow preview</strong><small>No live sync</small></span>
          </div>
          <button className={styles.profileButton} onClick={() => showComingSoon("Profile menu")}>
            <span className={styles.avatar}>Y</span>
            <span className={styles.profileText}><strong>Preview session</strong><small>Workspace member</small></span>
            <CircleHelp size={15} className={styles.profileHelp} aria-hidden="true" />
          </button>
        </div>
      </aside>

      <div className={styles.mainColumn}>
        <header className={styles.topbar}>
          <div className={styles.topbarLeading}>
            <button className={styles.mobileMenuButton} aria-label="Open navigation" onClick={() => setMobileNavigationOpen(true)}>
              <Menu size={18} aria-hidden="true" />
            </button>
            <div className={styles.breadcrumbs}><span>Nexus</span><span className={styles.breadcrumbSlash}>/</span><strong>Overview</strong></div>
          </div>
          <div className={styles.topbarActions}>
            <span className={styles.connectionBadge}><span /> Mnema preview</span>
            <button className={styles.topbarProfile} onClick={() => showComingSoon("Profile menu")} aria-label="Open profile menu">
              <span>Y</span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>
          </div>
        </header>

        <main className={styles.content} id="overview">
          <section className={styles.welcomeSection} aria-labelledby="welcome-title">
            <div className={styles.welcomeCopy}>
              <p className={styles.eyebrow}><span className={styles.eyebrowMark} /> ORGANIZATIONAL CHANGE INTELLIGENCE</p>
              <h1 id="welcome-title">Your organization,<br className={styles.desktopBreak} /> understood.</h1>
              <p className={styles.welcomeDescription}>Explore the relationships behind your systems, understand potential consequences and make more informed decisions.</p>
              <div className={styles.welcomeActions}>
                <button className={styles.primaryAction} onClick={() => showComingSoon("New Impact Analysis")}>
                  <Plus size={16} strokeWidth={2} aria-hidden="true" /> New Impact Analysis
                </button>
                <button className={styles.secondaryAction} onClick={() => showComingSoon("Dependency Map")}>
                  Explore Dependency Map <ArrowRight size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className={styles.welcomeAside}>
              <span className={styles.asideIndex}>NEXUS / 001</span>
              <span className={styles.asideRule} />
              <p>“If I change one thing,<br />what else changes?”</p>
              <span className={styles.asideFoot}>A clearer view before the change.</span>
            </div>
          </section>

          <div className={styles.previewNotice} role="note">
            <span className={styles.noticeIcon}><Check size={13} aria-hidden="true" /></span>
            <p><strong>Connection flow preview</strong><span> This workspace has no live Mnema connection or synchronized data.</span></p>
            <button onClick={() => showComingSoon("Connections")}>Connection details <ArrowRight size={13} aria-hidden="true" /></button>
          </div>

          <section className={styles.metricsSection} aria-labelledby="metrics-title">
            <div className={styles.sectionHeading}>
              <div><p className={styles.sectionKicker}>AT A GLANCE</p><h2 id="metrics-title">Organizational overview</h2></div>
              <span className={styles.dataState}>Waiting for workspace data</span>
            </div>
            <div className={styles.metricsGrid}>
              {metrics.map(({ label, icon: Icon }) => (
                <article className={styles.metricCard} key={label}>
                  <div className={styles.metricTop}><span>{label}</span><Icon size={15} strokeWidth={1.7} aria-hidden="true" /></div>
                  <div className={styles.metricValue} aria-label={`${label}: no data`}>—</div>
                  <p>No synchronized data</p>
                </article>
              ))}
            </div>
          </section>

          <div className={styles.primaryGrid}>
            <section className={styles.panel} aria-labelledby="analyses-title">
              <div className={styles.panelHeader}>
                <div><p className={styles.sectionKicker}>CHANGE REVIEW</p><h2 id="analyses-title">Recent analyses</h2></div>
                <button className={styles.panelLink} onClick={() => showComingSoon("Analysis History")}>View history <ArrowRight size={14} aria-hidden="true" /></button>
              </div>
              <div className={styles.analysisTableWrap}>
                <table className={styles.analysisTable}>
                  <caption className={styles.srOnly}>Illustrative example of a recent impact analysis. All values are sample data.</caption>
                  <thead><tr><th scope="col">CHANGE PROPOSAL</th><th scope="col">STATUS</th><th scope="col">AFFECTED</th><th scope="col">RISK</th><th scope="col">UPDATED</th></tr></thead>
                  <tbody>
                    <tr>
                      <td><span className={styles.proposalTitle}>Replace PostgreSQL with MongoDB</span><span className={styles.proposalMeta}>Illustrative example</span></td>
                      <td><span className={styles.demoStatus}><span /> Sample</span></td>
                      <td className={styles.sampleValue}>Example only</td>
                      <td><span className={styles.sampleRisk}>Example only</span></td>
                      <td className={styles.sampleValue}>Sample</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className={styles.demoFootnote}><span>DEMO DATA</span> This row is illustrative and does not reflect a real analysis.</div>
            </section>

            <section className={`${styles.panel} ${styles.contextPanel}`} aria-labelledby="context-title">
              <div className={styles.panelHeader}>
                <div><p className={styles.sectionKicker}>AVAILABLE INPUTS</p><h2 id="context-title">Organizational context</h2></div>
                <span className={styles.contextStatus}><span /> Not synced</span>
              </div>
              <p className={styles.contextDescription}>These sources are not available in this connection preview.</p>
              <ul className={styles.contextList}>
                {contextSources.map(({ label, icon: Icon }) => (
                  <li key={label}><span className={styles.contextName}><Icon size={15} strokeWidth={1.7} aria-hidden="true" />{label}</span><span className={styles.unavailable}>Unavailable</span></li>
                ))}
              </ul>
              <div className={styles.syncFootnote}><Clock3 size={13} aria-hidden="true" /><span>No synchronization has taken place</span></div>
            </section>
          </div>

          <section className={styles.quickSection} aria-labelledby="quick-title">
            <div className={styles.sectionHeading}>
              <div><p className={styles.sectionKicker}>NEXT STEPS</p><h2 id="quick-title">Quick actions</h2></div>
              <span className={styles.dataState}>Features in development</span>
            </div>
            <div className={styles.quickGrid}>
              {quickActions.map(({ label, hint, icon: Icon }) => (
                <button className={styles.quickAction} key={label} onClick={() => showComingSoon(label)}>
                  <span className={styles.quickIcon}><Icon size={17} strokeWidth={1.7} aria-hidden="true" /></span>
                  <span className={styles.quickText}><strong>{label}</strong><small>{hint}</small></span>
                  <ArrowDownRight size={15} className={styles.quickArrow} aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>

          <section className={styles.activityPanel} aria-labelledby="activity-title">
            <div className={styles.panelHeader}>
              <div><p className={styles.sectionKicker}>WORKSPACE LOG</p><h2 id="activity-title">Recent activity</h2></div>
              <button className={styles.iconAction} aria-label="Search activity" onClick={() => showComingSoon("Activity search")}><Search size={15} aria-hidden="true" /></button>
            </div>
            <div className={styles.emptyActivity}>
              <span className={styles.emptyActivityIcon}><Activity size={17} strokeWidth={1.7} aria-hidden="true" /></span>
              <div><strong>No activity yet</strong><p>Workspace events will appear here when live connections and analyses are available.</p></div>
            </div>
          </section>

          <footer className={styles.pageFooter}><span>MNEMA NEXUS · FRONTEND PREVIEW</span><button onClick={() => showComingSoon("Help & documentation")}>Help <ArrowRight size={12} aria-hidden="true" /></button></footer>
        </main>
      </div>

      {dialog && (
        <div className={styles.dialogBackdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) setDialog(null); }}>
          <section className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="dialog-title" aria-describedby="dialog-description">
            <button className={styles.dialogClose} aria-label="Close dialog" onClick={() => setDialog(null)}><X size={17} aria-hidden="true" /></button>
            <span className={styles.dialogIcon}><Settings2 size={18} aria-hidden="true" /></span>
            <p className={styles.sectionKicker}>IN DEVELOPMENT</p>
            <h2 id="dialog-title">{dialog.title}</h2>
            <p id="dialog-description">{dialog.detail}</p>
            <button className={styles.dialogButton} onClick={() => setDialog(null)}>Understood</button>
          </section>
        </div>
      )}
    </div>
  );
}
