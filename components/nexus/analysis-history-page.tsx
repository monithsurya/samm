"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ArrowUpRight, Search, SlidersHorizontal } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { DemoBanner, EmptyState, PageHeader, StatusBadge } from "@/components/nexus/shared";
import { demoReports, type SavedDemoAnalysis } from "@/lib/nexus-demo-data";

const storageKey = "mnema-nexus-demo-analysis";
type HistoryItem = { id: string; title: string; project: string; date: string; status: string; risk: string; affected: number; href: string };

export function AnalysisHistoryPage() {
  const [latest, setLatest] = useState<SavedDemoAnalysis | null>(null);
  const [query, setQuery] = useState("");
  const [riskFilter, setRiskFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortKey, setSortKey] = useState<"date" | "title" | "risk">("date");
  const [ascending, setAscending] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) setLatest(JSON.parse(raw) as SavedDemoAnalysis);
    } catch {
      setLatest(null);
    }
  }, []);

  const items = useMemo<HistoryItem[]>(() => [
    ...(latest ? [{ id: "latest", title: latest.title, project: latest.project, date: latest.createdAt, status: "Simulated · demo", risk: latest.risk, affected: new Set([...latest.directComponentIds, ...latest.indirectComponentIds]).size, href: "/workspace/connected/reports#latest" }] : []),
    ...demoReports.map((report) => ({ id: report.id, title: report.title, project: report.project, date: report.date, status: report.status, risk: report.risk, affected: new Set([...report.directComponentIds, ...report.indirectComponentIds]).size, href: `/workspace/connected/reports#${report.id}` })),
  ], [latest]);

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return items.filter((item) => {
      const matchesText = !normalized || `${item.title} ${item.project} ${item.status} ${item.risk}`.toLowerCase().includes(normalized);
      const matchesRisk = riskFilter === "all" || item.risk === riskFilter;
      const matchesStatus = statusFilter === "all" || item.status.startsWith(statusFilter);
      return matchesText && matchesRisk && matchesStatus;
    }).sort((a, b) => {
      const result = sortKey === "title" ? a.title.localeCompare(b.title) : sortKey === "risk" ? ["Low", "Moderate", "High"].indexOf(a.risk) - ["Low", "Moderate", "High"].indexOf(b.risk) : a.date.localeCompare(b.date);
      return ascending ? result : -result;
    });
  }, [items, query, riskFilter, statusFilter, sortKey, ascending]);

  const changeSort = (key: "date" | "title" | "risk") => {
    if (sortKey === key) setAscending((value) => !value);
    else { setSortKey(key); setAscending(key === "title"); }
  };
  const sortIcon = (key: typeof sortKey) => sortKey === key ? (ascending ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : null;
  const reset = () => { setQuery(""); setRiskFilter("all"); setStatusFilter("all"); };

  return <main className={styles.pageContent}>
    <PageHeader eyebrow="CHANGE REVIEW / HISTORY" title="Analysis History" description="Search and review previous example assessments. Any entry marked demo or simulated is sample content, not a real organization record." action={<Link className={styles.buttonPrimary} href="/workspace/connected/analysis">New Impact Analysis <ArrowUpRight size={14} /></Link>} />
    <DemoBanner />
    <section style={{ marginTop: ".75rem" }}>
      <div className={styles.historyControls}>
        <label className={styles.historySearch}><Search size={14} /><span className={styles.srOnly}>Search analyses</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search title, project, status…" /></label>
        <label className={styles.filterLabel}><SlidersHorizontal size={13} /><span className={styles.srOnly}>Filter risk</span><select className={styles.filterSelect} value={riskFilter} onChange={(event) => setRiskFilter(event.target.value)}><option value="all">All risks</option><option>High</option><option>Moderate</option><option>Low</option></select></label>
        <label className={styles.filterLabel}><span className={styles.srOnly}>Filter status</span><select className={styles.filterSelect} value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All statuses</option><option value="Completed">Completed</option><option value="Review">Review</option><option value="Draft">Draft</option><option value="Simulated">Simulated</option></select></label>
      </div>
      {filtered.length ? <div className={styles.historyTableWrap}>
        <table className={styles.historyTable}>
          <caption className={styles.srOnly}>Analysis history with illustrative demo entries and optional locally stored demo submissions.</caption>
          <thead><tr>
            <th scope="col" aria-sort={sortKey === "title" ? (ascending ? "ascending" : "descending") : "none"}><button onClick={() => changeSort("title")}>ANALYSIS {sortIcon("title")}</button></th>
            <th scope="col">PROJECT</th>
            <th scope="col" aria-sort={sortKey === "date" ? (ascending ? "ascending" : "descending") : "none"}><button onClick={() => changeSort("date")}>DATE CREATED {sortIcon("date")}</button></th>
            <th scope="col">STATUS</th>
            <th scope="col" aria-sort={sortKey === "risk" ? (ascending ? "ascending" : "descending") : "none"}><button onClick={() => changeSort("risk")}>RISK LEVEL {sortIcon("risk")}</button></th>
            <th scope="col">AFFECTED</th><th scope="col"><span className={styles.srOnly}>Open</span></th>
          </tr></thead>
          <tbody>{filtered.map((item) => <tr key={item.id}>
            <td><Link href={item.href}>{item.title}</Link><span className={styles.proposalMeta}>Illustrative · demo</span></td>
            <td>{item.project}</td><td className={styles.sampleDate}>{item.date}</td><td><StatusBadge>{item.status}</StatusBadge></td>
            <td><StatusBadge tone={item.risk.toLowerCase() as "high" | "moderate" | "low"}>{item.risk} · sample</StatusBadge></td>
            <td>{item.affected} <span className={styles.tableSecondary}>components</span></td><td><Link href={item.href} aria-label={`Open report: ${item.title}`}><ArrowUpRight size={14} /></Link></td>
          </tr>)}</tbody>
        </table>
      </div> : <EmptyState title="No analyses match these filters" description="Try a different search or clear the selected filters to see the illustrative records." action={<button className={styles.buttonQuiet} onClick={reset}>Clear filters</button>} />}
      <p className={styles.historyCount}>Showing {filtered.length} of {items.length} example records · sample values</p>
    </section>
  </main>;
}
