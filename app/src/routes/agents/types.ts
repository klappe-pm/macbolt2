import type { ActionDef, FlowEdge, FlowNode, Tone } from "@/components/bolt";

/**
 * The JSON the core sends for `agents.*` and `hooks.*`, as documented in the header of
 * `crates/bolt-core/src/domains/agents.rs`. Field names are the core's.
 */

export type AgentState = "running" | "waiting" | "idle" | "finished";

/** `hooks.status {}`. */
export interface HooksStatus {
  available: boolean;
  scriptInstalled: boolean;
  scriptCurrent: boolean;
  scriptPath: string;
  settingsPath: string;
  settingsExists: boolean;
  settingsProblem: string | null;
  registeredEvents: string[];
  missingEvents: string[];
  otherForwarders: string[];
  eventsDir: string;
  lastEventAt: string | null;
  eventsToday: number;
  unreadableLinesToday: number;
  codex: { path: string; exists: boolean; registered: boolean; note: string };
  note: string;
}

/** One row of `agents.list`: a session or a subagent that is still running. */
export interface AgentRow {
  id: string;
  kind: "session" | "subagent";
  runtime: string;
  /** The session id a subagent belongs to. */
  parent: string | null;
  agentType: string | null;
  project: string | null;
  projectName: string | null;
  projectKnown: boolean;
  cwd: string;
  title: string;
  model: string | null;
  permissionMode: string | null;
  state: AgentState;
  since: string | null;
  lastEventAt: string | null;
  lastEvent: string | null;
  lastTool: string | null;
  toolCalls: number;
  failures: number;
  subagents: number;
  costToday: number | null;
  /** The setup id it was started from, when MacBolt recorded the launch. */
  setup: string | null;
  pid: number | null;
  entrypoint: string | null;
  /** True when MacBolt's hook has heard from this session. */
  hooked: boolean;
  transcript: string | null;
  /**
   * Where each value was read, or null: "hook event <day>:<line>", "process <pid>", the transcript file, or
   * "running.list". Older answers leave it out.
   */
  sources?: Partial<Record<"project" | "cwd" | "model" | "permissionMode" | "since" | "agentType", string | null>>;
  tone: Tone;
  to: string;
  needsAnswer: boolean;
  suggested: ActionDef;
  stop: ActionDef | null;
}

export interface AgentsList {
  available: boolean;
  rows: AgentRow[];
  counts: { running: number; waiting: number; idle: number; finished: number; subagents: number };
  hooks: HooksStatus;
  notes: string[];
  readAt: string;
}

/** One hook event, as `agents.events`, `agents.timeline` and `agents.get` send it. */
export interface EventRow {
  /** `<day>:<line>`. */
  id: string;
  receivedAt: string;
  /** The Mac's local day of the file it came from. */
  day: string;
  event: string;
  sessionId: string;
  /** The agent row it belongs to: the session id, or `<session>/<agentId>`. */
  agent: string;
  cwd: string;
  project: string | null;
  projectName: string | null;
  projectKnown: boolean;
  tool: string | null;
  /** One redacted line. Text only: never rendered as HTML. */
  detail: string;
  agentId: string | null;
  agentType: string | null;
  notificationType: string | null;
  ok: boolean;
  durationMs: number | null;
}

/** `agents.events {session?, day?}`. */
export interface EventsAnswer {
  available: boolean;
  day: string;
  file: string;
  fileExists: boolean;
  session: string | null;
  rows: EventRow[];
  total: number;
  truncated: boolean;
  unreadableLines: number;
  bytes: number;
  partial: boolean;
  note: string;
}

/** `agents.timeline {day?, session?}`. */
export interface Timeline extends EventsAnswer {
  byDay: { day: string; count: number }[];
  byEvent: { event: string; count: number }[];
  days: string[];
}

/** What `config.summary` answers: the whole runtime configuration, not one project's. */
export interface ConfigSummary {
  available?: boolean;
  sourceRoot?: string;
  matrixFile?: string;
  kinds?: { kind: string; label: string; total: number; unmanaged: number; pending: number }[];
  pending?: number;
  scopes?: number;
  checkouts?: number;
  branch?: string;
  engine?: string;
  engineAvailable?: boolean;
  engineFix?: string | null;
  reason?: string;
  fix?: string;
}

/** `agents.get {id}`. */
/** `agents.get` for an id that is neither live nor heard from today: a session that ended, or a stale link. */
export interface AgentGone {
  available: false;
  id: string;
  reason: string;
  /** `/sessions/<id>` when the sessions index still has the session, else null. */
  sessionTo: string | null;
}

export interface AgentDetail {
  available?: true;
  row: AgentRow;
  events: EventRow[];
  eventsTruncated: boolean;
  eventsTotal: number;
  tree: { nodes: FlowNode[]; edges: FlowEdge[] };
  transcript: string | null;
  session: Record<string, unknown> | null;
  configuration: ConfigSummary | null;
  /** The configuration files the runtime reads at start for the session's folder; null without a folder. */
  files?: LoadedFiles | null;
  notes: string[];
}

/** One file a runtime reads at start, and whether it is there now. Never its contents. */
export interface LoadedFile {
  scope: "folder" | "repository" | "user" | "managed";
  file: string;
  /** `~/…` or a full path. */
  path: string;
  exists: boolean;
  /** True when it exists and `inspect.open` opens files there. */
  opens: boolean;
  about: string;
}

/** `files` in `agents.get`: what the runtime would read for the session's folder, not what it did load. */
export interface LoadedFiles {
  available: boolean;
  runtime: string;
  folder: string;
  root: string | null;
  files: LoadedFile[];
  note: string;
}

/** `agents.event {id, agent?}`: one event of the trail, and the line the hook wrote with what is never shown taken out. */
export interface EventAnswer {
  available: true;
  id: string;
  row: EventRow;
  /** Pretty JSON, scrubbed by the core. Text only. */
  raw: string;
  /** Fields replaced by a size marker: a tool's response, the agent's reply, attachments. */
  leftOut: string[];
  /** Fields cut to one line, as the trail shows them. */
  cut: string[];
  file: string;
  /** 1-based; null when only the tail of a very large file was read. */
  line: number | null;
  partial: boolean;
}

/** `agents.event` for a line that is gone, is not an event, or belongs to another session. */
export interface EventGone {
  available: false;
  id: string;
  reason: string;
}
