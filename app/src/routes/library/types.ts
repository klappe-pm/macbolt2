/** Shapes of what the `commands.*` and `settings.*` core commands answer. */

export interface Command {
  id: string;
  title: string;
  category: string;
  categoryPath: string;
  command: string;
  danger: boolean;
  report: boolean;
  /** Where `report` came from: a `report` key on the node, or decided from the command text. */
  reportFrom: "file" | "text";
  asksFor: string[];
  blankProblem: string | null;
  runsIn: "context" | "home" | "project";
  project: string | null;
  projectName: string | null;
  lastUsed: string | null;
  timesUsed: number;
  lastProject: string | null;
}

export interface CommandList {
  available: boolean;
  reason?: string;
  fix?: string;
  canImport?: boolean;
  file: string;
  usageFile: string;
  commands: Command[];
  categories: { name: string; count: number }[];
  defaultsMissing: number;
  counts: { all: number; danger: number; used: number; blanks: number };
}

export interface CommandRun {
  at: string;
  project: string | null;
  projectName: string | null;
  text: string;
  /** The Markdown file a report command's output was saved to: named only once the file is there. */
  report: string | null;
}

/** One row of `commands.runs`: a run of any command, joined to its command by text. */
export interface AnyRun extends CommandRun {
  /** Null when the command is no longer in the library. */
  id: string | null;
  title: string | null;
  category: string | null;
  command: string;
  danger: boolean;
}

export interface RunList {
  available: boolean;
  usageFile: string;
  runs: AnyRun[];
}

export interface CommandDetail extends Command {
  file: string;
  usageFile: string;
  history: CommandRun[];
  byDay: { day: string; runs: number }[];
  firstUsed: string | null;
  inDefaults: boolean;
  defaultCommand: string | null;
  categories: string[];
  siblings: Command[];
}

/** What the page sends to `commands.save`. */
export interface CommandDraft {
  id?: string;
  title: string;
  category: string;
  command: string;
  danger: boolean;
  /** "context", "home" or a project folder. */
  runsIn: string;
}

export interface RootRow {
  root: string;
  path: string;
  /** The `~` form of the folder, as the projects list writes its paths: what `/projects?root=` is matched against. */
  short: string;
  exists: boolean;
  projects: number;
  /** The folder searched because none of the listed ones exists. It is not in the file, so it cannot be removed. */
  fallback: boolean;
}

export interface AppRow {
  name: string;
  path: string;
}

export interface ToolRow {
  tool: string;
  found: boolean;
  version: string | null;
  path: string | null;
  usedFor: string;
  install: string;
}

export interface DataFile {
  name: string;
  path: string;
  kind: "file" | "folder";
  holds: string;
  bytes: number;
  files: number;
  modified: string | null;
}

export interface DocLink {
  which: string;
  label: string;
  target: string;
}

export interface SourceRow {
  key: string;
  what: string;
  /** What settings.json sets; "" for automatic. */
  value: string;
  /** The folder used now, or null when nothing was found. */
  inUse: string | null;
  exists: boolean;
  /** Whether the screens read this setting yet. False means `inUse` is the setting or its default, not what is used. */
  inEffect: boolean;
}

export interface SettingsData {
  file: string;
  fileExists: boolean;
  problem: string | null;
  roots: RootRow[];
  usingDefaultRoots: boolean;
  projectsFound: number;
  suggestedRoots: string[];
  scanDepth: number;
  shortcut: string;
  sound: boolean;
  alphabetize: boolean;
  reportsFolder: string;
  /** Dollars a month before Needs you says to look at spend; null when none is set. */
  monthlyBudgetUsd: number | null;
  terminalApp: string;
  terminalInUse: string;
  editorApp: string;
  editorInUse: string | null;
  terminals: AppRow[];
  editors: AppRow[];
  other: { key: string; value: string }[];
  /** Folders MacBolt reads from: what is set, and what is used now. */
  sources: SourceRow[];
  data: { dir: string; files: DataFile[]; cachePath: string; cacheBytes: number; cacheFiles: number; cached: DataFile[] };
  mac: { appVersion: string; coreVersion: string; macos: string | null; home: string; dataDir: string };
  docs: DocLink[];
}

/** `settings.tools`: the command-line tools MacBolt uses, read apart from the rest because each is asked its version. */
export interface ToolList {
  tools: ToolRow[];
}

/** `settings.update`: whether newer code exists where the app was built from. */
export interface UpdateInfo {
  known: boolean;
  reason?: string;
  fix?: string;
  source?: string;
  installedCommit?: string;
  installedBranch?: string;
  installedAt?: string;
  head?: string;
  branch?: string;
  upstream?: string;
  fetched?: boolean;
  ahead?: number;
  behind?: number;
  localNewer?: number;
  newest?: { hash: string; at: string; subject: string }[];
  dirty?: boolean;
  state?: "behind" | "built-from-older" | "current";
  checkedAt?: string;
  /** The copy the last install replaced, kept for a rollback. */
  previous?: { version: string | null; keptAt: string | null; path: string } | null;
  /** Set when the answer was kept from an earlier check, with when it was read. */
  cachedAt?: string;
}
