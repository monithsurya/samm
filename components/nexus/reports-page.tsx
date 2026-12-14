"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpenCheck, CheckCircle2, CircleAlert, FileCheck2, Network, ShieldAlert } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { DemoBanner, PageHeader, StatusBadge } from "@/components/nexus/shared";
import { componentById, demoReports, systemComponents, systemRelationships, type DemoReport, type SavedDemoAnalysis, type SystemComponent } from "@/lib/nexus-demo-data";

const storageKey = "mnema-nexus-demo-analysis";

function reportFromLatest(latest: SavedDemoAnalysis): DemoReport {
  return {
    id: "latest",
    title: latest.title,
    project: latest.project,
    date: latest.createdAt,
    status: "Simulated · demo",
    risk: latest.risk,
    directComponentIds: latest.directComponentIds,
    indirectComponentIds: latest.indirectComponentIds,
    summary: `This local preview generated a simulated impact view for “${latest.title}”. It follows the selected example dependencies only; no live system data or analysis engine was used.`,
    proposedChange: `${latest.description} Category: ${latest.category}. Reason: ${latest.reason}${latest.constraints ? ` Constraints: ${latest.constraints}` : ""}`,
    risks: latest.configuration.risk ? [
      { title: "Unverified component assumptions", detail: "The selected components and relationships are illustrative and may not represent a real service boundary.", severity: "Moderate" },
      { title: "Implementation detail unavailable", detail: "Schemas, deployment settings, usage, and operational evidence were not inspected.", severity: "Moderate" },
    ] : [],
    confidence: latest.configuration.evidence ? "Demo confidence is limited to the selected nodes in this browser session. This is not an engineering prediction." : "Evidence and confidence review was not selected for this simulated result.",
    unknowns: ["No repository, schema, or telemetry data was accessed.", "The sample graph may omit real ownership and runtime relationships."],
    validation: ["Review this proposal with the relevant component owners.", "Confirm data contracts and deployment assumptions from authoritative sources.", "Test the change in a non-production environment before implementation."],
    considerations: ["Define a rollback and recovery path before rollout.", "Record open assumptions and assign an owner to each validation step."],
  };
}

function ComponentGroup({ title, ids }: { title: string; ids: string[] }) {
  const components = ids.map((id) => componentById(id)).filter((item): item is SystemComponent => Boolean(item));
  return <section className={styles.reportSection}>
    <h3><Network size={13} aria-hidden="true" />{title} <span className={styles.subtleCount}>({components.length})</span></h3>
    {components.length ? <div className={styles.componentPills}>{components.map((component) => <span className={styles.componentPill} key={component.id}>{component.name}</span>)}</div> : <p>No components listed in this sample.</p>}
  </section>;
}

function ReportDetail({ report, onBack }: { report: DemoReport; onBack: () => void }) {
  const evidence = systemRelationships.filter((relationship) => [...report.directComponentIds, ...report.indirectComponentIds].includes(relationship.source) && [...report.directComponentIds, ...report.indirectComponentIds].includes(relationship.target));
  return <article className={styles.reportDetailPanel}>
    <div className={styles.reportDetailTop}>
      <div>
        <p className={styles.pageEyebrow}>ILLUSTRATIVE IMPACT REPORT</p>
        <h2>{report.title}</h2>
        <p>{report.project} · {report.date}</p>
        <div className={styles.reportFactRow}><StatusBadge>{report.status}</StatusBadge><StatusBadge tone={report.risk.toLowerCase() as "high" | "moderate" | "low"}>{report.risk} · sample</StatusBadge><StatusBadge tone="preview">Demo</StatusBadge></div>
      </div>
      <button className={styles.buttonQuiet} onClick={onBack}><ArrowLeft size={14} /> All reports</button>
    </div>

    <p className={styles.reportSummary}>{report.summary}</p>

    <div className={styles.reportSections}>
      <section className={`${styles.reportSection} ${styles.reportSectionWide}`}><h3><BookOpenCheck size={13} /> 1. Executive Summary</h3><p>{report.summary} Sample conclusions should be validated against real organizational and technical evidence before any decision.</p></section>
      <section className={`${styles.reportSection} ${styles.reportSectionWide}`}><h3><FileCheck2 size={13} /> 2. Proposed Change</h3><p>{report.proposedChange}</p></section>
      <ComponentGroup title="3. Directly Affected Components" ids={report.directComponentIds} />
      <ComponentGroup title="4. Indirectly Affected Components" ids={report.indirectComponentIds} />
      <section className={styles.reportSection}><h3><ShieldAlert size={13} /> 5. Potential Risks</h3>{report.risks.length ? report.risks.map((risk) => <div className={styles.riskLine} key={risk.title}><StatusBadge tone={risk.severity.toLowerCase() as "high" | "moderate" | "low"}>{risk.severity}</StatusBadge><p><strong>{risk.title}.</strong> {risk.detail}</p></div>) : <p>Risk assessment was not included in this demo run.</p>}</section>
      <section className={styles.reportSection}><h3><Network size={13} /> 6. Dependencies and Evidence</h3>{evidence.length ? <ul>{evidence.map((relationship) => <li key={relationship.id}>{systemComponents.find((item) => item.id === relationship.source)?.name} → {systemComponents.find((item) => item.id === relationship.target)?.name}: {relationship.description}</li>)}</ul> : <p>No supporting dependency edges are represented for this sample.</p>}<p className={styles.evidenceNotice}>Evidence source: fictional Nexus system map only. No live systems were queried.</p></section>
      <section className={styles.reportSection}><h3><CircleAlert size={13} /> 7. Confidence and Unknowns</h3><p>{report.confidence}</p><ul>{report.unknowns.map((unknown) => <li key={unknown}>{unknown}</li>)}</ul></section>
      <section className={styles.reportSection}><h3><CheckCircle2 size={13} /> 8. Recommended Validation Steps</h3><ol>{report.validation.map((step) => <li key={step}>{step}</li>)}</ol></section>
      <section className={styles.reportSection}><h3><ArrowRight size={13} /> 9. Suggested Implementation Considerations</h3><ul>{report.considerations.map((item) => <li key={item}>{item}</li>)}</ul></section>
    </div>
    <div className={styles.reportBottomActions}><Link className={styles.buttonQuiet} href="/workspace/connected/dependency-map">Inspect dependency map <ArrowUpRight size={13} /></Link><Link className={styles.buttonPrimary} href="/workspace/connected/analysis">New analysis <ArrowRight size={14} /></Link></div>
  </article>;
}

export function ReportsPage() {
  const [latest, setLatest] = useState<SavedDemoAnalysis | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (stored) setLatest(JSON.parse(stored) as SavedDemoAnalysis);
    } catch {
      setLatest(null);
    }
    const syncHash = () => setSelectedId(window.location.hash.slice(1) || null);
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  const reports = useMemo(() => [
    ...(latest ? [reportFromLatest(latest)] : []),
    ...demoReports,
  ], [latest]);
  const filteredReports = reports.filter((report) => `${report.title} ${report.project} ${report.status} ${report.risk}`.toLowerCase().includes(query.trim().toLowerCase()));
  const selectedReport = reports.find((report) => report.id === selectedId) ?? null;

  const openReport = (id: string) => {
    setSelectedId(id);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}#${id}`);
  };
  const backToList = () => {
    setSelectedId(null);
    window.history.replaceState(window.history.state, "", window.location.pathname);
  };

  return <main className={styles.pageContent}>
    <PageHeader eyebrow="CHANGE REVIEW / REPORT LIBRARY" title="Impact Reports" description="Review the structured findings, assumptions, and validation steps behind the illustrative change scenarios." action={<Link className={styles.buttonQuiet} href="/workspace/connected/history">Analysis History <ArrowRight size={14} /></Link>} />
    <DemoBanner />
    {selectedReport ? <div style={{ marginTop: ".75rem" }}><ReportDetail report={selectedReport} onBack={backToList} /></div> : <section className={styles.reportCenter} style={{ marginTop: ".75rem" }}>
      <div className={styles.reportCenterHeader}>
        <div><h2>Illustrative reports</h2><p>Examples based on the shared sample architecture.</p></div>
        <label className={styles.historySearch}><span className={styles.srOnly}>Search reports</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search reports…" /></label>
      </div>
      <div className={styles.historyTableWrap}>
        <table className={styles.historyTable}>
          <caption className={styles.srOnly}>Illustrative impact reports, all demo data.</caption>
          <thead><tr><th scope="col">CHANGE PROPOSAL</th><th scope="col">PROJECT</th><th scope="col">ANALYSIS DATE</th><th scope="col">RISK</th><th scope="col">AFFECTED</th><th scope="col">STATUS</th></tr></thead>
          <tbody>{filteredReports.map((report) => <tr key={report.id}>
            <td><button className={styles.tableTitleButton} onClick={() => openReport(report.id)}>{report.title}</button><span className={styles.proposalMeta}>Illustrative report</span></td>
            <td>{report.project}</td><td className={styles.sampleDate}>{report.date}</td>
            <td><StatusBadge tone={report.risk.toLowerCase() as "high" | "moderate" | "low"}>{report.risk} · demo</StatusBadge></td>
            <td>{new Set([...report.directComponentIds, ...report.indirectComponentIds]).size} <span className={styles.tableSecondary}>components</span></td>
            <td><StatusBadge>{report.status}</StatusBadge></td>
          </tr>)}</tbody>
        </table>
      </div>
      {!filteredReports.length && <div className={styles.noResults}>No reports match “{query}”. <button onClick={() => setQuery("")}>Clear search</button></div>}
      <p className={styles.historyCount}>{filteredReports.length} sample {filteredReports.length === 1 ? "report" : "reports"} · no live analysis results</p>
    </section>}
  </main>;
}
