"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { ArrowDownRight, ArrowRight, Boxes, Cloud, Database, Fingerprint, Gauge, Layers3, Search, Server, Waypoints, Workflow } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { DemoBanner, PageHeader, StatusBadge } from "@/components/nexus/shared";
import { demoEnvironment, getComponentRelationships, getImpactedComponents, systemComponents, systemRelationships, type ComponentId, type SystemComponent } from "@/lib/nexus-demo-data";

const componentIcons: Record<ComponentId, typeof Server> = {
  frontend: Layers3,
  gateway: Waypoints,
  backend: Server,
  database: Database,
  identity: Fingerprint,
  payments: Gauge,
  cloud: Cloud,
  ai: Workflow,
};

const baseNodes: Node[] = systemComponents.map((component) => ({
  id: component.id,
  type: "component",
  position: component.position,
  data: { component },
  draggable: true,
}));

const baseEdges: Edge[] = systemRelationships.map((relationship) => ({
  id: relationship.id,
  source: relationship.source,
  target: relationship.target,
  label: relationship.label,
  type: "smoothstep",
  markerEnd: { type: MarkerType.ArrowClosed, color: "#77718e", width: 12, height: 12 },
  style: { stroke: "#666179", strokeWidth: 1.25 },
  labelStyle: { fill: "#b0a9d4", fontSize: 9 },
  labelBgStyle: { fill: "#101014", fillOpacity: 1 },
  labelBgPadding: [4, 3] as [number, number],
}));

function ComponentNode({ data, selected }: NodeProps) {
  const component = data.component as SystemComponent;
  const Icon = componentIcons[component.id];
  return <div className={styles.rfNode}>
    <Handle type="target" position={Position.Left} />
    <div className={styles.rfNodeHeader}><span className={styles.rfNodeIcon}><Icon size={13} /></span><strong>{component.name}</strong></div>
    <span className={styles.rfNodeType}>{selected ? `${component.type} · selected` : component.type}</span>
    <Handle type="source" position={Position.Right} />
  </div>;
}

const nodeTypes = { component: ComponentNode };

function FitMapButton() {
  const { fitView } = useReactFlow();
  return <button className={styles.buttonQuiet} onClick={() => fitView({ padding: .16, duration: 0 })}><Boxes size={14} /> Fit to view</button>;
}

function DependencyCanvas() {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<ComponentId>("backend");
  const filteredNodes = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return baseNodes;
    return baseNodes.filter((node) => `${node.data.component.name} ${node.data.component.type} ${node.data.component.project}`.toLowerCase().includes(normalized));
  }, [query]);
  const visibleIds = new Set(filteredNodes.map((node) => node.id));
  const filteredEdges = useMemo(() => baseEdges.filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target)), [filteredNodes]);
  const selected = systemComponents.find((component) => component.id === selectedId) ?? systemComponents[0];
  const relations = getComponentRelationships(selected.id);
  const impact = getImpactedComponents([selected.id]);
  const indirect = impact.indirect.map((id) => systemComponents.find((component) => component.id === id)).filter((item): item is SystemComponent => Boolean(item));

  return <>
    <div className={styles.mapToolbar}>
      <p>{systemComponents.length} components · {systemRelationships.length} relationships · all illustrative</p>
      <div className={styles.mapControls}>
        <label className={styles.mapSearch}><Search size={14} /><span className={styles.srOnly}>Filter architecture components</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter components…" /></label>
        <FitMapButton />
      </div>
    </div>
    <div className={styles.dependencyLayout}>
      <div className={styles.graphPanel}>
        <div className={styles.graphCanvas}>
          <ReactFlow
            nodes={filteredNodes}
            edges={filteredEdges}
            nodeTypes={nodeTypes}
            onNodeClick={(_, node) => setSelectedId(node.id as ComponentId)}
            fitView
            fitViewOptions={{ padding: .16, duration: 0 }}
            minZoom={.25}
            maxZoom={1.5}
            nodesConnectable={false}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#29292f" />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable nodeColor="#77718e" maskColor="rgba(0,0,0,.45)" />
            {!filteredNodes.length && <div className={styles.mapEmpty}>No components match “{query}”.</div>}
          </ReactFlow>
        </div>
        <div className={styles.graphLegend}><span><i className={styles.legendLine} /> Direction of dependency</span><span><StatusBadge tone="preview">DEMO</StatusBadge> Fictional system map</span></div>
      </div>

      <aside className={styles.graphDetails} aria-labelledby="selected-component-title">
        <div>
          <p className={styles.pageEyebrow}>SELECTED COMPONENT</p>
          <h2 id="selected-component-title">{selected.name}</h2>
          <p>{selected.type} · {selected.project} · sample</p>
        </div>
        <p>{selected.description}</p>
        <div className={styles.graphDetailGroup}>
          <strong>Depends on directly · {relations.dependsOn.length}</strong>
          {relations.dependsOn.length ? relations.dependsOn.map((relationship) => <div className={styles.graphRelation} key={relationship.id}><span>{systemComponents.find((item) => item.id === relationship.target)?.name}</span><small>{relationship.label}</small></div>) : <p>No outgoing relationships in this example.</p>}
        </div>
        <div className={styles.graphDetailGroup}>
          <strong>Directly used by · {relations.usedBy.length}</strong>
          {relations.usedBy.length ? relations.usedBy.map((relationship) => <div className={styles.graphRelation} key={relationship.id}><span>{systemComponents.find((item) => item.id === relationship.source)?.name}</span><small>{relationship.label}</small></div>) : <p>No upstream consumers in this example.</p>}
        </div>
        <div className={styles.graphDetailGroup}>
          <strong>Indirectly affected · {indirect.length}</strong>
          {indirect.length ? indirect.map((component) => <div className={styles.graphRelation} key={component.id}><span>{component.name}</span><small>transitive · sample</small></div>) : <p>No indirect consumers found in the sample map.</p>}
        </div>
        <div className={styles.graphDetailGroup}><strong>Relationship notes</strong>{relations.dependsOn.map((relationship) => <p className={styles.relationshipNote} key={relationship.id}>{relationship.description}</p>)}{!relations.dependsOn.length && <p>Select nodes to inspect their example relationships.</p>}</div>
      </aside>
    </div>
    <p className={styles.mapFootnote}><ArrowDownRight size={14} /> Relationship direction follows the sample service call or hosting dependency. This graph is illustrative and was not discovered from a live environment. <Link href="/workspace/connected/analysis">Review a proposed change <ArrowRight size={13} /></Link></p>
    <p className={styles.srOnly}>{demoEnvironment.notice}</p>
  </>;
}

export function DependencyMapPage() {
  return <main className={styles.pageContent}>
    <PageHeader eyebrow="SYSTEMS / DEPENDENCIES" title="Dependency Map" description="Inspect an illustrative view of services, data stores, and infrastructure in the sample Northstar Systems architecture." />
    <DemoBanner />
    <section style={{ marginTop: ".75rem" }}><ReactFlowProvider><DependencyCanvas /></ReactFlowProvider></section>
  </main>;
}
