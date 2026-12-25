import { fmt } from "@/components/bolt";
import { rowsAt, type Dataset, type Field } from "@/lib/datasets";
import { itemTone, planTo, projectTo, todoTo } from "./shared";
import type { CalendarItem, CalendarSource, PlanFileRow, PlanItem, PlanProjectRow, Todo, TodoList } from "./types";

/**
 * The planning datasets: every answer of the planning commands that holds rows, described once so a view
 * panel, a count or a chart can show it and drill into it. Field keys are the JSON names the Rust core
 * writes (`crates/bolt-core/src/domains/planning`).
 *
 * Answers that need an id (`plan.get`, `todos.get`) are not datasets: a panel has no item to ask about.
 * Their sub-tables (siblings, what an item waits on, commits, comments) live on the detail screens.
 */

const DOMAIN = "planning";

/** The fields every plan or task item shares (`source::item_json`). */
const itemFields: Field[] = [
  { key: "text", label: "Item", kind: "text" },
  { key: "status", label: "Status", kind: "enum", groupable: true },
  { key: "projectName", label: "Project", kind: "text", groupable: true },
  { key: "section", label: "Section", kind: "text", groupable: true },
  { key: "order", label: "Order", kind: "number", numeric: true },
  { key: "label", label: "Ref", kind: "id", mono: true, secondary: true },
  { key: "owner", label: "Owner", kind: "text", groupable: true },
  { key: "due", label: "Due", kind: "date" },
  { key: "priority", label: "Priority", kind: "enum", groupable: true },
  { key: "blockedBy", label: "Blocked by", kind: "text", secondary: true },
  { key: "source", label: "Source", kind: "path", mono: true },
  { key: "modified", label: "File saved", kind: "date", secondary: true },
  { key: "suggested", label: "Suggested", kind: "enum", groupable: true, secondary: true },
  { key: "written", label: "Written as", kind: "enum", groupable: true, secondary: true },
  { key: "statusText", label: "Status as written", kind: "text", secondary: true },
  { key: "canTick", label: "Can tick", kind: "boolean", secondary: true },
  { key: "done", label: "Done", kind: "boolean", secondary: true },
  { key: "line", label: "Line", kind: "number", numeric: true, mono: true, secondary: true },
  { key: "rel", label: "File", kind: "path", mono: true, secondary: true },
  { key: "file", label: "File (full)", kind: "path", mono: true, secondary: true },
  { key: "path", label: "Path", kind: "path", mono: true, secondary: true },
  { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
  { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
];

const planItems: Dataset<PlanItem> = {
  id: "planning.items",
  domain: DOMAIN,
  title: "Plan items",
  about: "A checkbox, table row or numbered step read from a project's plan files, with its status, due date and the file and line it came from.",
  cmd: "plan.list",
  rows: rowsAt<PlanItem>("items"),
  rowKey: (i) => i.id,
  fields: itemFields,
  nameField: "text",
  projectField: "project",
  dateField: "due",
  tone: (i) => itemTone(i),
  detailTo: (i) => planTo(i.id),
  listTo: "/plan",
};

const planFiles: Dataset<PlanFileRow> = {
  id: "planning.files",
  domain: DOMAIN,
  title: "Plan files",
  about: "A plan file MacBolt read, with how many of its items are open, done and blocked, and when it was last saved.",
  cmd: "plan.list",
  rows: rowsAt<PlanFileRow>("files"),
  rowKey: (f) => f.path,
  fields: [
    { key: "rel", label: "File", kind: "path", mono: true },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "items", label: "Items", kind: "number", numeric: true },
    { key: "open", label: "Open", kind: "number", numeric: true },
    { key: "done", label: "Done", kind: "number", numeric: true },
    { key: "blocked", label: "Blocked", kind: "number", numeric: true },
    { key: "modified", label: "Saved", kind: "date" },
    { key: "file", label: "File (full)", kind: "path", mono: true, secondary: true },
    { key: "path", label: "Path", kind: "path", mono: true, secondary: true },
    { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
  ],
  nameField: "rel",
  projectField: "project",
  dateField: "modified",
  detailTo: (f) => `/plan?show=all&file=${fmt.enc(f.path)}`,
  listTo: "/plan",
};

const planProjects: Dataset<PlanProjectRow> = {
  id: "planning.projects",
  domain: DOMAIN,
  title: "Plan items by project",
  about: "One project's plan counts: open, done and blocked items, how many plan files were read and how many the cap on a project's plans folders left out.",
  cmd: "plan.list",
  rows: rowsAt<PlanProjectRow>("projects"),
  rowKey: (p) => p.project,
  fields: [
    { key: "projectName", label: "Project", kind: "text" },
    { key: "open", label: "Open", kind: "number", numeric: true },
    { key: "blocked", label: "Blocked", kind: "number", numeric: true },
    { key: "done", label: "Done", kind: "number", numeric: true },
    { key: "files", label: "Files", kind: "number", numeric: true },
    { key: "skippedFiles", label: "Not read", kind: "number", numeric: true, secondary: true },
    { key: "modified", label: "Saved", kind: "date" },
    { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
  ],
  nameField: "projectName",
  projectField: "project",
  dateField: "modified",
  tone: (p) => (p.blocked > 0 ? "stop" : undefined),
  detailTo: (p) => `/plan?project=${fmt.enc(p.project)}`,
  listTo: "/plan",
};

const todos: Dataset<Todo> = {
  id: "planning.todos",
  domain: DOMAIN,
  title: "To-dos",
  about: "An open box in a task file, a TODO, FIXME or HACK comment in tracked code, or a GitHub issue assigned to you.",
  cmd: "todos.list",
  rows: rowsAt<Todo>("items"),
  rowKey: (t) => t.id,
  fields: [
    { key: "text", label: "To-do", kind: "text" },
    { key: "kind", label: "Kind", kind: "enum", groupable: true },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "priority", label: "Priority", kind: "enum", groupable: true },
    { key: "due", label: "Due", kind: "date" },
    { key: "owner", label: "Owner", kind: "text", groupable: true },
    { key: "section", label: "Section", kind: "text", groupable: true, secondary: true },
    { key: "source", label: "Source", kind: "path", mono: true },
    { key: "age", label: "Since", kind: "date", secondary: true },
    { key: "modified", label: "Last change", kind: "date", secondary: true },
    { key: "marker", label: "Marker", kind: "enum", groupable: true, secondary: true },
    { key: "repo", label: "Repository", kind: "text", mono: true, secondary: true },
    { key: "number", label: "Issue", kind: "number", numeric: true, mono: true, secondary: true },
    { key: "comments", label: "Comments", kind: "number", numeric: true, secondary: true },
    { key: "url", label: "Web address", kind: "url", mono: true, secondary: true },
    { key: "blockedBy", label: "Blocked by", kind: "text", secondary: true },
    { key: "status", label: "Status", kind: "enum", groupable: true, secondary: true },
    { key: "suggested", label: "Suggested", kind: "enum", groupable: true, secondary: true },
    { key: "line", label: "Line", kind: "number", numeric: true, mono: true, secondary: true },
    { key: "rel", label: "File", kind: "path", mono: true, secondary: true },
    { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
    { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "text",
  projectField: "project",
  dateField: "due",
  tone: (t) => itemTone(t),
  detailTo: (t) => todoTo(t.id),
  listTo: "/todos",
  slow: true,
};

const notListed: Dataset<TodoList["notListed"][number]> = {
  id: "planning.codeNotListed",
  domain: DOMAIN,
  title: "Code comments not listed",
  about: "A project with more TODO, FIXME and HACK comments than the to-do list keeps, and how many were left out.",
  cmd: "todos.list",
  rows: rowsAt<TodoList["notListed"][number]>("notListed"),
  rowKey: (p) => p.project,
  fields: [
    { key: "projectName", label: "Project", kind: "text" },
    { key: "codeComments", label: "Not listed", kind: "number", numeric: true },
    { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
  ],
  nameField: "projectName",
  projectField: "project",
  tone: () => "warn",
  detailTo: (p) => `/todos?kind=code&code=all&project=${fmt.enc(p.project)}`,
  listTo: "/todos",
  slow: true,
};

const calendarFields: Field[] = [
  { key: "what", label: "What", kind: "text" },
  { key: "date", label: "Date", kind: "date" },
  { key: "time", label: "Time", kind: "text", mono: true },
  { key: "projectName", label: "Project", kind: "text", groupable: true },
  { key: "kind", label: "Kind", kind: "enum", groupable: true },
  { key: "state", label: "State", kind: "enum", groupable: true },
  { key: "source", label: "Source", kind: "path", mono: true },
  { key: "open", label: "Opens", kind: "text", secondary: true },
  { key: "to", label: "Screen", kind: "path", mono: true, secondary: true },
  { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
  { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
];

/** A calendar entry opens its own screen, else its project's. */
const calendarTo = (i: CalendarItem) => i.to ?? (i.project ? projectTo(i.project) : undefined);

const calendar: Dataset<CalendarItem> = {
  id: "planning.calendar",
  domain: DOMAIN,
  title: "Calendar entries",
  about: "A dated thing in the next 30 days or the last 7: a due date, a scheduled job run, a GitHub milestone or a dated release.",
  cmd: "calendar.list",
  args: { days: 30 },
  rows: rowsAt<CalendarItem>("items"),
  rowKey: (i) => i.id,
  fields: calendarFields,
  nameField: "what",
  projectField: "project",
  dateField: "date",
  tone: (i) => (i.state === "overdue" ? "warn" : undefined),
  detailTo: calendarTo,
  listTo: "/calendar",
};

const calendarSources: Dataset<CalendarSource> = {
  id: "planning.calendarSources",
  domain: DOMAIN,
  title: "What the calendar reads",
  about: "One source of dated things (plan files, task files, launchd jobs, GitHub milestones, changelogs): whether it could be read and how many entries it gave.",
  cmd: "calendar.list",
  args: { days: 30 },
  rows: rowsAt<CalendarSource>("sources"),
  rowKey: (s) => s.kind,
  fields: [
    { key: "label", label: "Source", kind: "text" },
    { key: "available", label: "Available", kind: "boolean", groupable: true },
    { key: "count", label: "Dated", kind: "number", numeric: true },
    { key: "note", label: "What was found", kind: "text" },
    { key: "fix", label: "To fix it", kind: "text", mono: true, secondary: true },
    { key: "reads", label: "Reads", kind: "path", mono: true, secondary: true },
    { key: "kind", label: "Kind", kind: "enum", groupable: true, secondary: true },
  ],
  nameField: "label",
  tone: (s) => (s.available ? undefined : "warn"),
  detailTo: (s) => `/calendar?kind=${s.kind}`,
  listTo: "/calendar",
};

const milestones: Dataset<CalendarItem> = {
  id: "planning.milestones",
  domain: DOMAIN,
  title: "GitHub milestones",
  about: "An open milestone with a due date in one of your GitHub repositories, read from GitHub and kept for six hours.",
  cmd: "calendar.milestones",
  args: { days: 30 },
  rows: rowsAt<CalendarItem>("items"),
  rowKey: (i) => i.id,
  fields: calendarFields,
  nameField: "what",
  projectField: "project",
  dateField: "date",
  tone: (i) => (i.state === "overdue" ? "warn" : undefined),
  detailTo: calendarTo,
  listTo: "/calendar?kind=milestone",
  slow: true,
};

// Each dataset is typed by its own row; the registry needs the plain shape.
export const datasets: Dataset[] = [planItems, planFiles, planProjects, todos, notListed, calendar, calendarSources, milestones] as unknown as Dataset[];
