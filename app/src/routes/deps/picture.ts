import type { FlowEdge, FlowNode } from "@/components/bolt";
import { KINDS, KIND_WORDS, isCurrent, nodeTo, projectDepTo, tone, toneRank, worstTone, type ComponentFacts, type ProjectFacts } from "./shared";
import type { DepGraph, DepKind } from "./types";

/** A Flow stays readable at about ten rows a column. Past that the rest are counted, and the tables list them. */
export const MAX_COMPONENTS = 12;
export const MAX_PROJECTS = 10;

export interface Picture {
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Where picking each node goes. */
  links: Record<string, string>;
  rows: number;
  /** "kinds": cores → kinds → projects. "components": cores → components → projects. */
  level: "kinds" | "components";
  /** Components in what the chips pick, and how many of them are drawn. */
  components: number;
  componentsDrawn: number;
  /** Out-of-date components left out only because the picture is full. */
  componentsOver: number;
  projects: number;
  projectsDrawn: number;
}

/** Projects, worst first: the most out of date at the top. */
const byWorst = (a: ProjectFacts, b: ProjectFacts) => toneRank(tone(a.node.tone)) - toneRank(tone(b.node.tone)) || b.node.outOfDate - a.node.outOfDate || a.node.label.localeCompare(b.node.label);

/** Rows numbered within each column, in the order given. */
function place(nodes: Omit<FlowNode, "row">[]): { nodes: FlowNode[]; rows: number } {
  const next: Record<number, number> = {};
  const out = nodes.map((n) => {
    const row = next[n.col ?? 0] ?? 0;
    next[n.col ?? 0] = row + 1;
    return { ...n, row };
  });
  return { nodes: out, rows: Math.max(1, ...Object.values(next)) };
}

/**
 * The picture on the overview. With no chip it is grouped by kind, so the whole centre fits: each core, the
 * kinds it provides, and the projects with something out of date. A kind or state chip draws the components
 * themselves; `all` draws every one of them, current ones included.
 */
export function picture(g: DepGraph, comps: ComponentFacts[], projects: ProjectFacts[], opts: { kind: DepKind | null; state: string; all: boolean; withAll: string }): Picture {
  const cores = g.nodes.filter((n) => n.type === "core");
  const links: Record<string, string> = {};
  const head: Omit<FlowNode, "row">[] = cores.map((c) => {
    links[c.id] = nodeTo(c);
    return { id: c.id, label: c.label, detail: c.detail, tone: tone(c.tone), col: 0 };
  });
  const found = new Set(cores.filter((c) => c.type === "core" && c.found).map((c) => c.id));
  const edges: FlowEdge[] = [];
  const kindOf = new Map(comps.map((f) => [f.node.id, f.node.kind]));

  if (!opts.kind && opts.state === "all" && !opts.all) {
    // Cores → kinds → the projects with something out of date.
    const kinds = KINDS.filter((k) => comps.some((f) => f.node.kind === k));
    const kindNodes = kinds.map((k) => {
      const inKind = comps.filter((f) => f.node.kind === k);
      const behind = inKind.filter((f) => f.outOfDate > 0 || f.node.unresolved).length;
      // A red box says how many are red, so the colour is not read as "out of date".
      const red = inKind.filter((f) => tone(f.node.tone) === "stop").length;
      const id = `kind:${k}`;
      links[id] = `/dependencies?kind=${k}`;
      for (const core of new Set(inKind.filter((f) => !f.node.unresolved).map((f) => `core:${f.node.core}`))) if (found.has(core)) edges.push({ from: core, to: id });
      return {
        id,
        label: KIND_WORDS[k],
        detail: (behind ? `${behind} of ${inKind.length} out of date` : `${inKind.length} current`) + (red ? ` · ${red} missing or not in source` : ""),
        tone: worstTone(inKind.map((f) => tone(f.node.tone))),
        col: 1,
      };
    });
    const late = projects.filter((p) => p.node.outOfDate > 0).sort(byWorst);
    const shown = late.slice(0, MAX_PROJECTS);
    const shownIds = new Set(shown.map((p) => p.node.id));
    const tail: Omit<FlowNode, "row">[] = shown.map((p) => {
      links[p.node.id] = projectDepTo(p.node.project);
      return { id: p.node.id, label: p.node.label, detail: p.node.detail, tone: tone(p.node.tone), col: 2 };
    });
    const folded = projects.length - shown.length;
    if (folded > 0) {
      tail.push({ id: "more:projects", label: `${folded} more projects`, detail: late.length > shown.length ? `${late.length - shown.length} out of date, the rest current` : "all current", col: 2 });
      links["more:projects"] = opts.withAll;
    }
    // One edge per kind and project, labelled with how many of that kind are out of date there.
    const count = new Map<string, number>();
    for (const e of g.edges) {
      const k = kindOf.get(e.from);
      if (!k || !shownIds.has(e.to) || isCurrent(e.state)) continue;
      const key = `kind:${k}|${e.to}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    }
    for (const [key, n] of count) {
      const [from, to] = key.split("|");
      edges.push({ from, to, label: String(n) });
    }
    const placed = place([...head, ...kindNodes, ...tail]);
    return { ...placed, edges, links, level: "kinds", components: comps.length, componentsDrawn: 0, componentsOver: 0, projects: projects.length, projectsDrawn: shown.length };
  }

  // Cores → components → projects. Without `all`, the current ones are folded and the picture keeps the worst.
  const wanted = opts.all || opts.state !== "all" ? comps : comps.filter((f) => f.outOfDate > 0 || f.node.unresolved || f.node.kind === "dsVersion");
  const ordered = [...wanted].sort((a, b) => a.node.row - b.node.row);
  const drawn = opts.all ? ordered : ordered.slice(0, MAX_COMPONENTS);
  const drawnIds = new Set(drawn.map((f) => f.node.id));
  const middle: Omit<FlowNode, "row">[] = drawn.map((f) => {
    links[f.node.id] = nodeTo(f.node);
    if (!f.node.unresolved && found.has(`core:${f.node.core}`)) edges.push({ from: `core:${f.node.core}`, to: f.node.id });
    return { id: f.node.id, label: f.node.label, detail: f.node.detail, tone: tone(f.node.tone), col: 1 };
  });
  const reachedIds = new Set(g.edges.filter((e) => drawnIds.has(e.from)).map((e) => e.to));
  const reached = projects.filter((p) => reachedIds.has(p.node.id)).sort(byWorst);
  const shown = opts.all ? reached : reached.slice(0, MAX_PROJECTS);
  const shownIds = new Set(shown.map((p) => p.node.id));
  const tail: Omit<FlowNode, "row">[] = shown.map((p) => {
    links[p.node.id] = projectDepTo(p.node.project);
    return { id: p.node.id, label: p.node.label, detail: p.node.detail, tone: tone(p.node.tone), col: 2 };
  });
  if (reached.length > shown.length) {
    tail.push({ id: "more:projects", label: `${reached.length - shown.length} more projects`, detail: "in the table below", col: 2 });
    links["more:projects"] = opts.withAll;
  }
  // The project's box says its state; a version is the one label worth drawing on the line.
  for (const e of g.edges) if (drawnIds.has(e.from) && shownIds.has(e.to)) edges.push({ from: e.from, to: e.to, label: /\d/.test(e.label) ? e.label : undefined });
  const placed = place([...head, ...middle, ...tail]);
  return {
    ...placed,
    edges,
    links,
    level: "components",
    components: comps.length,
    componentsDrawn: drawn.length,
    componentsOver: wanted.length - drawn.length,
    projects: reached.length,
    projectsDrawn: shown.length,
  };
}

