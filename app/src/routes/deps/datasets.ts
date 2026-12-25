import type { Dataset } from "@/lib/datasets";
import { KINDS, componentTo, projectDepTo, tone } from "./shared";
import type { ComponentNode, DepEdge, DepGraph, ProjectNode } from "./types";

/**
 * The dependency datasets: the nodes and edges of `deps.graph`, by column, so a view can show the components,
 * the projects that take them and each adoption as a panel. The graph is asked for every kind, so nothing is
 * folded: a panel counts everything. `deps.project {project}` and `deps.component {id}` need an id, so their
 * tables stay on their record screens.
 */

const DOMAIN = "deps";
const LIST = "/dependencies";
const ARGS = { kinds: KINDS };

/** A dataset over a typed row, as the registry's untyped list wants it. */
const def = <T>(d: Dataset<T>): Dataset => d as unknown as Dataset;

const nodesOf =
  <T>(type: "component" | "project") =>
  (answer: unknown): T[] =>
    (((answer as DepGraph | undefined)?.nodes ?? []) as { type: string }[]).filter((n) => n.type === type) as T[];

/** One adoption: a component taken by a project. The core → component edges are left out: they only say which core. */
interface EdgeRow extends DepEdge {
  component: string;
  project: string;
}

const edgesOf = (answer: unknown): EdgeRow[] =>
  ((answer as DepGraph | undefined)?.edges ?? [])
    .filter((e) => e.state != null)
    .map((e) => ({ ...e, component: e.from.replace(/^component:/, ""), project: e.to.replace(/^project:/, "") }));

export const components = def<ComponentNode>({
  id: "deps.components",
  domain: DOMAIN,
  title: "Components from the cores",
  about: "A skill, rule, hook, MCP server, agent, plugin, command, design-system part or shared component a core provides, with how many projects take it.",
  cmd: "deps.graph",
  args: ARGS,
  rows: nodesOf<ComponentNode>("component"),
  rowKey: (n) => n.id,
  fields: [
    { key: "label", label: "Component", kind: "text" },
    { key: "kindLabel", label: "Kind", kind: "enum", groupable: true },
    { key: "core", label: "Core", kind: "enum", groupable: true },
    { key: "uses", label: "Used by", kind: "number", numeric: true },
    { key: "tone", label: "State", kind: "tone", groupable: true },
    { key: "unresolved", label: "Not in source", kind: "boolean", secondary: true },
    { key: "detail", label: "Detail", kind: "text", secondary: true },
    { key: "componentId", label: "Id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "label",
  tone: (n) => tone(n.tone),
  detailTo: (n) => componentTo(n.componentId),
  listTo: LIST,
});

export const projects = def<ProjectNode>({
  id: "deps.projects",
  domain: DOMAIN,
  title: "Projects and what they take from the cores",
  about: "A project that takes components from the cores, with how many it takes and how many are out of date.",
  cmd: "deps.graph",
  args: ARGS,
  rows: nodesOf<ProjectNode>("project"),
  rowKey: (n) => n.id,
  fields: [
    { key: "label", label: "Project", kind: "text" },
    { key: "uses", label: "Components", kind: "number", numeric: true },
    { key: "outOfDate", label: "Out of date", kind: "number", numeric: true },
    { key: "tone", label: "State", kind: "tone", groupable: true },
    { key: "known", label: "On this Mac", kind: "boolean", groupable: true, secondary: true },
    { key: "project", label: "Project id", kind: "id", mono: true, secondary: true },
    { key: "detail", label: "Detail", kind: "text", secondary: true },
  ],
  nameField: "label",
  projectField: "project",
  tone: (n) => tone(n.tone),
  detailTo: (n) => projectDepTo(n.project),
  listTo: LIST,
});

export const edges = def<EdgeRow>({
  id: "deps.edges",
  domain: DOMAIN,
  title: "Adoptions",
  about: "One component taken by one project: the version or state it has, and whether that is out of date against the core.",
  cmd: "deps.graph",
  args: ARGS,
  rows: edgesOf,
  rowKey: (e) => `${e.from}->${e.to}`,
  fields: [
    { key: "component", label: "Component", kind: "text", groupable: true },
    { key: "project", label: "Project id", kind: "id", mono: true, groupable: true },
    { key: "label", label: "Adopted", kind: "text" },
    { key: "state", label: "State", kind: "enum", groupable: true },
    { key: "driftTo", label: "Drift record", kind: "text", secondary: true },
  ],
  nameField: "component",
  projectField: "project",
  tone: (e) => tone(e.tone),
  detailTo: (e) => componentTo(e.component),
  listTo: LIST,
});

export const datasets: Dataset[] = [components, projects, edges];
