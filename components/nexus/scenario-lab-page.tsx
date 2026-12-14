"use client";

import { useState, type FormEvent } from "react";
import { Check, Info, Plus, Trash2 } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { DemoBanner, PageHeader, StatusBadge } from "@/components/nexus/shared";
import { demoScenarios, systemComponents, type DemoScenario } from "@/lib/nexus-demo-data";

const comparisonRows = ["Expected impact", "Potential risks", "Complexity", "Dependencies affected", "Operational considerations", "Advantages & trade-offs"] as const;

export function ScenarioLabPage() {
  const [selectedIds, setSelectedIds] = useState(demoScenarios.map((scenario) => scenario.id));
  const [customScenarios, setCustomScenarios] = useState<DemoScenario[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [customTitle, setCustomTitle] = useState("");
  const options = [...demoScenarios, ...customScenarios];
  const selected = options.filter((scenario) => selectedIds.includes(scenario.id));

  const toggle = (id: string) => setSelectedIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const createScenario = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanTitle = customTitle.trim();
    if (!cleanTitle) return;
    const id = `custom-${Date.now()}`;
    setCustomScenarios((current) => [...current, {
      id,
      title: cleanTitle,
      summary: "Not evaluated in this frontend demo.",
      impact: "Not evaluated · requires analysis",
      risks: "Not evaluated · requires analysis",
      complexity: "Not evaluated · requires analysis",
      componentIds: [],
      operations: "Not evaluated · requires analysis",
      tradeoffs: "Not evaluated · requires analysis",
    }]);
    setSelectedIds((current) => [...current, id]);
    setCustomTitle("");
    setFormOpen(false);
  };

  const valueFor = (scenario: DemoScenario, row: typeof comparisonRows[number]) => {
    if (scenario.id.startsWith("custom-")) return "Not evaluated. Run a separate analysis to assess this option.";
    switch (row) {
      case "Expected impact": return `${scenario.summary} ${scenario.impact}`;
      case "Potential risks": return scenario.risks;
      case "Complexity": return scenario.complexity;
      case "Dependencies affected": return scenario.componentIds.map((id) => systemComponents.find((component) => component.id === id)?.name).filter(Boolean).join(", ");
      case "Operational considerations": return scenario.operations;
      case "Advantages & trade-offs": return scenario.tradeoffs;
    }
  };

  return <main className={styles.pageContent}>
    <PageHeader eyebrow="DECISION SUPPORT / SCENARIOS" title="Scenario Lab" description="Compare possible paths before a change. These sample trade-offs are illustrative prompts, not engineering predictions." action={<button className={styles.buttonQuiet} onClick={() => setFormOpen((open) => !open)}><Plus size={14} /> Create Scenario</button>} />
    <DemoBanner />
    <div className={styles.scenarioIntro} style={{ marginTop: ".75rem" }}>
      <div><p className={styles.pageEyebrow}>SAMPLE DECISION</p><h2>Choosing a database architecture</h2><p>Compare options for the shared PostgreSQL data store in the Northstar Systems example.</p></div>
      <StatusBadge tone="preview">Illustrative comparison</StatusBadge>
    </div>

    {formOpen && <form className={styles.scenarioCreateForm} onSubmit={createScenario}>
      <label htmlFor="scenario-name">Scenario name</label>
      <input id="scenario-name" required maxLength={100} value={customTitle} onChange={(event) => setCustomTitle(event.target.value)} placeholder="Name a possible option" />
      <button className={styles.buttonPrimary} type="submit"><Plus size={14} /> Add scenario</button>
    </form>}

    <div className={styles.scenarioChoices}>
      {options.map((scenario, index) => <label className={styles.scenarioChoice} key={scenario.id}>
        <input type="checkbox" checked={selectedIds.includes(scenario.id)} onChange={() => toggle(scenario.id)} />
        <span><strong>{String.fromCharCode(65 + index)} · {scenario.title}</strong><small>{scenario.summary}{scenario.id.startsWith("custom-") ? " This option has not been evaluated." : " · sample"}</small></span>
      </label>)}
    </div>

    {selected.length ? <div className={styles.scenarioTableWrap}>
      <table className={styles.scenarioTable}>
        <caption className={styles.srOnly}>Illustrative comparison of selected database architecture scenarios. Not engineering predictions.</caption>
        <thead><tr><th scope="col">COMPARISON</th>{selected.map((scenario) => <th scope="col" key={scenario.id}>{scenario.title}</th>)}</tr></thead>
        <tbody>{comparisonRows.map((row) => <tr key={row}><th scope="row">{row}</th>{selected.map((scenario) => <td key={scenario.id}>{valueFor(scenario, row)}</td>)}</tr>)}</tbody>
      </table>
    </div> : <div className={styles.noScenario}><Info size={16} /><span>Select at least one scenario to compare.</span><button onClick={() => setSelectedIds([demoScenarios[0].id])}>Restore an example</button></div>}

    <div className={styles.scenarioFootnote}><Info size={14} /><span>Every value in this comparison is illustrative demo content. No database benchmark, production telemetry, or engineering analysis has been run.</span></div>
    {customScenarios.length > 0 && <div className={styles.customScenarioList}><span>{customScenarios.length} user-created scenario{customScenarios.length === 1 ? "" : "s"} · held in this page session</span><button onClick={() => { setCustomScenarios([]); setSelectedIds((current) => current.filter((id) => !id.startsWith("custom-"))); }}><Trash2 size={13} /> Clear custom options</button><span className={styles.srOnly}><Check />Custom scenarios have not been evaluated.</span></div>}
  </main>;
}
