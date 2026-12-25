/** Shapes of what the `deps.*` commands answer. Field for field what Rust sends (see `crates/bolt-core/src/domains/deps.rs`). */

/** Edge and row states. `current` and `notChecked` count as up to date. */
export type DepState = "current" | "notChecked" | "behind" | "drifted" | "missing" | "unresolved";
export type DepTone = "none" | "warn" | "stop";
export type CoreId = "source" | "ds" | "shared";
export type DepKind = "skills" | "rules" | "hooks" | "mcp" | "agents" | "plugins" | "commands" | "dsVersion" | "dsParts" | "shared";

/** An ActionDef as the core sends it: the owning domain's guarded command. */
export interface CoreAction {
  label: string;
  kind: "nav" | "launch" | "change";
  cmd?: string;
  args?: Record<string, unknown>;
  to?: string;
  project?: string;
  tone?: "primary" | "go" | "stop" | "plain";
}

interface NodeBase {
  id: string;
  label: string;
  detail: string;
  tone: DepTone;
  col: number;
  row: number;
  /** The owning domain's screen, or null (a project with no checkout here). */
  to: string | null;
}

export interface CoreNode extends NodeBase {
  type: "core";
  core: CoreId;
  found: boolean;
}

export interface ComponentNode extends NodeBase {
  type: "component";
  kind: DepKind;
  kindLabel: string;
  core: CoreId;
  componentId: string;
  /** Loaded somewhere, but not in the centre. */
  unresolved: boolean;
  uses: number;
}

export interface ProjectNode extends NodeBase {
  type: "project";
  /** Full path, "global" for the runtimes on this Mac, or "scope:<id>" for a control-plane project with no checkout here. */
  project: string;
  known: boolean;
  outsideFilter: boolean;
  uses: number;
  outOfDate: number;
}

export type DepNode = CoreNode | ComponentNode | ProjectNode;

export interface DepEdge {
  from: string;
  to: string;
  label: string;
  /** Null on a core → component edge. */
  state: DepState | null;
  tone: DepTone;
  driftTo: string | null;
}

export interface Core {
  id: CoreId;
  label: string;
  path: string | null;
  found: boolean;
  detail: string;
  lastSync: string | null;
  latest: string | null;
  reason: string | null;
  fix: string | null;
  to: string;
  /** The screen that manages this core (Configuration, Components or Component control). */
  manageTo: string;
  components: number;
}

export interface DepGraph {
  available: boolean;
  readAt: string;
  nodes: DepNode[];
  edges: DepEdge[];
  cores: Core[];
  counts: {
    components: number;
    componentsDrawn: number;
    projects: number;
    projectsDrawn: number;
    edges: number;
    uses: number;
    byState: Partial<Record<DepState, number>>;
  };
  hidden: { components: number; filtered: number; projects: number; byKind: Partial<Record<DepKind, number>> };
  notes: string[];
}

export interface ProjectRow {
  id: string;
  component: string;
  kind: DepKind;
  kindLabel: string;
  core: CoreId;
  coreLabel: string;
  adopted: string;
  detail: string;
  latest: string | null;
  /** Where the centre's side was read: the component's file or folder in its core (`<design system>/releases`). */
  latestSource?: string | null;
  changed: string | null;
  state: DepState;
  stateLabel: string;
  tone: DepTone;
  since: string | null;
  source: string | null;
  to: string;
  projectTo: string | null;
  driftTo: string | null;
  push: CoreAction | null;
  pushNote: string | null;
  suggested: CoreAction;
}

export interface DepProject {
  available: boolean;
  readAt: string;
  project: string;
  projectName: string;
  known: boolean;
  to: string | null;
  scope: string | null;
  counts: { rows: number; outOfDate: number; byState: Partial<Record<DepState, number>> };
  rows: ProjectRow[];
  pushAll: CoreAction | null;
  /** `updates.prepare {project}`: every shared component that is behind, prepared at once. Null when none can be. */
  pushShared?: CoreAction | null;
  notes: string[];
}

export interface ComponentUse {
  project: string;
  projectName: string;
  known: boolean;
  adopted: string;
  detail: string;
  state: DepState;
  stateLabel: string;
  tone: DepTone;
  since: string | null;
  source: string | null;
  to: string | null;
  driftTo: string | null;
  push: CoreAction | null;
  pushNote: string | null;
}

export interface DepComponent {
  available: boolean;
  readAt: string;
  id: string;
  component: string;
  kind: DepKind;
  kindLabel: string;
  core: CoreId;
  coreLabel: string;
  coreFound: boolean;
  coreTo: string;
  source: string | null;
  latest: string | null;
  changed: string | null;
  description: string;
  to: string;
  unresolved: boolean;
  counts: { usedBy: number; outOfDate: number };
  usedBy: ComponentUse[];
  notes: string[];
}

/** What `ds.status` says per project, read only for how many releases a project is behind. */
export interface DsStatusLite {
  available?: boolean;
  latest?: string | null;
  projects?: { project: string; version: string | null; behind: number | null }[];
}
