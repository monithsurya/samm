"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight, Check, CircleAlert, ClipboardCheck, FileSearch, ShieldCheck } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { DemoBanner, PageHeader, StatusBadge } from "@/components/nexus/shared";
import { changeCategories, getImpactedComponents, systemComponents, systemRelationships, type ComponentId, type SavedDemoAnalysis } from "@/lib/nexus-demo-data";

const storageKey = "mnema-nexus-demo-analysis";
const defaultConfiguration = { direct: true, extended: true, risk: true, evidence: true };

export function ImpactAnalysisPage() {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("Database");
  const [project, setProject] = useState("Core Platform");
  const [componentIds, setComponentIds] = useState<ComponentId[]>(["database"]);
  const [reason, setReason] = useState("");
  const [constraints, setConstraints] = useState("");
  const [configuration, setConfiguration] = useState(defaultConfiguration);
  const [result, setResult] = useState<SavedDemoAnalysis | null>(null);

  const toggleComponent = (id: ComponentId) => setComponentIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);

  const runDemo = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!componentIds.length) return;
    const impact = getImpactedComponents(componentIds);
    const risk: SavedDemoAnalysis["risk"] = category === "Database" || category === "Infrastructure" ? "High" : category === "Workflow" ? "Low" : "Moderate";
    const created: SavedDemoAnalysis = {
      id: "latest",
      title: title.trim(),
      description: description.trim(),
      category,
      project,
      changedComponentIds: componentIds,
      reason: reason.trim(),
      constraints: constraints.trim(),
      configuration,
      createdAt: `${new Date().toLocaleDateString("en-CA")} · demo`,
      risk,
      directComponentIds: configuration.direct ? [...new Set<ComponentId>([...componentIds, ...impact.direct])] : [],
      indirectComponentIds: configuration.extended ? impact.indirect : [],
    };
    window.localStorage.setItem(storageKey, JSON.stringify(created));
    setResult(created);
  };

  const directComponents = result?.directComponentIds.map((id) => systemComponents.find((component) => component.id === id)?.name).filter(Boolean) ?? [];
  const indirectComponents = result?.indirectComponentIds.map((id) => systemComponents.find((component) => component.id === id)?.name).filter(Boolean) ?? [];

  return (
    <main className={styles.pageContent}>
      <PageHeader
        eyebrow="CHANGE REVIEW / NEW"
        title="New Impact Analysis"
        description="Describe a proposed change and review a clearly simulated outcome against the illustrative system map. No live analysis engine runs."
        action={<Link className={styles.buttonQuiet} href="/workspace/connected/history">Analysis history <ArrowRight size={14} /></Link>}
      />
      <DemoBanner />

      <div className={styles.analysisLayout} style={{ marginTop: ".75rem" }}>
        <form className={styles.formCard} onSubmit={runDemo}>
          <section className={styles.formSection}>
            <div className={styles.formSectionHeading}><span className={styles.formSectionNumber}>01</span><div><h2>Change proposal</h2><p>Summarize what may change and why.</p></div></div>
            <div className={`${styles.fieldGrid} ${styles.fieldGridSingle}`}>
              <div className={styles.fieldBlock}>
                <label htmlFor="proposal-title">Change title <span aria-hidden="true">*</span></label>
                <input className={styles.textInput} id="proposal-title" required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Replace PostgreSQL with MongoDB" />
              </div>
              <div className={styles.fieldBlock}>
                <label htmlFor="proposal-description">Detailed description <span aria-hidden="true">*</span></label>
                <textarea className={styles.textArea} id="proposal-description" required maxLength={1200} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Describe the proposed change, its intended scope, and what you expect to be different." />
              </div>
              <div className={styles.fieldGrid}>
                <div className={styles.fieldBlock}><label htmlFor="proposal-category">Change category</label><select className={styles.selectInput} id="proposal-category" value={category} onChange={(event) => setCategory(event.target.value)}>{changeCategories.map((item) => <option key={item}>{item}</option>)}</select></div>
                <div className={styles.fieldBlock}><label htmlFor="proposal-project">Affected project or system</label><select className={styles.selectInput} id="proposal-project" value={project} onChange={(event) => setProject(event.target.value)}>{[...new Set(systemComponents.map((component) => component.project))].map((item) => <option key={item}>{item}</option>)}</select></div>
              </div>
            </div>
          </section>

          <section className={styles.formSection}>
            <div className={styles.formSectionHeading}><span className={styles.formSectionNumber}>02</span><div><h2>Scope</h2><p>Select the components the proposal directly changes.</p></div></div>
            <div className={styles.fieldBlock}>
              <span className={styles.fieldLabel}>Components involved <span aria-hidden="true">*</span></span>
              <div className={styles.componentPicker}>
                {systemComponents.map((component) => <label className={styles.componentChoice} key={component.id}>
                  <input type="checkbox" checked={componentIds.includes(component.id)} onChange={() => toggleComponent(component.id)} />
                  <span><strong>{component.name}</strong><small>{component.project}</small></span>
                </label>)}
              </div>
              {!componentIds.length && <span className={styles.formError}>Select at least one component to run the demo flow.</span>}
            </div>
            <div className={`${styles.fieldGrid} ${styles.fieldGridSingle}`} style={{ marginTop: ".75rem" }}>
              <div className={styles.fieldBlock}><label htmlFor="proposal-reason">Expected reason for change <span aria-hidden="true">*</span></label><input className={styles.textInput} id="proposal-reason" required maxLength={400} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="What outcome are you aiming for?" /></div>
              <div className={styles.fieldBlock}><label htmlFor="proposal-constraints">Constraints or additional context <span className={styles.fieldHint}>(optional)</span></label><textarea className={styles.textArea} id="proposal-constraints" maxLength={800} value={constraints} onChange={(event) => setConstraints(event.target.value)} placeholder="Timing, compatibility requirements, service ownership, or other constraints." /></div>
            </div>
          </section>

          <section className={styles.formSection}>
            <div className={styles.formSectionHeading}><span className={styles.formSectionNumber}>03</span><div><h2>Analysis configuration</h2><p>Choose which illustrative views to include.</p></div></div>
            <div className={styles.configGrid}>
              {([
                ["direct", "Direct impact analysis", "Show components linked to the selected change."],
                ["extended", "Extended dependency analysis", "Follow relationships to upstream systems."],
                ["risk", "Risk assessment", "Display sample risk prompts for review."],
                ["evidence", "Evidence and confidence review", "Show data limitations and validation steps."],
              ] as const).map(([id, label, detail]) => <label className={styles.configChoice} key={id}>
                <input type="checkbox" checked={configuration[id]} onChange={(event) => setConfiguration((current) => ({ ...current, [id]: event.target.checked }))} />
                <span><strong>{label}</strong><small>{detail}</small></span>
              </label>)}
            </div>
          </section>

          <div className={styles.formSubmitRow}>
            <p>This frontend demo stores the latest proposal in this browser only. It does not send credentials or contact an analysis service.</p>
            <button className={styles.buttonPrimary} type="submit" disabled={!componentIds.length}><FileSearch size={15} /> Run Impact Analysis</button>
          </div>
        </form>

        <aside className={styles.analysisSide} aria-label="Analysis guidance">
          <div className={styles.sideInfo}><StatusBadge tone="preview">Simulation only</StatusBadge><h3>What this preview does</h3><p>It uses the shared example architecture to illustrate how a change review could be presented. It does not inspect real systems, schemas, or organizational records.</p></div>
          <div className={styles.sideInfo}><h3>Before you run it</h3><ul><li>Select the components the proposal changes directly.</li><li>Use the description and constraints to frame your review.</li><li>Treat every risk and recommendation as a sample prompt.</li></ul></div>
          <div className={styles.sideInfo}><h3>Example architecture</h3><p>{systemComponents.length} components and {systemRelationships.length} relationships are included in the fictional Northstar Systems workspace.</p><Link className={styles.inlineLink} href="/workspace/connected/dependency-map">Open Dependency Map <ArrowRight size={13} /></Link></div>
        </aside>
      </div>

      {result && <section className={styles.resultPanel} aria-labelledby="simulation-title">
        <div className={styles.resultPanelHeader}><div><p className={styles.pageEyebrow}>SIMULATED OUTPUT · DEMO ONLY</p><h2 id="simulation-title">Review this illustrative result</h2></div>{result.configuration.risk ? <StatusBadge tone={result.risk.toLowerCase() as "high" | "moderate" | "low"}>{result.risk} · sample risk</StatusBadge> : <StatusBadge>Risk assessment omitted</StatusBadge>}</div>
        <p>No analysis engine ran. This local preview follows the selected component relationships and shows example content for the proposal “{result.title}.”</p>
        <div className={styles.resultStats}>
          <div className={styles.resultStat}><strong>{result.directComponentIds.length}</strong><span>Directly affected · demo</span></div>
          <div className={styles.resultStat}><strong>{result.indirectComponentIds.length}</strong><span>Indirectly affected · demo</span></div>
          <div className={styles.resultStat}><strong>{result.configuration.evidence ? "Medium" : "—"}</strong><span>{result.configuration.evidence ? "Illustrative confidence" : "Evidence review omitted"}</span></div>
        </div>
        {directComponents.length > 0 && <><p className={styles.sectionKicker}>DIRECTLY AFFECTED COMPONENTS · SAMPLE</p><div className={styles.componentPills}>{directComponents.map((name) => <span className={styles.componentPill} key={name}>{name}</span>)}</div></>}
        {indirectComponents.length > 0 && <><p className={styles.sectionKicker} style={{ marginTop: ".65rem" }}>INDIRECTLY AFFECTED COMPONENTS · SAMPLE</p><div className={styles.componentPills}>{indirectComponents.map((name) => <span className={styles.componentPill} key={name}>{name}</span>)}</div></>}
        {result.configuration.risk && <ul className={styles.resultList}>
          <li><CircleAlert size={14} /> Review data contracts and migration or rollback assumptions with the relevant service owners.</li>
          <li><ShieldCheck size={14} /> Validate the proposal in a non-production environment before treating it as an implementation plan.</li>
          {result.configuration.evidence && <li><ClipboardCheck size={14} /> Confidence is limited to this fictional dependency map; no evidence sources were queried.</li>}
        </ul>}
        <div className={styles.resultActionRow}><span><Check size={13} /> Saved locally for the demo report view</span><button className={styles.buttonPrimary} onClick={() => router.push("/workspace/connected/reports#latest")}>Open illustrative report <ArrowRight size={14} /></button></div>
      </section>}
    </main>
  );
}
