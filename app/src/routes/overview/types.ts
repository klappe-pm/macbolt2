import type { ActionDef, Tone } from "@/components/bolt";
import type { Notice } from "@/app/shell";

/** A source that was left out or is older than asked for. */
export interface SourceNote {
  source: string;
  command: string;
  problem: string;
  stale: boolean;
  ageSeconds?: number;
}

/** What every overview answer carries besides its rows. */
export interface Answer {
  readAt: string;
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

export type Need = Notice & Pick<InProject, "worktreeOf" | "known">;

export interface KindCount {
  kind: string;
  count: number;
}

export interface NotificationsAnswer extends Answer {
  items: Need[];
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
  space: string | null;
  spaceTo: string | null;
  spaceSaved: boolean;
  worktreeOfName?: string;
  worktrees?: number;
  worktreesOpen?: number;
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
  exposed: boolean;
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
  to: string;
}

export interface TodayAnswer extends Answer {
  day: string;
  weekday: string;
  needs: Need[];
  pickup: PickupRow[];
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
  doneBy: string | null;
  didThen: string | null;
  leftOpen: string | null;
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
  detail: string | null;
  to: string;
  day: string;
  /** False when only the day is known. */
  timed: boolean;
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
  events: ActivityEvent[];
  total: number;
  truncated: boolean;
  byDay: ActivityDay[];
  kinds: { kind: string; key: string; count: number }[];
}
