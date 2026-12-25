/** Shapes of the JSON the planning commands answer with (crates/bolt-core/src/domains/planning). */

export type PlanStatus = "open" | "in progress" | "blocked" | "done";

/** A plan item, or a to-do read from a task file. */
export interface PlanItem {
  id: string;
  text: string;
  done: boolean;
  status: PlanStatus;
  /** The status as written in the file. */
  statusText: string;
  /** "checkbox", "table row" or "numbered step". */
  written: string;
  canTick: boolean;
  section: string;
  project: string;
  projectName: string;
  path: string;
  file: string;
  rel: string;
  line: number;
  source: string;
  order: number;
  label: string | null;
  owner: string | null;
  due: string | null;
  blockedBy: string | null;
  priority: string | null;
  note: string | null;
  modified: string | null;
  suggested: "markDone" | "openFile";
}

export interface PlanFileRow {
  path: string;
  file: string;
  rel: string;
  project: string;
  projectName: string;
  items: number;
  open: number;
  done: number;
  blocked: number;
  modified: string | null;
}

export interface PlanProjectRow {
  project: string;
  projectName: string;
  open: number;
  done: number;
  blocked: number;
  files: number;
  skippedFiles: number;
  modified: string | null;
}

export interface PlanList {
  items: PlanItem[];
  files: PlanFileRow[];
  projects: PlanProjectRow[];
  counts: { items: number; open: number; done: number; blocked: number; due: number; overdue: number; files: number };
  reads: string;
  /** The newest files kept per project (all its plans folders together) in this read. */
  folderCap: number;
  /** True when the read was asked for every folder file (`{allFiles: true}`). */
  allFiles: boolean;
}

export interface Context {
  text: string;
  startLine: number;
  endLine: number;
  truncated: boolean;
  totalLines: number;
}

export interface Commit {
  hash: string;
  day: string;
  author: string;
  subject: string;
}

export interface History {
  tracked: boolean;
  commits: Commit[];
  days: { day: string; commits?: number; events?: number }[];
  command?: string;
}

export interface LineChange {
  committed: boolean;
  author: string;
  when: string | null;
  hash: string | null;
  subject: string;
}

export interface PlanDetail {
  item: PlanItem;
  siblings: PlanItem[];
  waitsOn: PlanItem[];
  blocks: PlanItem[];
  context: Context;
  history: History;
  lineChange: LineChange | null;
  fileCounts: { items: number; done: number; open: number };
}

export type TodoKind = "task" | "code" | "issue";

/** A to-do of any of the three kinds. Task rows carry everything a plan item does (they come from the same parser). */
export interface Todo {
  id: string;
  text: string;
  kind: TodoKind;
  done: boolean;
  status: string;
  /** Task rows only: the status as written, how the line is written, whether it is a box to tick, and its place in the section. */
  statusText?: string;
  written?: string;
  canTick?: boolean;
  order?: number;
  label?: string | null;
  note?: string | null;
  project: string | null;
  projectName: string;
  path: string | null;
  file: string | null;
  rel: string | null;
  line: number | null;
  source: string;
  section: string | null;
  priority: string | null;
  due: string | null;
  owner: string | null;
  blockedBy: string | null;
  suggested: "complete" | "open";
  /** Issues only. */
  url?: string | null;
  /** When it was written (issues: opened; files: the line's last commit). Left out for the other rows of a detail screen. */
  age?: string | null;
  modified?: string | null;
  marker?: string;
  repo?: string;
  number?: number;
  author?: string | null;
  milestone?: string | null;
  comments?: number;
}

/** A tool that is missing or signed out is a state, not an error. */
export interface Availability {
  available: boolean;
  reason?: string;
  fix?: string;
  fetchedAt?: string;
  cached?: boolean;
}

export interface TodoList {
  items: Todo[];
  counts: { all: number; task: number; code: number; issue: number; due: number; overdue: number };
  github: Availability;
  notListed: { project: string; projectName: string; codeComments: number }[];
  /** Code comments kept per project in this read. */
  codeCap: number;
  /** True when the read was asked for every code comment (`{allCode: true}`). */
  allCode: boolean;
  projects: { project: string; projectName: string }[];
  reads: string;
}

export interface TodoComment {
  author: string | null;
  when: string;
  text: string;
  url: string | null;
}

export interface TodoDetail {
  available: boolean;
  reason?: string;
  fix?: string;
  item: Todo;
  siblings: Todo[];
  comments: TodoComment[];
  context: Context;
  history: History;
  lineChange: LineChange | null;
}

export type CalendarKind = "plan" | "todo" | "job" | "milestone" | "release";

export interface CalendarItem {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, when it has a time. */
  time: string | null;
  what: string;
  project: string | null;
  projectName: string | null;
  kind: CalendarKind;
  source: string;
  /** The screen this entry opens. */
  to: string | null;
  /** The label of the "open at its source" action, when there is one (`calendar.open`). */
  open: string | null;
  state: "due" | "overdue" | "done" | "scheduled" | "planned" | "released";
}

export interface CalendarSource {
  kind: CalendarKind;
  label: string;
  available: boolean;
  count: number;
  reads: string;
  note: string;
  fix?: string | null;
}

export interface CalendarList {
  from: string;
  to: string;
  today: string;
  days: number;
  items: CalendarItem[];
  sources: CalendarSource[];
}

export interface CalendarMilestones {
  items: CalendarItem[];
  source: CalendarSource;
}
