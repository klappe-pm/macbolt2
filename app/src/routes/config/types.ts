/** Shapes of the JSON the config and drift commands answer with. */

export type State = "in sync" | "drifted" | "missing" | "unmanaged" | "off" | "not checked";

export interface Unavailable {
  available: boolean;
  reason?: string;
  fix?: string;
}

export interface Suggested {
  label: string;
  to?: string;
  how?: string;
  tone?: "primary" | "plain";
}

export interface Scope {
  id: string;
  name: string;
  status: string;
  project: string | null;
  hasCheckout: boolean;
}

export interface Option {
  id: string;
  name: string;
  kind: string;
  group: string;
  description: string;
  source: string | null;
  sourceRel: string | null;
  loaded: string | null;
  state: State;
  detail: string;
  managed: boolean;
  suggested: Suggested;
  on: Record<string, boolean>;
  states: Record<string, State>;
  locked: Record<string, string>;
  details: Record<string, string>;
  deliveredTo: number;
  pending: number;
  changed: string | null;
  added: string | null;
  [extra: string]: unknown;
}

export interface Inventory extends Unavailable {
  kind: string;
  label: string;
  sourceRoot: string;
  matrixFile: string;
  scopes: Scope[];
  overrideScopes: string[];
  options: Option[];
  counts: Record<string, number>;
  pending: number;
}

export interface PermissionRule {
  id: string;
  rule: string;
  group: "allow" | "ask" | "deny";
  action: string;
  does: string;
  tool: string;
  scope: string;
  state: State;
  source: string;
  managed: boolean;
  suggested: Suggested;
}

export interface PermissionProject {
  name: string;
  /** Its folder, when it is on this Mac. */
  project?: string | null;
  status: string | null;
  inherits: boolean | null;
  sandbox: boolean | null;
  sandboxFrom: string | null;
  codexSandbox: string | null;
  codexFrom: string | null;
  ownLevels: string;
}

export interface Permissions extends Unavailable {
  source: string;
  sourceRel: string;
  loaded: string;
  loadedFound: boolean;
  changed: string | null;
  settings: { field: string; value: unknown; key: string }[];
  options: PermissionRule[];
  counts: { allow: number; ask: number; deny: number };
  pending: number;
  projects: PermissionProject[];
  projectsGenerated: string | null;
  projectsSource: string;
}

export interface Model {
  id: string;
  name: string;
  provider: string;
  modelId: string;
  family: string;
  status: string;
  contextWindow: number | null;
  maxOutput: number | null;
  inputPerMtok: number | null;
  outputPerMtok: number | null;
  free: boolean | null;
  efforts: string;
  lastVerified: string;
  description: string;
  usedBy: string;
  source: string;
  sourceRel: string;
  changed: string | null;
  state: State;
  suggested: Suggested;
}

export interface Models extends Unavailable {
  source: string;
  options: Model[];
  aliases: number;
}

export interface History {
  total: number;
  first: string | null;
  last: string | null;
  byDay: { day: string; commits: number }[];
  recent: { hash: string; at: string; author: string; subject: string }[];
}

export interface EditBlock {
  rel?: string;
  target?: "source" | "loaded";
  path: string | null;
  text: string | null;
  editable: boolean;
  reason: string | null;
  language: "markdown" | "json" | "text";
}

export interface DiffBlock {
  scope: string;
  left: string;
  right: string;
  leftLabel: string;
  rightLabel: string;
  language: "markdown" | "json" | "text";
  note: string | null;
  same: boolean;
}

export interface Delivery {
  scope: string;
  name: string;
  project: string | null;
  status: string | null;
  on: boolean;
  state: State;
  detail: string;
  differs: string;
  loaded: string | null;
  locked: string | null;
  driftId: string | null;
}

export interface Detail extends Unavailable {
  kind: string;
  id: string;
  name: string;
  label: string;
  description: string | null;
  state: State;
  managed: boolean;
  fields: { field: string; value: unknown; source: string }[];
  diff: DiffBlock | null;
  snippet: { label: string; text: string; language: "markdown" | "json" | "text" } | null;
  edit: EditBlock | null;
  editNote?: string;
  deliveries: Delivery[];
  files: { path: string; size: number | null; state: State; rel?: string }[];
  history: History;
  source: string | null;
  sourceRel: string | null;
  suggested?: Suggested;
  on?: Record<string, boolean>;
}

export interface AgentFile {
  id: string;
  name: string;
  scope: string;
  scopeName: string;
  project: string | null;
  projectName: string | null;
  readBy: string;
  size: number | null;
  lines: number | null;
  modified: string | null;
  state: State;
  detail: string;
  path: string;
  source: string | null;
  sourceRel: string | null;
  managed: boolean;
  suggested: Suggested;
}

export interface AgentFiles extends Unavailable {
  files: AgentFile[];
  counts: Record<string, number>;
  pending: number;
  sourceRoot: string;
}

export interface AgentFileDetail extends AgentFile, Unavailable {
  loadedText: string | null;
  loadedNote: string | null;
  sourceText: string | null;
  sourceNote: string | null;
  delta: string | null;
  edit: EditBlock;
  history: History;
  historyOf: "source" | "file";
}

export interface Summary extends Unavailable {
  sourceRoot: string;
  matrixFile: string;
  kinds: { kind: string; label: string; total: number; unmanaged: number; pending: number }[];
  pending: number;
  scopes: number;
  checkouts: number;
  branch: string | null;
  uncommitted: number;
  uncommittedFiles: { status: string; path: string }[];
  engineAvailable: boolean;
  engine: string | null;
  engineFix: string | null;
}

export interface SyncTarget {
  id: string;
  kind: "runtime" | "project" | "permissions";
  name: string;
  path: string;
  changes: number;
  verbs: Record<string, number>;
  summary: string;
  lines: string[];
  linesTruncated: boolean;
}

export interface SyncPreview extends Unavailable {
  targets: SyncTarget[];
  changes: number;
  notes: string[];
  collisions: number;
  collisionLines: string[];
  omittedActions: number;
  fingerprint: string;
  command: string;
  runCommand: string;
  cwd: string;
  seconds: number;
  /** Projects the engine would not compare because the source is locked for writing. */
  lockedProjects?: number;
  canRun: boolean;
  blockedReason: string | null;
  generatedAt: string;
}

export interface Resolution {
  how: "take-source" | "keep-local" | "adopt";
  label: string;
  destructive: boolean;
  explains: string;
}

export interface DriftItem {
  id: string;
  name: string;
  kind: string;
  kindLabel: string;
  scope: string;
  scopeName: string;
  project: string | null;
  projectName: string | null;
  state: State;
  tier: "warn" | "decide" | "block";
  since: string;
  ageDays: number;
  differs: string;
  detail: string;
  source: string | null;
  sourceRel: string | null;
  loaded: string | null;
  managed: boolean;
  suggested: Suggested;
  resolutions: Resolution[];
}

export interface DriftList extends Unavailable {
  generatedAt: string;
  tier: "ok" | "warn" | "decide" | "block";
  policy: { tier: string; minItems: number; minAgeDays: number }[];
  policySource: string;
  items: DriftItem[];
  counts: { total: number; drifted: number; missing: number; unmanaged: number };
  summary: { id: string; kind: string; kindLabel: string; state: State; count: number }[];
  byScope: { scope: string; scopeName: string; drifted: number; missing: number; unmanaged: number; total: number }[];
  engineAvailable: boolean;
}

export interface DriftDetail extends DriftItem, Unavailable {
  left: string | null;
  right: string | null;
  language: "markdown" | "json" | "text";
  note: string | null;
  files: { path: string; state: State; size: number | null }[];
  history: History;
  optionTo: string | null;
}
