import { ActionButton, Go, Status, fmt, useCall, useUi, type ActionDef, type Column, type Tone } from "@/components/bolt";
import type { ComponentNode, CoreAction, DepEdge, DepGraph, DepKind, DepNode, DepState, DepTone, ProjectNode } from "./types";

/** Every component kind the core knows, in the order the chips show them. */
export const KINDS: DepKind[] = ["skills", "rules", "hooks", "mcp", "agents", "plugins", "commands", "dsVersion", "dsParts", "shared"];

/** Plural words for the kind chips. */
export const KIND_WORDS: Record<DepKind, string> = {
  skills: "Skills",
  rules: "Rules",
  hooks: "Hooks",
  mcp: "MCP servers",
  agents: "Agents",
  plugins: "Plugins",
  commands: "Commands",
  dsVersion: "Design system",
  dsParts: "Design-system parts",
  shared: "Shared components",
};

export const CORE_WORDS: Record<string, string> = { source: "Source tree", ds: "Design system", shared: "Shared components" };

export const DEPS = "/dependencies";
export const crumbs = [{ to: "/dependencies", label: "Dependencies" }];

export const componentTo = (id: string) => `/dependencies/component/${fmt.enc(id.replace(/^component:/, ""))}`;
export const projectDepTo = (project: string) => `/dependencies/project/${fmt.enc(project.replace(/^project:/, ""))}`;
export const coreTo = (id: string) => `/dependencies/core/${fmt.enc(id.replace(/^core:/, ""))}`;

/** Where a graph node leads inside Dependencies: each node has a screen of its own here. */
export function nodeTo(n: DepNode): string {
  if (n.type === "core") return coreTo(n.core);
  if (n.type === "component") return componentTo(n.componentId);
  return projectDepTo(n.project);
}

/** A project's path for the header context: only real folders filter. */
export const projectPath = (project: string | null | undefined) => (project && project.startsWith("/") ? project : null);

/** The core's tone words are the app's tone names. */
export const tone = (t: DepTone | null | undefined): Tone => (t === "warn" || t === "stop" ? t : "none");

/** The worst of some tones, as the core ranks them: stop (missing, unresolved), then warn (out of date), then none. */
const RANK: Record<Tone, number> = { stop: 0, warn: 1, act: 2, go: 2, none: 3 };
export const toneRank = (t: Tone) => RANK[t];
export const worstTone = (tones: Tone[]): Tone => tones.reduce<Tone>((w, t) => (RANK[t] < RANK[w] ? t : w), "none");

export const isCurrent = (s: DepState | null | undefined) => s === "current" || s === "notChecked";

/** The state word, with its dot. */
export function StateCell({ state, label, tone: t }: { state: DepState; label: string; tone: DepTone }) {
  const word = label || state;
  return <Status tone={state === "current" ? "go" : tone(t)}>{word.charAt(0).toUpperCase() + word.slice(1)}</Status>;
}

/** A count of what is out of date: amber when there is any. Out of date is behind, not broken; red is for missing. */
export function OutOfDate({ n }: { n: number }) {
  return n > 0 ? <span className="font-semibold text-warn">{n}</span> : <span className="text-mute">0</span>;
}

/**
 * The core's ActionDef, with the data to refresh once it ran: its own domain and the graph. A push the core
 * sends is a `change` the owning domain previews; the confirm step shows its command before anything runs.
 */
export function coreAction(a: CoreAction, subject?: string): ActionDef {
  const own = a.cmd ? a.cmd.split(".")[0] : undefined;
  return { ...a, subject, refresh: own ? [own, "deps"] : ["deps"] };
}

/** The graph with every component drawn: tables and counts need all of them, the picture folds the current ones. */
export function useGraph() {
  const context = useUi((s) => s.context);
  const filter = useUi((s) => s.filterToContext);
  const args: Record<string, unknown> = { kinds: KINDS };
  if (context && filter && context.projects.length) args.context = context.projects;
  return useCall<DepGraph>("deps.graph", args);
}

/** Per component: who uses it, how many are out of date, whether any is missing. Read from the edges. */
export interface ComponentFacts {
  node: ComponentNode;
  uses: number;
  outOfDate: number;
  missing: number;
}

export function componentFacts(g: DepGraph): ComponentFacts[] {
  const out = new Map<string, ComponentFacts>();
  for (const n of g.nodes) if (n.type === "component") out.set(n.id, { node: n, uses: 0, outOfDate: 0, missing: 0 });
  for (const e of g.edges) {
    const f = out.get(e.from);
    if (!f || !e.state) continue;
    f.uses += 1;
    if (!isCurrent(e.state)) f.outOfDate += 1;
    if (e.state === "missing") f.missing += 1;
  }
  return [...out.values()];
}

/** Per project: its node, the design-system edge, and how many uses are missing. */
export interface ProjectFacts {
  node: ProjectNode;
  missing: number;
  ds: DepEdge | null;
  /** Component node ids that reach it. */
  from: Set<string>;
}

export function projectFacts(g: DepGraph): ProjectFacts[] {
  const out = new Map<string, ProjectFacts>();
  for (const n of g.nodes) if (n.type === "project") out.set(n.id, { node: n, missing: 0, ds: null, from: new Set() });
  for (const e of g.edges) {
    const f = out.get(e.to);
    if (!f) continue;
    f.from.add(e.from);
    if (e.state === "missing") f.missing += 1;
    if (e.from === "component:dsVersion") f.ds = e;
  }
  return [...out.values()];
}

/** A Flow's height for this many rows, kept to what fits on a screen; the chart pans and zooms past it. */
export const flowHeight = (rows: number) => Math.min(640, Math.max(160, rows * 76 + 40));

/** The components table, on the overview and on a core's screen. */
export function componentColumns(): Column<ComponentFacts>[] {
  return [
    { key: "component", header: "Component", value: (f) => f.node.label, cell: (f) => <Go to={componentTo(f.node.componentId)}>{f.node.label}</Go> },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      value: () => "Open",
      cell: (f) => <ActionButton action={openComponent(f.node)} />,
    },
    { key: "kind", header: "Kind", value: (f) => f.node.kindLabel },
    { key: "core", header: "Core", value: (f) => CORE_WORDS[f.node.core] ?? f.node.core, cell: (f) => <Go to={coreTo(f.node.core)}>{CORE_WORDS[f.node.core] ?? f.node.core}</Go> },
    { key: "usedBy", header: "Used by", value: (f) => f.uses, align: "right" },
    { key: "outOfDate", header: "Out of date", value: (f) => f.outOfDate, cell: (f) => <OutOfDate n={f.outOfDate} />, align: "right" },
    {
      key: "source",
      header: "In source",
      value: (f) => (f.node.unresolved ? "Not in source" : null),
      cell: (f) => (f.node.unresolved ? <Status tone="stop">Not in source</Status> : null),
      hideBlank: true,
    },
  ];
}

/** "Open" on a component row: the owning domain's screen for it, else its dependency screen. */
export function openComponent(n: ComponentNode): ActionDef {
  return { label: "Open", kind: "nav", to: n.to ?? componentTo(n.componentId), subject: n.label };
}
