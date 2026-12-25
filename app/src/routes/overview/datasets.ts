import type { Dataset } from "@/lib/datasets";
import { rowsAt } from "@/lib/datasets";
import { fmt } from "@/components/bolt";
import type { Tone } from "@/components/bolt";
import type { ActivityDay, ActivityEvent, DayCommit, DayProject, DayPull, DaySession, Fact, HourRow, KindCount, Need, PickupRow, RunningRow, SourceNote, StartRow } from "./types";

/**
 * What the overview collects, described for panels and views. Every id is "overview.<name>". The field
 * keys are the JSON names the core sends; the detail route is the row's own `to`, which the core already
 * encodes the way `fmt.enc` does.
 */

const DOMAIN = "overview";
const rowTo = (row: { to?: string | null }) => row.to || undefined;
/** "2026-03-10": the day as this Mac counts it, the way the core writes `day`. */
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const toneOf = (row: { tone?: Tone | null }) => row.tone ?? undefined;

export const needs: Dataset<Need> = {
  id: "overview.needs",
  domain: DOMAIN,
  title: "Needs you",
  about: "One thing that waits on you: a session, a pull request, a repository, drift, a job, a due date, a domain or an account.",
  cmd: "overview.notifications",
  rows: rowsAt("items"),
  rowKey: (n) => n.id,
  fields: [
    { key: "title", label: "What", kind: "text" },
    { key: "kind", label: "Kind", kind: "enum", groupable: true },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "detail", label: "Detail", kind: "text" },
    { key: "source", label: "Source", kind: "text", mono: true, secondary: true },
    { key: "when", label: "Since", kind: "date" },
    { key: "tone", label: "Tone", kind: "tone", groupable: true, secondary: true },
    { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "title",
  projectField: "project",
  dateField: "when",
  tone: toneOf,
  detailTo: rowTo,
  listTo: "/inbox",
  refreshMs: 60_000,
};

export const needsByKind: Dataset<KindCount> = {
  id: "overview.needsByKind",
  domain: DOMAIN,
  title: "Needs you, by kind",
  about: "How many things of one kind wait on you, the most pressing kind first.",
  cmd: "overview.notifications",
  rows: rowsAt("kinds"),
  rowKey: (k) => k.kind,
  fields: [
    { key: "kind", label: "Kind", kind: "enum", groupable: true },
    { key: "count", label: "Count", kind: "number", numeric: true },
  ],
  nameField: "kind",
  detailTo: (k) => `/inbox?kind=${fmt.enc(k.kind)}`,
  listTo: "/inbox",
};

/**
 * The screen that shows each overview source's own list, keyed as the core names the source
 * (`crates/bolt-core/src/domains/overview/sources.rs`, `spec`). A note about a source has no record of its
 * own; this is the nearest screen, where the same command's answer and its problem can be seen.
 */
export const SOURCE_SCREEN: Record<string, string | (() => string)> = {
  projects: "/projects",
  repos: "/repos",
  running: "/running",
  containers: "/containers",
  jobs: "/jobs",
  pullsYours: "/pulls",
  pullsReview: "/pulls/review",
  sessions: "/sessions",
  prompts: "/prompts",
  setups: "/setups",
  drift: "/drift",
  spaces: "/spaces",
  accounts: "/accounts",
  domains: "/dns",
  plan: "/plan",
  todos: "/todos",
  ds: "/components",
  commands: "/commands",
  usageToday: () => `/usage/days/${localDay(new Date())}`,
  usageBudget: "/usage",
  configSkills: "/config",
  configRules: "/config/rules",
  configHooks: "/config/hooks",
  configAgents: "/config/agents",
  commits: "/activity?days=30&kind=Commit",
  prHistory: "/pulls/merged",
  views: "/views",
  agents: "/agents",
  reports: "/reports",
};

export const sources: Dataset<SourceNote> = {
  id: "overview.sources",
  domain: DOMAIN,
  title: "Sources left out",
  about: "A core command the overview could not read in time, could not read at all, or shows an older answer of.",
  cmd: "overview.today",
  rows: rowsAt("notes"),
  rowKey: (n) => n.source,
  fields: [
    { key: "source", label: "Source", kind: "text" },
    { key: "command", label: "Command", kind: "text", mono: true },
    { key: "problem", label: "Problem", kind: "text" },
    { key: "stale", label: "Old answer shown", kind: "boolean", groupable: true },
    { key: "ageSeconds", label: "Age", kind: "duration", numeric: true },
    { key: "fix", label: "Fix", kind: "text", mono: true, secondary: true },
  ],
  nameField: "source",
  tone: (n) => (n.stale ? "warn" : n.problem === "still reading" ? undefined : "warn"),
  // `workspaces` has no screen (the header's switcher shows them), so its note has no link.
  detailTo: (n) => {
    const to = SOURCE_SCREEN[n.source];
    return typeof to === "function" ? to() : to;
  },
  listTo: "/today",
};

export const pickup: Dataset<PickupRow> = {
  id: "overview.pickup",
  domain: DOMAIN,
  title: "Pick up where you left off",
  about: "A project, or one of its worktrees, worked on in the last 14 days: where it stands now and the next thing to do.",
  cmd: "overview.today",
  rows: rowsAt("pickup"),
  rowKey: (r) => r.id,
  fields: [
    { key: "projectName", label: "Project", kind: "text" },
    { key: "branch", label: "Branch", kind: "text", mono: true },
    { key: "lastWorked", label: "Last worked", kind: "date" },
    { key: "by", label: "By", kind: "text", groupable: true },
    { key: "did", label: "Did", kind: "text" },
    { key: "next", label: "Next", kind: "text" },
    { key: "nextKind", label: "Next is a", kind: "enum", groupable: true, secondary: true },
    { key: "changed", label: "Changed", kind: "number", numeric: true },
    { key: "unpushed", label: "Unpushed", kind: "number", numeric: true },
    { key: "behind", label: "Behind", kind: "number", numeric: true },
    { key: "pr", label: "PR", kind: "text" },
    { key: "prTitle", label: "PR title", kind: "text", secondary: true },
    { key: "checks", label: "Checks", kind: "enum", groupable: true },
    { key: "checksText", label: "Checks (words)", kind: "text", secondary: true },
    { key: "servers", label: "Servers", kind: "number", numeric: true },
    { key: "agents", label: "Agents", kind: "number", numeric: true },
    { key: "space", label: "Space", kind: "text", secondary: true },
    { key: "worktreeOfName", label: "Worktree of", kind: "text", groupable: true, secondary: true },
    { key: "worktrees", label: "Worktrees", kind: "number", numeric: true, secondary: true },
    { key: "worktreesOpen", label: "Worktrees with open work", kind: "number", numeric: true, secondary: true },
    { key: "sessionStatus", label: "Newest session", kind: "enum", groupable: true, secondary: true },
    { key: "tone", label: "Tone", kind: "tone", groupable: true, secondary: true },
  ],
  nameField: "projectName",
  projectField: "project",
  dateField: "lastWorked",
  tone: toneOf,
  detailTo: rowTo,
  listTo: "/today",
};

export const start: Dataset<StartRow> = {
  id: "overview.start",
  domain: DOMAIN,
  title: "Start something",
  about: "A saved space, a session setup or a recently used command, each with its start button.",
  cmd: "overview.today",
  rows: rowsAt("start"),
  rowKey: (r) => r.id,
  fields: [
    { key: "name", label: "Name", kind: "text" },
    { key: "kind", label: "Kind", kind: "enum", groupable: true },
    { key: "detail", label: "What it does", kind: "text" },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "last", label: "Last used", kind: "date" },
    { key: "used", label: "Times", kind: "number", numeric: true },
  ],
  nameField: "name",
  projectField: "project",
  dateField: "last",
  detailTo: rowTo,
  listTo: "/today",
};

export const running: Dataset<RunningRow> = {
  id: "overview.running",
  domain: DOMAIN,
  title: "Running now",
  about: "A local server or an agent session running on this Mac, with the project it belongs to.",
  cmd: "overview.today",
  rows: rowsAt("running"),
  rowKey: (r) => `${r.kind}:${r.id}`,
  fields: [
    { key: "name", label: "Program", kind: "text" },
    { key: "title", label: "Session", kind: "text" },
    { key: "kind", label: "Kind", kind: "enum", groupable: true },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "pid", label: "Pid", kind: "number", mono: true },
    { key: "port", label: "Port", kind: "number", mono: true },
    { key: "url", label: "Address", kind: "url", mono: true, secondary: true },
    { key: "exposed", label: "Reached from the network", kind: "boolean", groupable: true },
    { key: "waiting", label: "Waits for you", kind: "boolean", groupable: true },
    { key: "started", label: "Started", kind: "date" },
    { key: "upSeconds", label: "Up", kind: "duration", numeric: true },
  ],
  nameField: "name",
  projectField: "project",
  dateField: "started",
  tone: (r) => (r.waiting ? "act" : r.exposed ? "warn" : undefined),
  detailTo: rowTo,
  listTo: "/running",
  refreshMs: 10_000,
};

export const byHour: Dataset<HourRow> = {
  id: "overview.byHour",
  domain: DOMAIN,
  title: "Today by hour",
  about: "One hour of today: commits made, sessions started, prompts typed and pull requests opened, merged or closed in it.",
  cmd: "overview.today",
  rows: rowsAt("byHour"),
  rowKey: (h) => h.hour,
  fields: [
    { key: "hour", label: "Hour", kind: "text" },
    { key: "commits", label: "Commits", kind: "number", numeric: true },
    { key: "sessions", label: "Sessions started", kind: "number", numeric: true },
    { key: "prompts", label: "Prompts", kind: "number", numeric: true },
    { key: "pulls", label: "Pull requests", kind: "number", numeric: true },
  ],
  nameField: "hour",
  // The rows are today's, so an hour leads to today's timeline at that hour.
  detailTo: (h) => `/activity?day=${localDay(new Date())}&hour=${Number(h.hour)}`,
  listTo: "/today",
};

export const facts: Dataset<Fact> = {
  id: "overview.facts",
  domain: DOMAIN,
  title: "Today in numbers",
  about: "One number about today, with the command it was counted from and the list behind it.",
  cmd: "overview.today",
  rows: rowsAt("facts"),
  rowKey: (f) => f.field,
  fields: [
    { key: "field", label: "Fact", kind: "text" },
    { key: "value", label: "Value", kind: "number", numeric: true },
    { key: "format", label: "Format", kind: "enum", secondary: true },
    { key: "source", label: "Source", kind: "text", mono: true },
  ],
  nameField: "field",
  detailTo: rowTo,
  listTo: "/today",
};

const DAY = { day: "yesterday" };

export const dayProjects: Dataset<DayProject> = {
  id: "overview.dayProjects",
  domain: DOMAIN,
  title: "Yesterday by project",
  about: "What was done in one project yesterday (commits, sessions, prompts, pull requests), beside where it stands now.",
  cmd: "overview.day",
  args: DAY,
  rows: rowsAt("projects"),
  rowKey: (r) => r.id,
  fields: [
    { key: "projectName", label: "Project", kind: "text" },
    { key: "didThen", label: "Did", kind: "text" },
    { key: "didThenKind", label: "Did what", kind: "enum", groupable: true, secondary: true },
    { key: "doneBy", label: "By", kind: "array" },
    { key: "commits", label: "Commits", kind: "number", numeric: true },
    { key: "sessions", label: "Sessions", kind: "number", numeric: true },
    { key: "prompts", label: "Prompts", kind: "number", numeric: true },
    { key: "opened", label: "PRs opened", kind: "number", numeric: true },
    { key: "merged", label: "PRs merged", kind: "number", numeric: true },
    { key: "filesChanged", label: "Files", kind: "number", numeric: true },
    { key: "additions", label: "Added", kind: "number", numeric: true },
    { key: "deletions", label: "Removed", kind: "number", numeric: true },
    { key: "first", label: "Start", kind: "date" },
    { key: "last", label: "End", kind: "date" },
    { key: "waiting", label: "Waiting", kind: "boolean", groupable: true, secondary: true },
    { key: "changed", label: "Changed now", kind: "number", numeric: true, secondary: true },
    { key: "unpushed", label: "Unpushed now", kind: "number", numeric: true, secondary: true },
    { key: "pr", label: "PR", kind: "text", secondary: true },
    { key: "checks", label: "Checks", kind: "enum", groupable: true, secondary: true },
    { key: "tone", label: "Tone", kind: "tone", groupable: true, secondary: true },
  ],
  nameField: "projectName",
  projectField: "project",
  dateField: "last",
  tone: toneOf,
  detailTo: rowTo,
  listTo: "/yesterday",
};

export const dayCommits: Dataset<DayCommit> = {
  id: "overview.dayCommits",
  domain: DOMAIN,
  title: "Commits yesterday",
  about: "A commit made yesterday on any branch of any project, with its size and who made it.",
  cmd: "overview.day",
  args: DAY,
  rows: rowsAt("commits"),
  rowKey: (c) => c.id,
  fields: [
    { key: "subject", label: "Commit", kind: "text" },
    { key: "at", label: "Time", kind: "date" },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "by", label: "By", kind: "text", groupable: true },
    { key: "files", label: "Files", kind: "number", numeric: true },
    { key: "additions", label: "Added", kind: "number", numeric: true },
    { key: "deletions", label: "Removed", kind: "number", numeric: true },
    { key: "merge", label: "Merge", kind: "boolean", groupable: true, secondary: true },
    { key: "short", label: "Id", kind: "id", mono: true },
  ],
  nameField: "subject",
  projectField: "project",
  dateField: "at",
  detailTo: rowTo,
  listTo: "/yesterday?part=commits",
};

export const daySessions: Dataset<DaySession> = {
  id: "overview.daySessions",
  domain: DOMAIN,
  title: "Sessions yesterday",
  about: "An agent session started, active or prompted yesterday, with its first prompt of the day.",
  cmd: "overview.day",
  args: DAY,
  rows: rowsAt("sessions"),
  rowKey: (s) => s.id,
  fields: [
    { key: "title", label: "Session", kind: "text" },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "runtime", label: "By", kind: "text", groupable: true },
    { key: "status", label: "Now", kind: "enum", groupable: true },
    { key: "firstPrompt", label: "First prompt that day", kind: "text" },
    { key: "prompts", label: "Prompts", kind: "number", numeric: true },
    { key: "turns", label: "Turns", kind: "number", numeric: true },
    { key: "started", label: "Started", kind: "date" },
    { key: "lastActive", label: "Last active", kind: "date" },
    { key: "canResume", label: "Can resume", kind: "boolean", secondary: true },
  ],
  nameField: "title",
  projectField: "project",
  dateField: "started",
  tone: (s) => (s.status === "waiting" ? "act" : s.status === "running" ? "go" : undefined),
  detailTo: rowTo,
  listTo: "/yesterday?part=sessions",
};

export const dayPulls: Dataset<DayPull> = {
  id: "overview.dayPulls",
  domain: DOMAIN,
  title: "Pull requests yesterday",
  about: "A pull request of yours opened, merged or closed yesterday.",
  cmd: "overview.day",
  args: DAY,
  rows: rowsAt("pulls"),
  rowKey: (p) => p.id,
  fields: [
    { key: "title", label: "Pull request", kind: "text" },
    { key: "event", label: "What happened", kind: "enum", groupable: true },
    { key: "name", label: "Number", kind: "text" },
    { key: "at", label: "Time", kind: "date" },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "branch", label: "Branch", kind: "text", mono: true },
  ],
  nameField: "title",
  projectField: "project",
  dateField: "at",
  tone: (p) => (p.event === "Merged" ? "go" : undefined),
  detailTo: rowTo,
  listTo: "/yesterday?part=pulls",
  slow: true,
};

export const activity: Dataset<ActivityEvent> = {
  id: "overview.activity",
  domain: DOMAIN,
  title: "Activity",
  about: "One thing that happened in the last 14 days: a commit, a session started, a pull request event, a space opened, a command run or a job that ran.",
  cmd: "overview.activity",
  args: { days: 14 },
  rows: rowsAt("events"),
  rowKey: (e) => e.id,
  fields: [
    { key: "what", label: "What", kind: "text" },
    { key: "kind", label: "Kind", kind: "enum", groupable: true },
    { key: "at", label: "Time", kind: "date" },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "by", label: "By", kind: "text", groupable: true },
    { key: "short", label: "Id", kind: "id", mono: true, secondary: true },
    { key: "files", label: "Files", kind: "number", numeric: true, secondary: true },
    { key: "additions", label: "Added", kind: "number", numeric: true, secondary: true },
    { key: "deletions", label: "Removed", kind: "number", numeric: true, secondary: true },
    { key: "turns", label: "Turns", kind: "number", numeric: true, secondary: true },
    { key: "model", label: "Model", kind: "text", mono: true, groupable: true, secondary: true },
    { key: "branch", label: "Branch", kind: "text", mono: true, secondary: true },
    { key: "base", label: "Into", kind: "text", mono: true, secondary: true },
    { key: "steps", label: "Steps", kind: "number", numeric: true, secondary: true },
    { key: "failed", label: "Did not start", kind: "number", numeric: true, secondary: true },
    { key: "command", label: "Command", kind: "text", mono: true, secondary: true },
    { key: "lines", label: "Log lines", kind: "number", numeric: true, secondary: true },
    { key: "exit", label: "Exit", kind: "text", secondary: true },
    { key: "day", label: "Day", kind: "date", secondary: true },
  ],
  nameField: "what",
  projectField: "project",
  // `at` holds the time; `day` is date-only, which the shared by-day grouping would read as UTC midnight.
  dateField: "at",
  detailTo: rowTo,
  listTo: "/activity",
};

export const activityByDay: Dataset<ActivityDay> = {
  id: "overview.activityByDay",
  domain: DOMAIN,
  title: "Activity by day",
  about: "One day of the last 14, with how many commits, sessions, pull request events, spaces, commands and jobs it had.",
  cmd: "overview.activity",
  args: { days: 14 },
  rows: rowsAt("byDay"),
  rowKey: (d) => d.day,
  fields: [
    { key: "day", label: "Day", kind: "date" },
    { key: "commits", label: "Commits", kind: "number", numeric: true },
    { key: "sessions", label: "Sessions", kind: "number", numeric: true },
    { key: "pulls", label: "Pull requests", kind: "number", numeric: true },
    { key: "spaces", label: "Spaces", kind: "number", numeric: true },
    { key: "commands", label: "Commands", kind: "number", numeric: true },
    { key: "jobs", label: "Jobs", kind: "number", numeric: true },
    { key: "total", label: "Total", kind: "number", numeric: true },
  ],
  nameField: "day",
  // Already one row per day; `day` is date-only, so no dateField until the shared by-day grouping reads one as a local day.
  detailTo: (d) => `/activity?day=${d.day}`,
  listTo: "/activity",
};

export const commits: Dataset<DayCommit> = {
  id: "overview.commits",
  domain: DOMAIN,
  title: "Commits",
  about: "A commit of the last 30 days on any branch of any project, with its size and who made it.",
  cmd: "overview.commits",
  args: { days: 30 },
  rows: rowsAt("commits"),
  rowKey: (c) => c.id,
  fields: dayCommits.fields,
  nameField: "subject",
  projectField: "project",
  dateField: "at",
  detailTo: rowTo,
  listTo: "/activity?days=30&kind=Commit",
};

export const datasets: Dataset[] = [needs, needsByKind, sources, pickup, start, running, byHour, facts, dayProjects, dayCommits, daySessions, dayPulls, activity, activityByDay, commits] as unknown as Dataset[];
