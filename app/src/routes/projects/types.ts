/** The JSON the `projects.*` commands answer with. Field names match the Rust core exactly. */

export interface Listener {
  pid: number;
  command: string;
  port: number;
  addresses: string[];
  directory: string | null;
  /** True when other machines on the network can reach it. */
  exposed: boolean;
  url: string;
}

export interface Commit {
  sha: string;
  at: string;
  subject: string;
  author: string;
}

export interface Project {
  /** Full folder path. */
  id: string;
  project: string;
  /** Folder name. */
  name: string;
  /** The Workbench's name for it, else the folder name. */
  projectName: string;
  /** `~/…` form. */
  path: string;
  worktree: boolean;
  /** For a linked worktree: the full path of its main checkout. */
  worktreeOf?: string | null;
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  dirty: number | null;
  conflicts: number;
  unpushed: number | null;
  behind: number | null;
  lastCommit: Commit | null;
  lastCommitAt: string | null;
  remoteUrl: string | null;
  remoteWeb: string | null;
  github: string | null;
  packageManager: string | null;
  canRun: number;
  devScript: { id: string; name: string; command: string } | null;
  running: Listener[];
  isRunning: boolean;
  inRegistry: boolean;
  registryId: string | null;
  state: "active" | "inactive" | "archived" | null;
  recordStatus: string | null;
  tier: string | null;
  sandbox: "inherit" | "on" | "off" | null;
  sandboxEffective: "on" | "off" | null;
  sandboxSource: string | null;
  /** The setting every project inherits, from permissions.json. */
  sandboxGlobal: "on" | "off" | null;
  runtimes: string[] | null;
  priority: string | null;
  priorityExplicit: boolean | null;
  prioritySource: string | null;
  fixedPort: number | null;
  url: string | null;
  repository: string | null;
}

export interface RegistryState {
  available: boolean;
  root?: string;
  revision?: number | null;
  problems?: string[];
  reason?: string;
  fix?: string;
}

export interface NotHere {
  registryId: string;
  name: string;
  state: string | null;
  repository: string | null;
  path: string | null;
  tier: string | null;
  source: string | null;
}

export interface ProjectList {
  /** False when no code folder is set, with `reason` and `fix`; the lists are then empty. */
  available?: boolean;
  reason?: string;
  fix?: string;
  projects: Project[];
  counts: { all: number; active: number; inactive: number; archived: number; unregistered: number };
  notOnThisMac: NotHere[];
  registry: RegistryState;
}

export interface FieldEdit {
  field: string;
  value: string | null;
  options: { value: string; label: string }[];
}

export interface Field {
  field: string;
  value: string | number | null;
  source: string | null;
  /** For a commit: when it was made. */
  at?: string;
  /** For a commit: its id and who made it, each its own value. */
  sha?: string;
  author?: string;
  /** For a commit: "sha · author", kept for older pages. */
  detail?: string;
  edit?: FieldEdit;
}

export interface Script {
  id: string;
  name: string;
  command: string;
  source: string;
  file: string;
  runs: string | null;
  dev: boolean;
  /** Likely deletes, resets or publishes something: the core asks before it runs. */
  risky?: boolean;
}

export interface AgentFile {
  id: string;
  kind: string;
  name: string;
  path: string;
  source: string;
  changed: string | null;
  scope: string;
}

export interface Connection {
  service: string;
  value: string;
  detail: string | null;
  source: string;
  to: string | null;
}

export interface DayCount {
  day: string;
  commits: number;
  merges: number;
}

export interface Contributor {
  name: string;
  commits: number;
  last: string;
}

export interface ProjectDetail {
  project: Project;
  details: Field[];
  git: Field[];
  /** Set when `git status` failed or ran out of time: the branch, changes and upstream rows are then blank. */
  gitProblem?: string | null;
  scripts: Script[];
  running: Listener[];
  launch: Field[];
  agentFiles: AgentFile[];
  connected: Connection[];
  commitsByDay: DayCount[];
  commitsInWindow: number;
  activityDays: number;
  recentCommits: Commit[];
  contributors: Contributor[];
  editors: string[];
  terminal: string;
  registry: RegistryState;
}

/** `projects.commits {id, day?, author?}`: the rows behind one bar of the chart or one contributor. */
export interface CommitsAnswer {
  project: string;
  day: string | null;
  author: string | null;
  /** The most rows the core returns. */
  cap: number;
  /** True when there were more than `cap`: the newest are listed. */
  truncated: boolean;
  commits: Commit[];
}
