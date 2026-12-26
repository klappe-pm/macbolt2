/** Shapes of the JSON the config and drift commands answer with. */

/** `finding` is something only `stratarc drift` found: a dead link, a stale plan. */
export type State = "in sync" | "drifted" | "missing" | "unmanaged" | "off" | "not checked" | "finding";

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

/** Where a hook stands between the source and this Mac. */
export type HookDeployment = "declared-deployed" | "declared-not-deployed" | "deployed-not-declared" | "declared-foreign" | "not-registered";

/** A documented path a hook writes, and the page or script that says so. */
export interface HookWrite {
  path: string;
  from: string | null;
}

/** A hook row: an option with what hooks.json, this Mac and the current project say about it. */
export interface Hook extends Option {
  /** The event in words: "Pre tool use". */
  event: string;
  /** The event as the runtime names it: PreToolUse. Null when hooks.json does not register it. */
  eventName: string | null;
  /** Every event a foreign hook is registered for. */
  events?: string[];
  matcher: string;
  timeoutSeconds: number | null;
  registeredInSource: boolean;
  registeredHere: boolean;
  /** Scope ids of control-plane projects whose own settings register it. */
  registeredInProjects: string[];
  /** Set when the table was read with a current project. */
  registeredInProject?: boolean;
  /** Null for a command outside the source, whose program is not looked for. */
  scriptDeployed: boolean | null;
  inMatrix: boolean;
  deployment: HookDeployment;
  deploymentLabel: string;
  /** From the Blocks column of docs/hooks/README.md; null when the hook is not in that table. */
  blocks: boolean | null;
  blocksNote: string;
  /** Its page under docs/hooks, relative to the source root. */
  doc: string | null;
  writes: HookWrite[];
  writesCount: number;
  /** False when neither a page nor a readable script could say what it writes. */
  writesKnown: boolean;
  /**
   * The beads worker profile (decision record 048): true when the script steps aside in a session with
   * BEADS_WORKER set in a linked worktree, false when it runs in every session, null when no script was read.
   */
  workerSkip?: boolean | null;
  /** The script and line of that check: "hooks/daily-drift-session-end.sh:15". */
  workerSkipAt?: string | null;
  /** For a hook only a project registers: the project and where to go. */
  project?: string;
  projectName?: string;
  settingsFile?: string;
  to?: string;
  foreignName?: string;
  wanted?: boolean;
}

export interface HooksInventory extends Inventory {
  options: Hook[];
  /** The current project's own settings files, when the table was read with one. */
  project: {
    project: string;
    projectName: string | null;
    files: { file: string; path: string; found: boolean; hooks: number }[];
    hooks: number;
    /** The folder is not a project MacBolt knows, so its files were not read. */
    unknown?: boolean;
  } | null;
  deployment: Partial<Record<HookDeployment, number>> | null;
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
  usedByAgents: string[];
  /** Names in models/index.json that point at this model. */
  aliases: string[];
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
  aliasList: { alias: string; models: string[] }[];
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
  /** SHA-256 of the file as it was read. A save sends it back; the core refuses when the file changed since. */
  etag?: string | null;
  lines?: number | null;
  modified?: string | null;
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
  /** On a hook's record: where it stands between the source and this Mac. */
  deployment?: HookDeployment;
  deploymentLabel?: string;
  /** On a model's record: each agent definition whose frontmatter names it, with its file in the source. */
  usedByAgents?: { name: string; rel: string }[];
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
  /** True when `collisionLines` is not every collision: capped, or some lines could not be shown. */
  collisionLinesTruncated?: boolean;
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
  /** Why the full sync this step runs is refused now (a held lock, or the last preview refused it). */
  refused?: string | null;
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
  /** The Stratarc rules that found it, when Stratarc did. */
  rules?: string[];
  severity?: "error" | "warn" | "info";
  /** What Stratarc says to do about it. */
  hint?: string;
  /** For a finding: the file it is about, in the project or the source, and what its rule means. */
  path?: string;
  meaning?: string | null;
}

/** What `stratarc drift` answered. Every state but `ok` means its findings are not in the list. */
export interface StratarcReport {
  state: "ok" | "checking" | "missing" | "old" | "failed";
  reason: string;
  fix: string;
  version: string;
  checkedAt: string;
  /** A newer check is running. */
  refreshing: boolean;
  found: number;
  waived: { id: string; rule: string; project: string; path: string; message: string; reason: string; expires: string }[];
}

export interface DriftList extends Unavailable {
  generatedAt: string;
  tier: "ok" | "warn" | "decide" | "block";
  policy: { tier: string; minItems: number; minAgeDays: number }[];
  policySource: string;
  /** The same file, from the source root. */
  policyRel?: string;
  items: DriftItem[];
  counts: { total: number; drifted: number; missing: number; unmanaged: number; findings?: number };
  stratarc?: StratarcReport;
  summary: { id: string; kind: string; kindLabel: string; state: State; count: number }[];
  byScope: { scope: string; scopeName: string; project?: string | null; drifted: number; missing: number; unmanaged: number; findings?: number; total: number }[];
  engineAvailable: boolean;
  /** Where MacBolt remembers when it first saw each item. */
  firstSeenFile?: string;
}

export interface DriftDetail extends DriftItem, Unavailable {
  left: string | null;
  right: string | null;
  language: "markdown" | "json" | "text";
  note: string | null;
  /** `rel` is the file's path in the source; `loaded` the copy on this Mac for a file the source does not have. */
  files: { path: string; state: State; size: number | null; rel?: string | null; loaded?: string | null }[];
  history: History;
  optionTo: string | null;
  firstSeenFile?: string;
  /** Whether the sync engine is on this Mac, so taking the source can be offered. */
  engineAvailable?: boolean;
  /** Set (with `available: false`) when the item is no longer drifting: settled here or elsewhere. */
  settled?: boolean;
}

/** What `config.syncRun` says after it ran. */
export interface SyncRun {
  done?: boolean;
  ok?: boolean;
  message?: string;
  dryRun?: boolean;
  verification?: { state: string; reason: string; verified: number | null; drift: number | null; skipped: number | null };
}
