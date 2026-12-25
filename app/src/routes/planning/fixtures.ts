/**
 * Sample answers shaped exactly like the Rust core's (crates/bolt-core/src/domains/planning), shared by the
 * screen tests and the dataset test. Nothing here is read from a real project.
 */
import { addDays, todayIso } from "./shared";
import type { CalendarItem, CalendarList, CalendarSource, PlanDetail, PlanItem, PlanList, Todo, TodoDetail, TodoList } from "./types";

// Shaped exactly like the Rust core's answers (crates/bolt-core/src/domains/planning).
export const PROJECT = "/Users/me/p/demo";

export const planItem = (over: Partial<PlanItem>): PlanItem => ({
  id: `${PROJECT}/PLAN.md:6:0a1b2c3d`,
  text: "Draw the table",
  done: false,
  status: "open",
  statusText: "",
  written: "checkbox",
  canTick: true,
  section: "Build",
  project: PROJECT,
  projectName: "demo",
  path: `${PROJECT}/PLAN.md`,
  file: "~/me/p/demo/PLAN.md",
  rel: "PLAN.md",
  line: 6,
  source: "PLAN.md:6",
  order: 2,
  label: null,
  owner: null,
  due: null,
  blockedBy: null,
  priority: null,
  note: null,
  modified: "2026-12-20T10:00:00Z",
  suggested: "markDone",
  ...over,
});

export const draw = planItem({});
export const parse = planItem({ id: `${PROJECT}/PLAN.md:5:11111111`, text: "Parse the files", done: true, status: "done", line: 5, source: "PLAN.md:5", order: 1, suggested: "openFile" });
export const rollout = planItem({
  id: `${PROJECT}/docs/plans/next.md:3:22222222`,
  text: "Roll it out",
  status: "blocked",
  statusText: "BLOCKED",
  written: "table row",
  canTick: false,
  section: "work-items",
  path: `${PROJECT}/docs/plans/next.md`,
  file: "~/me/p/demo/docs/plans/next.md",
  rel: "docs/plans/next.md",
  line: 3,
  source: "docs/plans/next.md:3",
  order: 1,
  label: "WI-3",
  blockedBy: "WI-1",
  suggested: "openFile",
});

export const planList: PlanList = {
  items: [rollout, draw, parse],
  files: [
    { path: `${PROJECT}/PLAN.md`, file: "~/me/p/demo/PLAN.md", rel: "PLAN.md", project: PROJECT, projectName: "demo", items: 2, open: 1, done: 1, blocked: 0, modified: "2026-12-20T10:00:00Z" },
    { path: `${PROJECT}/docs/plans/next.md`, file: "~/me/p/demo/docs/plans/next.md", rel: "docs/plans/next.md", project: PROJECT, projectName: "demo", items: 1, open: 1, done: 0, blocked: 1, modified: "2026-12-21T10:00:00Z" },
  ],
  projects: [{ project: PROJECT, projectName: "demo", open: 2, done: 1, blocked: 1, files: 2, skippedFiles: 0, modified: "2026-12-21T10:00:00Z" }],
  counts: { items: 3, open: 2, done: 1, blocked: 1, due: 0, overdue: 0, files: 2 },
  reads: "PLAN.md, ROADMAP.md, *-plan.md, plans/**/*.md, docs/plans/**/*.md",
  folderCap: 25,
  allFiles: false,
};

export const emptyPlan: PlanList = { ...planList, items: [], files: [], projects: [], counts: { items: 0, open: 0, done: 0, blocked: 0, due: 0, overdue: 0, files: 0 } };

export const planDetail: PlanDetail = {
  item: draw,
  siblings: [parse, draw],
  waitsOn: [],
  blocks: [],
  context: { text: "## Build\n\n- [x] Parse the files\n- [ ] Draw the table", startLine: 3, endLine: 6, truncated: false, totalLines: 6 },
  history: {
    tracked: true,
    commits: [{ hash: "abc1234", day: "2026-12-20", author: "Kevin", subject: "Plan: add the table step" }],
    days: [{ day: "2026-12-20", commits: 1 }],
    command: "git log --follow -- PLAN.md",
  },
  lineChange: { committed: true, author: "Kevin", when: "2026-12-20T10:00:00Z", hash: "abc12345", subject: "Plan: add the table step" },
  fileCounts: { items: 2, done: 1, open: 1 },
};

export const todo = (over: Partial<Todo>): Todo => ({
  id: `task:${PROJECT}/TODO.md:3:33333333`,
  text: "Renew the domain",
  kind: "task",
  done: false,
  status: "open",
  statusText: "",
  written: "checkbox",
  canTick: true,
  order: 1,
  label: null,
  note: null,
  project: PROJECT,
  projectName: "demo",
  path: `${PROJECT}/TODO.md`,
  file: "~/me/p/demo/TODO.md",
  rel: "TODO.md",
  line: 3,
  source: "TODO.md:3",
  section: "To-do",
  priority: "P1",
  due: null,
  owner: "robin",
  blockedBy: null,
  suggested: "complete",
  url: null,
  age: "2026-12-20T10:00:00Z",
  modified: "2026-12-20T10:00:00Z",
  ...over,
});

export const task = todo({});

/** A code comment row carries only the keys `todos.rs` `code_json` writes: none of the task-row fields, and no `modified`. */
export const codeRow = (over: Partial<Todo>): Todo => ({
  id: `code:${PROJECT}/src/a.ts:42:44444444`,
  text: "handle the empty case",
  kind: "code",
  marker: "TODO",
  done: false,
  status: "open",
  project: PROJECT,
  projectName: "demo",
  path: `${PROJECT}/src/a.ts`,
  file: "~/me/p/demo/src/a.ts",
  rel: "src/a.ts",
  line: 42,
  source: "src/a.ts:42",
  section: "TODO",
  priority: null,
  due: null,
  owner: null,
  blockedBy: null,
  suggested: "open",
  url: null,
  age: null,
  ...over,
});
export const comment = codeRow({});

/** An issue row carries the keys `issue_json` writes: no path or line, and `repo`, `number`, `comments` of its own. */
export const issueRow = (over: Partial<Todo>): Todo => ({
  id: "issue:owner/demo#7",
  text: "Index the components",
  kind: "issue",
  done: false,
  status: "open",
  project: PROJECT,
  projectName: "demo",
  repo: "owner/demo",
  number: 7,
  path: null,
  file: null,
  rel: null,
  line: null,
  source: "owner/demo#7",
  section: "bug",
  priority: null,
  due: null,
  owner: "owner",
  blockedBy: null,
  suggested: "open",
  url: "https://github.com/owner/demo/issues/7",
  age: "2026-12-20T10:00:00Z",
  modified: "2026-12-20T10:00:00Z",
  comments: 2,
  ...over,
});
export const issue = issueRow({});

export const todoList: TodoList = {
  items: [issue, task, comment],
  counts: { all: 3, task: 1, code: 1, issue: 1, due: 0, overdue: 0 },
  github: { available: true, fetchedAt: "2026-12-24T10:00:00Z", cached: false },
  notListed: [],
  codeCap: 40,
  allCode: false,
  projects: [{ project: PROJECT, projectName: "demo" }],
  reads: "TODO.md, TASKS.md, tasks/*.md; TODO, FIXME and HACK comments in tracked source; open GitHub issues assigned to you",
};

export const signedOut: TodoList = {
  ...todoList,
  items: [task],
  counts: { all: 1, task: 1, code: 0, issue: 0, due: 0, overdue: 0 },
  github: { available: false, reason: "gh is not signed in to GitHub", fix: "gh auth login" },
};

export const todoDetail: TodoDetail = {
  available: true,
  item: task,
  siblings: [task],
  comments: [],
  context: { text: "# To-do\n\n- [ ] P1 Renew the domain @robin", startLine: 1, endLine: 3, truncated: false, totalLines: 3 },
  history: { tracked: false, commits: [], days: [] },
  lineChange: null,
};

export const today = todayIso();
export const entry = (over: Partial<CalendarItem>): CalendarItem => ({
  id: `plan:${draw.id}`,
  date: addDays(today, 2),
  time: null,
  what: "Draw the table",
  project: PROJECT,
  projectName: "demo",
  kind: "plan",
  source: "PLAN.md:6",
  to: `/plan/${encodeURIComponent(draw.id)}`,
  open: null,
  state: "due",
  ...over,
});

export const calendar: CalendarList = {
  from: addDays(today, -7),
  to: addDays(today, 30),
  today,
  days: 30,
  items: [
    entry({ id: `release:${PROJECT}/CHANGELOG.md:3`, date: addDays(today, -2), what: "demo 1.1.0 was released", kind: "release", source: "CHANGELOG.md:3", to: `/projects/${encodeURIComponent(PROJECT)}`, open: "Open changelog", state: "released" }),
    entry({}),
    entry({ id: "job:dev.demo.report:x", date: addDays(today, 1), time: "06:00", what: "dev.demo.report runs", kind: "job", source: "~/Library/LaunchAgents/dev.demo.report.plist", to: "/jobs/user%3Adev.demo.report", open: "Open job file", state: "scheduled" }),
  ],
  sources: [
    { kind: "plan", label: "Plan due dates", available: true, count: 1, reads: "plan files", note: "Dates written as due in plan items" },
    { kind: "todo", label: "To-do due dates", available: true, count: 0, reads: "task files and assigned issues", note: "Dates written as due in to-dos" },
    { kind: "job", label: "Scheduled jobs", available: true, count: 1, reads: "~/Library/LaunchAgents", note: "1 of 1 job files have a calendar schedule" },
    { kind: "milestone", label: "GitHub milestones", available: true, count: 0, reads: "gh api graphql (open milestones of your repositories)", note: "Not read from GitHub yet", fix: null },
    { kind: "release", label: "Releases", available: true, count: 1, reads: "CHANGELOG.md headings with a date", note: "1 changelogs read" },
  ],
};

export const noGh: CalendarSource = { kind: "milestone", label: "GitHub milestones", available: false, count: 0, reads: "gh api graphql (open milestones of your repositories)", note: "GitHub's gh tool is not installed", fix: "brew install gh" };

