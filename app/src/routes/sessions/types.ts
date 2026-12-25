/** The JSON the sessions, prompts and setups commands answer with. Mirrors `crates/bolt-core/src/domains/sessions.rs`. */

export type SessionStatus = "running" | "waiting" | "ended";

export interface SessionRow {
  id: string;
  runtime: string;
  project: string | null;
  projectName: string;
  projectKnown: boolean;
  cwd: string;
  title: string;
  started: string | null;
  lastActive: string | null;
  durationSecs: number;
  activeSecs: number;
  turns: number;
  replies: number;
  models: string[];
  model: string;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  branch: string;
  toolCalls: number;
  filesTouched: number;
  subagents: number;
  pullRequests: number;
  permissionMode: string;
  status: SessionStatus;
  liveState: string | null;
  pid: number | null;
  openedIn: string | null;
  suggested: "Resume" | "Show" | "Answer";
  canResume: boolean;
  resumeNote: string;
  file: string;
}

export interface Unavailable {
  available?: boolean;
  reason?: string;
  fix?: string;
}

export interface SessionList extends Unavailable {
  sessions: SessionRow[];
  days?: number;
  counts?: { running: number; waiting: number; older: number; helperThreads: number; imported?: number; all: number };
  byDay: { day: string; claude: number; codex: number }[];
  sources?: { runtime: string; folder: string; transcripts: number; installed: boolean }[];
  index?: { file: string; readNow: number; tooLarge: number };
}

export interface SessionDetailRow extends SessionRow {
  bytes: number;
  firstPrompt: string;
  lastReply: string;
  lastReplyTime: string;
  version: string;
  endedTurn: boolean;
  resumeCommand: string;
  like: { project: string; runtime: string; model: string; permissionMode: string };
}

export interface SessionPrompt {
  n: number;
  time: string;
  text: string;
  full: string;
  words: number;
  historyId: string | null;
}

export interface ToolCount {
  name: string;
  count: number;
  last: string;
}

export interface FileTouched {
  path: string;
  full: string;
  inProject: boolean;
  exists: boolean;
  edits: number;
  writes: number;
  first: string;
  last: string;
}

export interface Subagent {
  id: string;
  type: string;
  description: string;
  model: string;
  finished: boolean | null;
  started: string | null;
  lastActive: string | null;
  bytes: number | null;
  file: string | null;
  startedBy: string;
}

export interface FlowData {
  nodes: { id: string; label: string; detail?: string; tone?: "act" | "go" | "warn" | "stop" | "none"; col?: number; row?: number }[];
  edges: { from: string; to: string; label?: string }[];
}

export interface ActivityRow {
  [key: string]: string | number | undefined;
  hour?: string;
  day?: string;
  prompts: number;
  tools: number;
  tokensIn: number;
  tokensOut: number;
}

export interface TimelineEntry {
  n: number;
  role: "You" | "Agent" | "Tool";
  time: string;
  text: string;
}

export interface SessionDetail {
  found: boolean;
  reason?: string;
  session: SessionDetailRow;
  prompts: SessionPrompt[];
  tools: ToolCount[];
  files: FileTouched[];
  subagents: Subagent[];
  flow: FlowData;
  activity: { unit: "hour" | "day"; rows: ActivityRow[] };
  pullRequests: { url: string; number: number; repository: string; time: string }[];
  timeline: { offset: number; limit: number; total: number; all: number; entries: TimelineEntry[] };
}

export interface PromptRow {
  id: string;
  time: string | null;
  text: string;
  full: string;
  words: number;
  pastes: number;
  runtime: string;
  sessionId: string | null;
  project: string | null;
  projectName: string;
  projectKnown: boolean;
  folder: string;
  folderExists: boolean;
  sessionTitle: string | null;
  sessionKnown: boolean;
}

export interface PromptList extends Unavailable {
  prompts: PromptRow[];
  total?: number;
  byDay: { day: string; prompts: number }[];
  sources?: { runtime: string; file: string; exists: boolean; prompts: number }[];
}

export interface PromptDetail {
  found: boolean;
  reason?: string;
  prompt: PromptRow & { fullText: string; source: string };
  session: SessionRow | null;
  sameSession: PromptRow[];
}

/** What is stored for a setup. Only these keys are sent back when saving. */
export interface SetupFields {
  id: string;
  name: string;
  runtime: string;
  model: string;
  effort: string;
  permissionMode: string;
  project: string;
  addDirs: string[];
  prompt: string;
  notes: string;
}

export interface SetupRow extends SetupFields {
  created: string;
  updated: string;
  used: number;
  lastUsed: string | null;
  runtimeLabel: string;
  command: string;
  problems: string[];
  projectPath: string | null;
  projectName: string;
  projectKnown: boolean;
}

export interface SetupOptions {
  runtimes: { id: string; label: string; installed: boolean }[];
  models: Record<string, string[]>;
  efforts: string[];
  permissionModes: Record<string, string[]>;
}

export interface SetupList {
  setups: SetupRow[];
  file: string;
  options: SetupOptions;
}

export interface SetupPreview {
  valid: boolean;
  runtime?: string;
  command: string;
  run: string;
  cwd?: string | null;
  terminal?: string;
  flags: { flag: string; value: string; meaning: string; set: boolean }[];
  loads: { what: string; path: string; scope: string; exists: boolean; bytes: number | null; changed: string | null }[];
  problems: string[];
  /** Things worth knowing that do not stop it from starting. */
  notes: string[];
}

export interface SetupGet {
  found: boolean;
  reason?: string;
  setup?: SetupRow;
  preview?: SetupPreview;
  file: string;
  options: SetupOptions;
}
