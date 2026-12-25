import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Background, Controls, MarkerType, ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { Tone } from "./primitives";

export interface FlowNode {
  id: string;
  label: string;
  /** A second, quieter line. */
  detail?: string;
  tone?: Tone;
  /** Column (left to right) and row (top to bottom). Left out: laid out in order, one column per step. */
  col?: number;
  row?: number;
}
export interface FlowEdge {
  from: string;
  to: string;
  label?: string;
}

const FILL: Record<Tone, [string, string]> = {
  act: ["var(--ds-role-primary-container)", "var(--ds-role-primary)"],
  go: ["var(--ds-role-secondary-container)", "var(--ds-role-secondary)"],
  warn: ["var(--ds-role-tertiary-container)", "var(--ds-role-tertiary)"],
  stop: ["var(--ds-role-error-container)", "var(--ds-role-error)"],
  none: ["var(--ds-role-surface)", "var(--ds-role-outline)"],
};

/**
 * A flowchart: what leads to what. Use for a space's launch order, a session's agents, a sync's steps.
 *
 * With `onPick` the chart is a group of buttons: Tab reaches each box, Enter or Space picks it. Without one
 * it is a picture and nothing inside takes focus.
 */
export function Flow({
  nodes,
  edges,
  height = 280,
  onPick,
  label = "Flowchart",
}: {
  nodes: FlowNode[];
  edges: FlowEdge[];
  height?: number;
  onPick?: (id: string) => void;
  /** What the chart shows, read aloud: "Launch order of shop". */
  label?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(read);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  // Too wide to read when fitted: start at the left at full size and let the person drag along it.
  const columns = Math.max(1, ...nodes.map((n, i) => (n.col ?? i) + 1));
  const rows = Math.max(1, ...nodes.map((n) => (n.row ?? 0) + 1));
  // On a phone the steps run down the page instead of off its side. Flows with many branches stay sideways.
  const down = width > 0 && width < 560 && rows <= 2;
  const wide = !down && width > 0 && width / (columns * 244) < 0.75;
  const rfNodes = useMemo<Node[]>(
    () =>
      nodes.map((n, i) => {
        const [bg, border] = FILL[n.tone ?? "none"];
        return {
          id: n.id,
          position: down ? { x: (n.row ?? 0) * 192, y: (n.col ?? i) * 84 } : { x: (n.col ?? i) * 244, y: (n.row ?? 0) * 76 },
          ariaRole: onPick ? "button" : undefined,
          ariaLabel: n.detail ? `${n.label}, ${n.detail}` : n.label,
          data: {
            label: (
              <div className="text-left leading-tight">
                <div className="font-semibold">{n.label}</div>
                {n.detail ? <div className="text-[11px] opacity-75">{n.detail}</div> : null}
              </div>
            ),
          },
          sourcePosition: (down ? "bottom" : "right") as never,
          targetPosition: (down ? "top" : "left") as never,
          style: {
            background: bg,
            border: `1.5px solid ${border}`,
            borderRadius: 4,
            color: "var(--ds-role-on-surface)",
            fontSize: 12,
            padding: "6px 10px",
            width: 180,
          },
        };
      }),
    [nodes, down, onPick],
  );
  // React Flow selects a focused node on Enter; here Enter and Space also pick it, as a click does.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!onPick || (e.key !== "Enter" && e.key !== " ")) return;
    const id = (e.target as HTMLElement).closest<HTMLElement>(".react-flow__node")?.dataset.id;
    if (!id) return;
    e.preventDefault();
    onPick(id);
  };
  const rfEdges = useMemo<Edge[]>(
    () =>
      edges.map((e) => ({
        id: `${e.from}->${e.to}`,
        source: e.from,
        target: e.to,
        label: e.label,
        markerEnd: { type: MarkerType.ArrowClosed, color: "var(--ds-role-outline)" },
        style: { stroke: "var(--ds-role-outline)" },
        labelStyle: { fontSize: 11, fill: "var(--ds-role-on-surface)" },
        labelBgStyle: { fill: "var(--ds-role-surface)" },
      })),
    [edges],
  );
  return (
    <div
      ref={box}
      style={{ height: down ? columns * 84 + 24 : height }}
      className="border-b border-hair [&_.react-flow\_\_handle]:opacity-0"
      role={onPick ? "group" : "img"}
      aria-label={label}
      onKeyDown={onPick ? onKeyDown : undefined}
    >
      {onPick ? (
        // The same boxes as plain buttons, for a screen reader that cannot see inside the canvas. Out of the tab
        // order: the boxes themselves take focus (nodesFocusable), so each step is one visible stop, not two.
        <ul className="sr-only">
          {nodes.map((n) => (
            <li key={n.id}>
              <button type="button" tabIndex={-1} onClick={() => onPick(n.id)}>
                {n.detail ? `${n.label}, ${n.detail}` : n.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <ReactFlow
        key={down ? "down" : wide ? "wide" : "fit"}
        defaultViewport={{ x: 16, y: 20, zoom: 0.9 }}
        nodes={rfNodes}
        edges={rfEdges}
        fitView={!wide}
        minZoom={0.4}
        fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
        nodesDraggable={false}
        nodesConnectable={false}
        nodesFocusable={!!onPick}
        edgesFocusable={false}
        proOptions={{ hideAttribution: true }}
        onNodeClick={onPick ? (_, n) => onPick(n.id) : undefined}
      >
        <Background gap={16} color="var(--ds-role-outline-variant)" bgColor="var(--ds-role-surface)" />
        {nodes.length > 8 ? <Controls showInteractive={false} /> : null}
      </ReactFlow>
    </div>
  );
}
