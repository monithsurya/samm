"use client";
import { ReactFlow, Background, BackgroundVariant, Position, type Node, type Edge } from "@xyflow/react";
import "@xyflow/react/dist/style.css";

const W = 150, H = 40;
const raw: [string, string, number, number][] = [
  ["infra", "Infrastructure", 0, 40], ["db", "Database", 0, 190], ["api", "Backend API", 220, 115],
  ["ai", "AI Models", 440, 0], ["apps", "Applications", 440, 115], ["wf", "Workflows", 440, 230], ["teams", "Teams", 660, 175],
];
const nodes: Node[] = raw.map(([id, label, x, y]) => ({
  id, position: { x, y }, data: { label }, width: W, height: H, className: id === "db" ? "origin" : "",
  sourcePosition: Position.Right, targetPosition: Position.Left,
  handles: [
    { type: "source", position: Position.Right, x: W, y: H / 2 },
    { type: "target", position: Position.Left, x: 0, y: H / 2 },
  ],
}));
const hot = ["db-api", "api-apps", "apps-teams"];
const edges: Edge[] = [["infra", "api"], ["db", "api"], ["api", "ai"], ["api", "apps"], ["api", "wf"], ["apps", "teams"], ["wf", "teams"]]
  .map(([s, t]) => ({ id: `${s}-${t}`, source: s, target: t, type: "smoothstep", className: hot.includes(`${s}-${t}`) ? "hot" : "" }));

export function DependencyGraph() {
  return (
    <figure className="nx">
      <div className="h-[340px] w-full overflow-hidden rounded-lg border border-line bg-bg2" aria-label="Static dependency map from Database through Backend API to applications, workflows and teams" role="img">
        <ReactFlow nodes={nodes} edges={edges} width={820} height={340} fitView fitViewOptions={{ padding: 0.15 }}
          nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} panOnDrag={false} panOnScroll={false}
          zoomOnScroll={false} zoomOnPinch={false} zoomOnDoubleClick={false} preventScrolling={false}
          colorMode="dark" proOptions={{ hideAttribution: true }}>
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#1F1F27" bgColor="#0D0D12" />
        </ReactFlow>
      </div>
      <figcaption className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
        <span><span className="mr-2 inline-block size-2 rounded-full bg-violet" />Proposed change and one possible impact path</span>
        <span>Illustrative map, not generated from real systems</span>
      </figcaption>
    </figure>
  );
}
