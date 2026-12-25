import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { CalendarScreen } from "./calendar";
import { PlanScreen } from "./plan";
import { PlanDetailScreen } from "./plan-detail";
import { addDays, dueWords, todayIso } from "./shared";
import { TodoDetailScreen } from "./todo-detail";
import { TodosScreen } from "./todos";
import type { CalendarItem, CalendarList, PlanDetail, PlanItem, PlanList, Todo, TodoDetail, TodoList } from "./types";

// Shaped exactly like the Rust core's answers (crates/bolt-core/src/domains/planning).
const PROJECT = "/p/demo";

const planItem = (over: Partial<PlanItem>): PlanItem => ({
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
  file: "~/p/demo/PLAN.md",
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

const draw = planItem({});
const parse = planItem({ id: `${PROJECT}/PLAN.md:5:11111111`, text: "Parse the files", done: true, status: "done", line: 5, source: "PLAN.md:5", order: 1, suggested: "openFile" });
const rollout = planItem({
  id: `${PROJECT}/docs/plans/next.md:3:22222222`,
  text: "Roll it out",
  status: "blocked",
  statusText: "BLOCKED",
  written: "table row",
  canTick: false,
  section: "work-items",
  path: `${PROJECT}/docs/plans/next.md`,
  file: "~/p/demo/docs/plans/next.md",
  rel: "docs/plans/next.md",
  line: 3,
  source: "docs/plans/next.md:3",
  order: 1,
  label: "WI-3",
  blockedBy: "WI-1",
  suggested: "openFile",
});

const planList: PlanList = {
  items: [rollout, draw, parse],
  files: [
    { path: `${PROJECT}/PLAN.md`, file: "~/p/demo/PLAN.md", rel: "PLAN.md", project: PROJECT, projectName: "demo", items: 2, open: 1, done: 1, blocked: 0, modified: "2026-12-20T10:00:00Z" },
    { path: `${PROJECT}/docs/plans/next.md`, file: "~/p/demo/docs/plans/next.md", rel: "docs/plans/next.md", project: PROJECT, projectName: "demo", items: 1, open: 1, done: 0, blocked: 1, modified: "2026-12-21T10:00:00Z" },
  ],
  projects: [{ project: PROJECT, projectName: "demo", open: 2, done: 1, blocked: 1, files: 2, skippedFiles: 0, modified: "2026-12-21T10:00:00Z" }],
  counts: { items: 3, open: 2, done: 1, blocked: 1, due: 0, overdue: 0, files: 2 },
  reads: "PLAN.md, ROADMAP.md, *-plan.md, plans/**/*.md, docs/plans/**/*.md",
  folderCap: 25,
};

const emptyPlan: PlanList = { ...planList, items: [], files: [], projects: [], counts: { items: 0, open: 0, done: 0, blocked: 0, due: 0, overdue: 0, files: 0 } };

const planDetail: PlanDetail = {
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

const todo = (over: Partial<Todo>): Todo => ({
  id: `task:${PROJECT}/TODO.md:3:33333333`,
  text: "Renew the domain",
  kind: "task",
  done: false,
  status: "open",
  project: PROJECT,
  projectName: "demo",
  path: `${PROJECT}/TODO.md`,
  file: "~/p/demo/TODO.md",
  rel: "TODO.md",
  line: 3,
  source: "TODO.md:3",
  section: "To-do",
  priority: "P1",
  due: null,
  owner: "kevin",
  blockedBy: null,
  suggested: "complete",
  url: null,
  age: "2026-12-20T10:00:00Z",
  modified: "2026-12-20T10:00:00Z",
  ...over,
});

const task = todo({});
const comment = todo({ id: `code:${PROJECT}/src/a.ts:42:44444444`, text: "handle the empty case", kind: "code", marker: "TODO", path: `${PROJECT}/src/a.ts`, file: "~/p/demo/src/a.ts", rel: "src/a.ts", line: 42, source: "src/a.ts:42", section: "TODO", priority: null, owner: null, suggested: "open", age: null });
const issue = todo({ id: "issue:owner/demo#7", text: "Index the components", kind: "issue", path: null, file: null, rel: null, line: null, source: "owner/demo#7", section: "bug", priority: null, owner: "owner", suggested: "open", url: "https://github.com/owner/demo/issues/7", repo: "owner/demo", number: 7, comments: 2 });

const todoList: TodoList = {
  items: [issue, task, comment],
  counts: { all: 3, task: 1, code: 1, issue: 1, due: 0, overdue: 0 },
  github: { available: true, fetchedAt: "2026-12-24T10:00:00Z", cached: false },
  notListed: [],
  codeCap: 40,
  projects: [{ project: PROJECT, projectName: "demo" }],
  reads: "TODO.md, TASKS.md, tasks/*.md; TODO, FIXME and HACK comments in tracked source; open GitHub issues assigned to you",
};

const signedOut: TodoList = {
  ...todoList,
  items: [task],
  counts: { all: 1, task: 1, code: 0, issue: 0, due: 0, overdue: 0 },
  github: { available: false, reason: "gh is not signed in to GitHub", fix: "gh auth login" },
};

const todoDetail: TodoDetail = {
  available: true,
  item: task,
  siblings: [task],
  comments: [],
  context: { text: "# To-do\n\n- [ ] P1 Renew the domain @kevin", startLine: 1, endLine: 3, truncated: false, totalLines: 3 },
  history: { tracked: false, commits: [], days: [] },
  lineChange: null,
};

const today = todayIso();
const entry = (over: Partial<CalendarItem>): CalendarItem => ({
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

const calendar: CalendarList = {
  from: addDays(today, -7),
  to: addDays(today, 30),
  today,
  days: 30,
  items: [
    entry({ id: "release:/p/demo/CHANGELOG.md:3", date: addDays(today, -2), what: "demo 1.1.0 was released", kind: "release", source: "CHANGELOG.md:3", to: "/projects/%2Fp%2Fdemo", open: "Open changelog", state: "released" }),
    entry({}),
    entry({ id: "job:dev.demo.report:x", date: addDays(today, 1), time: "06:00", what: "dev.demo.report runs", kind: "job", source: "~/Library/LaunchAgents/dev.demo.report.plist", to: "/jobs", state: "scheduled" }),
  ],
  sources: [
    { kind: "plan", label: "Plan due dates", available: true, count: 1, reads: "plan files", note: "Dates written as due in plan items" },
    { kind: "todo", label: "To-do due dates", available: true, count: 0, reads: "task files and assigned issues", note: "Dates written as due in to-dos" },
    { kind: "job", label: "Scheduled jobs", available: true, count: 1, reads: "~/Library/LaunchAgents", note: "1 of 1 job files have a calendar schedule" },
    { kind: "milestone", label: "GitHub milestones", available: true, count: 0, reads: "gh api graphql (open milestones of your repositories)", note: "Not read from GitHub yet", fix: null },
    { kind: "release", label: "Releases", available: true, count: 1, reads: "CHANGELOG.md headings with a date", note: "1 changelogs read" },
  ],
};

const noGh = { kind: "milestone", label: "GitHub milestones", available: false, count: 0, reads: "gh api graphql (open milestones of your repositories)", note: "GitHub's gh tool is not installed", fix: "brew install gh" } as const;

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("Plan", () => {
  it("lists open items first, with their project, status and source", async () => {
    renderScreen(<PlanScreen />, { mock: { "plan.list": planList }, path: "/plan", route: "/plan" });
    const row = (await screen.findByText("Draw the table")).closest("tr")!;
    expect(within(row).getByText("PLAN.md:6")).toBeInTheDocument();
    expect(within(row).getByText("Build")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Mark done" })).toBeInTheDocument();
    const blocked = screen.getByText("Roll it out").closest("tr")!;
    expect(within(blocked).getByText("Blocked")).toBeInTheDocument();
    expect(within(blocked).getByText("WI-1")).toBeInTheDocument();
    expect(within(blocked).getByRole("button", { name: "Open file" })).toBeInTheDocument();
    // Done items are under their own filter.
    expect(screen.queryByText("Parse the files")).not.toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("group", { name: "Show" })).getByRole("button", { name: /^Done/ }));
    expect(await screen.findByText("Parse the files")).toBeInTheDocument();
    expect(screen.queryByText("Draw the table")).not.toBeInTheDocument();
  });

  it("opens the item's detail screen from its row", async () => {
    renderScreen(<PlanScreen />, { mock: { "plan.list": planList }, path: "/plan", route: "/plan" });
    await userEvent.click((await screen.findByText("Draw the table")).closest("tr")!);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("ticks a box through a preview and then a confirmed change", async () => {
    const preview = { effect: "Ticks the box at ~/p/demo/PLAN.md:6. Nothing is committed.", command: "edit ~/p/demo/PLAN.md:6\n- - [ ] Draw the table\n+ - [x] Draw the table", cwd: "~/p/demo", destructive: false };
    const { calls } = renderScreen(<PlanScreen />, {
      mock: { "plan.list": planList, "plan.setDone": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Marked done" } : { preview }) },
      path: "/plan",
      route: "/plan",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Mark done" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "plan.setDone").length).toBe(2));
    const sent = calls.filter((c) => c.cmd === "plan.setDone");
    expect(sent[0].args).toEqual({ id: draw.id, done: true });
    expect(sent[1].args.confirm).toBe(true);
    // Ticking is a change, not a launch: it never asks for a context.
    expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument();
  });

  it("filters to one file from the plan files table", async () => {
    renderScreen(<PlanScreen />, { mock: { "plan.list": planList }, path: `/plan?show=all&file=${encodeURIComponent(`${PROJECT}/docs/plans/next.md`)}`, route: "/plan" });
    expect(await screen.findByText("Roll it out")).toBeInTheDocument();
    expect(screen.queryByText("Draw the table")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "show every file" }));
    expect(await screen.findByText("Draw the table")).toBeInTheDocument();
  });

  it("says what it reads when no project has a plan", async () => {
    renderScreen(<PlanScreen />, { mock: { "plan.list": emptyPlan }, path: "/plan", route: "/plan" });
    expect(await screen.findByText("No plan items found")).toBeInTheDocument();
    expect(screen.getByText(/Add a PLAN\.md with checkboxes/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go to projects" })).toBeInTheDocument();
  });

  it("shows the problem and a retry when the core fails", async () => {
    renderScreen(<PlanScreen />, {
      mock: (cmd) => {
        if (cmd === "plan.list") throw new Error("could not read ~/p/demo/PLAN.md");
        return {};
      },
      path: "/plan",
      route: "/plan",
    });
    expect(await screen.findByText("could not read ~/p/demo/PLAN.md")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("shows the item in depth: fields with sources, its section, and when the line changed", async () => {
    const { calls } = renderScreen(<PlanDetailScreen />, { mock: { "plan.get": planDetail }, path: `/plan/${encodeURIComponent(draw.id)}`, route: "/plan/:id" });
    expect(await screen.findByRole("heading", { name: "Draw the table" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "plan.get")!.args).toEqual({ id: draw.id });
    expect(screen.getByText("2 of 2 in this section")).toBeInTheDocument();
    expect(screen.getByText("git blame · abc12345")).toBeInTheDocument();
    expect(screen.getAllByText("Plan: add the table step").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Parse the files").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Mark done" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Open file" }).length).toBeGreaterThan(0);
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Plan" })).toHaveAttribute("href", "/plan");
    expect(screen.getByRole("link", { name: "demo" })).toHaveAttribute("href", "/projects/%2Fp%2Fdemo");
  });

  it("opening the file is a launch, so it asks for a context when none is set", async () => {
    const { calls } = renderScreen(<PlanDetailScreen />, { mock: { "plan.get": planDetail }, path: `/plan/${encodeURIComponent(draw.id)}`, route: "/plan/:id" });
    await screen.findByRole("heading", { name: "Draw the table" });
    await userEvent.click(screen.getAllByRole("button", { name: "Open file" })[0]);
    expect(await screen.findByText("Which context should this run in?")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "plan.open")).toBe(false);
  });
});

describe("To-dos", () => {
  it("lists task files, code comments and issues, each with its next step", async () => {
    renderScreen(<TodosScreen />, { mock: { "todos.list": todoList }, path: "/todos", route: "/todos" });
    const taskRow = (await screen.findByText("Renew the domain")).closest("tr")!;
    expect(within(taskRow).getByText("Task file")).toBeInTheDocument();
    expect(within(taskRow).getByText("P1")).toBeInTheDocument();
    expect(within(taskRow).getByText("TODO.md:3")).toBeInTheDocument();
    expect(within(taskRow).getByRole("button", { name: "Mark done" })).toBeInTheDocument();
    const codeRow = screen.getByText("handle the empty case").closest("tr")!;
    expect(within(codeRow).getByRole("button", { name: "Open file" })).toBeInTheDocument();
    const issueRow = screen.getByText("Index the components").closest("tr")!;
    expect(within(issueRow).getByRole("button", { name: "Open issue" })).toBeInTheDocument();
    expect(within(issueRow).getByText("owner/demo#7")).toBeInTheDocument();
  });

  it("filters by kind and opens a to-do from its row", async () => {
    renderScreen(<TodosScreen />, { mock: { "todos.list": todoList }, path: "/todos", route: "/todos" });
    await screen.findByText("Renew the domain");
    await userEvent.click(screen.getByRole("button", { name: /^Code comments/ }));
    expect(screen.queryByText("Renew the domain")).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("handle the empty case").closest("tr")!);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("adds a to-do to the chosen project after the core's preview", async () => {
    const preview = { effect: "Adds one line to the end of ~/p/demo/TODO.md. Nothing is committed.", command: "printf '%s\\n' '- [ ] Call the bank' >> /p/demo/TODO.md", cwd: "~/p/demo", destructive: false };
    const { calls } = renderScreen(<TodosScreen />, {
      mock: { "todos.list": todoList, "todos.add": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Added to ~/p/demo/TODO.md" } : { preview }) },
      path: "/todos",
      route: "/todos",
    });
    const add = await screen.findByRole("button", { name: "Add to-do" });
    expect(add).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText("Project for the new to-do"), PROJECT);
    await userEvent.type(screen.getByLabelText("New to-do"), "Call the bank");
    expect(add).toBeEnabled();
    await userEvent.click(add);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "todos.add").length).toBe(2));
    expect(calls.find((c) => c.cmd === "todos.add")!.args).toEqual({ project: PROJECT, text: "Call the bank" });
    await waitFor(() => expect(screen.getByLabelText("New to-do")).toHaveValue(""));
  });

  it("says so when GitHub is signed out, and still lists the rest", async () => {
    renderScreen(<TodosScreen />, { mock: { "todos.list": signedOut }, path: "/todos", route: "/todos" });
    expect(await screen.findByText("GitHub issues are not shown")).toBeInTheDocument();
    expect(screen.getByText(/gh is not signed in to GitHub/)).toBeInTheDocument();
    expect(screen.getByText("gh auth login")).toBeInTheDocument();
    expect(screen.getByText("Renew the domain")).toBeInTheDocument();
  });

  it("has an honest empty state", async () => {
    renderScreen(<TodosScreen />, {
      mock: { "todos.list": { ...todoList, items: [], counts: { all: 0, task: 0, code: 0, issue: 0, due: 0, overdue: 0 } } },
      path: "/todos",
      route: "/todos",
    });
    expect(await screen.findByText("Nothing to do")).toBeInTheDocument();
    expect(screen.getByText(/Add the first one with the form above/)).toBeInTheDocument();
  });

  it("shows a to-do in depth and offers to tick it", async () => {
    const { calls } = renderScreen(<TodoDetailScreen />, { mock: { "todos.get": todoDetail }, path: `/todos/${encodeURIComponent(task.id)}`, route: "/todos/:id" });
    expect(await screen.findByRole("heading", { name: "Renew the domain" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "todos.get")!.args).toEqual({ id: task.id });
    expect(screen.getByText("Task file")).toBeInTheDocument();
    expect(screen.getByText("~/p/demo/TODO.md")).toBeInTheDocument();
    expect(screen.getByText(/has no commits yet/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Mark done" }).length).toBeGreaterThan(0);
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "To-dos" })).toHaveAttribute("href", "/todos");
  });

  it("asks before closing an issue and shows the exact command", async () => {
    const preview = { effect: "Closes issue #7 in owner/demo on GitHub, for everyone who can see it.", command: "gh issue close 7 -R owner/demo", cwd: null, destructive: true };
    const detail: TodoDetail = { ...todoDetail, item: issue, siblings: [], context: { text: "Index them.", startLine: 1, endLine: 1, truncated: false, totalLines: 1 }, history: { tracked: true, commits: [], days: [{ day: "2026-12-01", events: 1 }] } };
    const { calls } = renderScreen(<TodoDetailScreen />, {
      mock: { "todos.get": detail, "todos.complete": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) },
      path: `/todos/${encodeURIComponent(issue.id)}`,
      route: "/todos/:id",
    });
    await userEvent.click((await screen.findAllByRole("button", { name: "Close issue" }))[0]);
    expect(await screen.findByText("gh issue close 7 -R owner/demo")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "todos.complete" && c.args.confirm).length).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("gh issue close 7 -R owner/demo")).not.toBeInTheDocument());
    expect(calls.filter((c) => c.cmd === "todos.complete" && c.args.confirm).length).toBe(0);
  });

  it("says why an issue could not be read", async () => {
    renderScreen(<TodoDetailScreen />, {
      mock: { "todos.get": { available: false, reason: "GitHub's gh tool is not installed", fix: "brew install gh" } },
      path: `/todos/${encodeURIComponent(issue.id)}`,
      route: "/todos/:id",
    });
    expect(await screen.findByText("GitHub could not be read")).toBeInTheDocument();
    expect(screen.getByText("brew install gh")).toBeInTheDocument();
  });
});

describe("Calendar", () => {
  it("draws a seven-column grid with today marked and entries on their days", async () => {
    renderScreen(<CalendarScreen />, { mock: { "calendar.list": calendar, "calendar.milestones": { items: [], source: calendar.sources[3] } }, path: "/calendar", route: "/calendar" });
    const grid = await screen.findByRole("table", { name: "Calendar" });
    expect(within(grid).getAllByRole("columnheader").length).toBe(7);
    const todayCell = grid.querySelector(`td[data-day="${today}"]`)!;
    expect(todayCell).toHaveAttribute("aria-current", "date");
    expect(within(todayCell as HTMLElement).getByText("Today")).toBeInTheDocument();
    const dueCell = grid.querySelector(`td[data-day="${addDays(today, 2)}"]`) as HTMLElement;
    expect(within(dueCell).getByRole("link", { name: "Draw the table" })).toHaveAttribute("href", `/plan/${encodeURIComponent(draw.id)}`);
    const jobCell = grid.querySelector(`td[data-day="${addDays(today, 1)}"]`) as HTMLElement;
    expect(within(jobCell).getByRole("link", { name: "06:00 dev.demo.report runs" })).toHaveAttribute("href", "/jobs");
  });

  it("lists what is ahead and what is behind, and a row opens its source screen", async () => {
    renderScreen(<CalendarScreen />, { mock: { "calendar.list": calendar, "calendar.milestones": { items: [], source: calendar.sources[3] } }, path: "/calendar", route: "/calendar" });
    expect(await screen.findByText("Next 30 days")).toBeInTheDocument();
    expect(screen.getByText("Last 7 days")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open plan item" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open changelog" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open plan item" }).closest("tr")!.querySelector("td")!);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("narrows the table to one day from the grid", async () => {
    renderScreen(<CalendarScreen />, { mock: { "calendar.list": calendar, "calendar.milestones": { items: [], source: calendar.sources[3] } }, path: "/calendar", route: "/calendar" });
    const grid = await screen.findByRole("table", { name: "Calendar" });
    const jobCell = grid.querySelector(`td[data-day="${addDays(today, 1)}"]`) as HTMLElement;
    await userEvent.click(within(jobCell).getByRole("button", { pressed: false }));
    expect(await screen.findByRole("button", { name: "Show every day" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open plan item" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Open jobs" }).length).toBeGreaterThan(0);
    expect(screen.getByText("dev.demo.report runs")).toBeInTheDocument();
  });

  it("merges milestones when GitHub answers", async () => {
    const milestone = entry({ id: "milestone:https://github.com/owner/demo/milestone/3", date: addDays(today, 5), what: "Milestone v2 is due", kind: "milestone", source: "owner/demo", to: "/projects/%2Fp%2Fdemo", open: "Open on GitHub" });
    renderScreen(<CalendarScreen />, {
      mock: { "calendar.list": calendar, "calendar.milestones": { items: [milestone], source: { ...calendar.sources[3], count: 1, note: "Read from GitHub at 2026-12-24T10:00:00Z" } } },
      path: "/calendar",
      route: "/calendar",
    });
    expect((await screen.findAllByText("Milestone v2 is due")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Open on GitHub" })).toBeInTheDocument();
  });

  it("keeps the grid and explains itself when nothing is dated", async () => {
    renderScreen(<CalendarScreen />, {
      mock: { "calendar.list": { ...calendar, items: [], sources: calendar.sources.map((s) => (s.kind === "milestone" ? noGh : { ...s, count: 0 })) }, "calendar.milestones": { items: [], source: noGh } },
      path: "/calendar",
      route: "/calendar",
    });
    expect(await screen.findByText("Nothing dated in the next 30 days")).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Calendar" })).toBeInTheDocument();
    // A missing tool is a state with its fix, not an error.
    expect(screen.getByText("Not available")).toBeInTheDocument();
    expect(screen.getByText("brew install gh")).toBeInTheDocument();
  });
});

describe("due dates in words", () => {
  it("says today, tomorrow and how late", () => {
    expect(dueWords("2026-12-24", "2026-12-24")).toBe("Today");
    expect(dueWords("2026-12-25", "2026-12-24")).toBe("Tomorrow");
    expect(dueWords("2026-12-21", "2026-12-24")).toBe("3 days late");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});
