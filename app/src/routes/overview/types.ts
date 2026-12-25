import type { ActionDef, Tone } from "@/components/bolt";
import type { Notice } from "@/app/shell";

/** A source that was left out or is older than asked for. */
export interface SourceNote {
  source: string;
  /** The core command (or program) behind the source. */
  command: string;
  problem: string;
  stale: boolean;
  ageSeconds?: number;
  /** The command to type that mends it, when the source said so. */
  fix?: string;
  /** The one button that mends it, when MacBolt has a command for that. */
  action?: ActionDef;
}

/** A source that answered: the command behind it and how old its answer is. */
export interface SourceRead {
  source: string;
  command: string;
  ageSeconds: number;
}

/** What every overview answer carries besides its rows. */
export interface Answer {
  readAt: string;
  /** What the answer was read from, one row per core command. */
  reads?: SourceRead[];
  notes: SourceNote[];
}

/** A row that belongs to a project, perhaps through one of its worktrees. */
export interface InProject {
  project?: string | null;
  projectName?: string | null;
  /** The main checkout, when the project is a linked worktree. */
  worktreeOf?: string;
  /** False when the folder is not a project MacBolt lists, so it has no screen of its own. */
  known?: boolean;
}

export type Need = Notice &
  Pick<InProject, "worktreeOf" | "known"> & {
    /** On a put-aside notice: when it comes back (ISO 8601), or null when it was dismissed for good. */
    until?: string | null;
    dismissedAt?: string;
    /** The file and line a to-do or plan item was read from ("TODO.md:3"). */
    source?: string;
  };

export interface KindCount {
  kind: string;
  count: number;
}

/** Why no project can be listed, when the projects source said so. */
export interface ProjectsProblem {
  reason: string;
  fix: string;
}

export interface NotificationsAnswer extends Answer {
  /** What needs the operator: the bell counts these. */
  items: Need[];
  /** Worth knowing, not waiting on anyone: a repository behind its remote, a domain renewing by itself. */
  later?: Need[];
  /** Put aside, for good or until a time. */
  dismissed?: Need[];
  kinds: KindCount[];
  total: number;
}

/** One project (or one worktree of it) as it stands now. */
export interface PickupRow extends InProject {
  id: string;
  projectName: string;
  known: boolean;
  to: string;
  suggested: ActionDef;
  tone: Tone | null;
  branch: string | null;
  lastWorked: string | null;
  by: string | null;
  did: string | null;
  didTo: string;
  next: string | null;
  nextTo: string | null;
  nextKind: string | null;
  changed: number;
  unpushed: number;
  behind: number;
  repoTo: string | null;
  pr: string | null;
  prTitle: string | null;
  prTo: string | null;
  checks: string | null;
  checksText: string | null;
  running: number;
  servers: number;
  agents: number;
  space: string | null;
  spaceTo: string | null;
  spaceSaved: boolean;
  worktreeOfName?: string;
  worktrees?: number;
  worktreesOpen?: number;
  /** The newest session in it: its id, state and screen. */
  session: string | null;
  sessionStatus: "running" | "waiting" | "ended" | null;
  sessionTo: string | null;
}

export interface StartRow extends InProject {
  id: string;
  kind: "Space" | "Setup" | "Command";
  name: string;
  detail: string;
  to: string;
  last: string | null;
  used: number | null;
  action: ActionDef;
}

export interface RunningRow extends InProject {
  id: string;
  pid: number;
  kind: "Server" | "Agent";
  name: string;
  title: string | null;
  waiting: boolean;
  port: number | null;
  url: string | null;
  exposed: boolean;
  /** When it started (ISO 8601), when the process says. */
  started: string | null;
  upSeconds: number;
  to: string;
  open: ActionDef | null;
  stop: ActionDef;
}

export interface HourRow {
  [key: string]: string | number;
  hour: string;
  commits: number;
  sessions: number;
  prompts: number;
  pulls: number;
}

export interface Fact {
  field: string;
  value: string | number | null;
  format?: "count" | "money";
  /** The list behind the number. */
  to: string;
  /** The command the number was counted from. */
  source?: string;
}

export interface TodayAnswer extends Answer {
  day: string;
  weekday: string;
  needs: Need[];
  later?: Need[];
  pickup: PickupRow[];
  /** Set when no project folder could be read at all, so an empty list is not mistaken for "nothing was worked on". */
  projectsProblem?: ProjectsProblem | null;
  start: StartRow[];
  running: RunningRow[];
  byHour: HourRow[];
  facts: Fact[];
}

/** What was done in one project on one day, beside where it stands now. */
export interface DayProject extends InProject {
  id: string;
  projectName: string;
  to: string;
  suggested: ActionDef;
  tone?: Tone | null;
  commits: number;
  sessions: number;
  prompts: number;
  /** Null when GitHub did not answer. */
  opened: number | null;
  merged: number | null;
  filesChanged: number;
  additions: number;
  deletions: number;
  first: string | null;
  last: string | null;
  /** Everyone who worked in it that day: you, agents, other authors. */
  doneBy: string[];
  /** The first thing done that day, the record behind it, and what kind of record that is. */
  didThen: string | null;
  didThenTo: string | null;
  didThenKind: "Prompt" | "Commit" | "Session" | "Pull request" | null;
  /** The same, one fact each. */
  waiting?: boolean;
  conflicts?: number;
  changed?: number;
  unpushed?: number;
  pr?: string | null;
  prTo?: string | null;
  checks?: string | null;
  checksText?: string | null;
}

export interface DaySession extends InProject {
  id: string;
  title: string;
  runtime: string;
  status: "running" | "waiting" | "ended";
  canResume: boolean;
  started: string | null;
  lastActive: string | null;
  prompts: number;
  firstPrompt: string | null;
  turns: number;
  to: string;
}

export interface DayCommit extends InProject {
  id: string;
  short: string;
  at: string;
  subject: string;
  by: string;
  merge: boolean;
  files: number;
  additions: number;
  deletions: number;
  to: string;
}

export interface DayPull extends InProject {
  id: string;
  event: "Opened" | "Merged" | "Closed";
  at: string;
  name: string;
  title: string;
  branch: string | null;
  to: string;
}

export interface DayAnswer extends Answer {
  day: string;
  weekday: string;
  isToday: boolean;
  previous: string | null;
  next: string | null;
  projects: DayProject[];
  sessions: DaySession[];
  commits: DayCommit[];
  pulls: DayPull[];
  byHour: HourRow[];
  facts: Fact[];
}

export interface ActivityEvent extends InProject {
  id: string;
  at: string;
  kind: string;
  what: string;
  by: string | null;
  to: string;
  day: string;
  /** False when only the day is known. */
  timed: boolean;
  /** A commit. */
  short?: string;
  merge?: boolean;
  files?: number;
  additions?: number;
  deletions?: number;
  /** A session. */
  turns?: number;
  model?: string | null;
  /** A pull request. */
  branch?: string | null;
  base?: string | null;
  /** A space opened. */
  steps?: number;
  failed?: number;
  /** A command run. */
  command?: string;
  /** A job that ran, or failed. */
  lines?: number;
  exit?: string | null;
}

export interface ActivityDay {
  [key: string]: string | number;
  day: string;
  total: number;
}

export interface ActivityAnswer extends Answer {
  days: number;
  maxDays: number;
  from: string;
  to: string;
  /** The filters the rows were narrowed by; the chart never is. */
  day: string | null;
  hour: number | null;
  kind: string | null;
  events: ActivityEvent[];
  total: number;
  truncated: boolean;
  byDay: ActivityDay[];
  kinds: { kind: string; key: string; count: number }[];
}

/** Every commit of the last days, for panels (`overview.commits`). */
export interface CommitsAnswer extends Answer {
  days: number;
  total: number;
  commits: DayCommit[];
  command: string;
}
