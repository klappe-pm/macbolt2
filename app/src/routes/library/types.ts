/** Shapes of what the `commands.*` and `settings.*` core commands answer. */

export interface Command {
  id: string;
  title: string;
  category: string;
  categoryPath: string;
  command: string;
  danger: boolean;
  report: boolean;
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
  exists: boolean;
  projects: number;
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
  terminalApp: string;
  terminalInUse: string;
  editorApp: string;
  editorInUse: string | null;
  terminals: AppRow[];
  editors: AppRow[];
  other: { key: string; value: string }[];
  data: { dir: string; files: DataFile[]; cachePath: string; cacheBytes: number; cacheFiles: number };
  mac: { appVersion: string; coreVersion: string; macos: string | null; home: string; dataDir: string };
  tools: ToolRow[];
  docs: DocLink[];
}
