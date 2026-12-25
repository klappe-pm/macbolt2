import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { CalendarScreen } from "./calendar";
import { PlanScreen } from "./plan";
import { PlanDetailScreen } from "./plan-detail";
import { addDays, dayLabel, dueWords, useFilters } from "./shared";
import { TodoDetailScreen } from "./todo-detail";
import { TodosScreen } from "./todos";
import { PROJECT, calendar, draw, emptyPlan, entry, issue, noGh, planDetail, planItem, planList, rollout, signedOut, task, today, todoDetail, todoList } from "./fixtures";
import type { PlanDetail, PlanList, TodoDetail, TodoList } from "./types";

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

  it("links every count and section to the rows behind it", async () => {
    const skipped: PlanList = { ...planList, projects: [{ ...planList.projects[0], skippedFiles: 6 }] };
    renderScreen(<PlanScreen />, { mock: { "plan.list": skipped }, path: "/plan", route: "/plan" });
    const row = (await screen.findByText("Draw the table")).closest("tr")!;
    const file = encodeURIComponent(`${PROJECT}/PLAN.md`);
    expect(within(row).getByRole("link", { name: "Build" })).toHaveAttribute("href", `/plan?show=all&file=${file}`);
    // The source cell opens the file at the line.
    expect(within(row).getByRole("button", { name: "PLAN.md:6" })).toBeInTheDocument();
    const project = encodeURIComponent(PROJECT);
    const byProject = screen.getByRole("heading", { name: "By project" }).closest("section")!;
    expect(within(byProject).getByRole("link", { name: "2" })).toHaveAttribute("href", `/plan?project=${project}&show=open`);
    expect(within(byProject).getAllByRole("link", { name: "1" }).map((a) => a.getAttribute("href"))).toEqual(expect.arrayContaining([`/plan?project=${project}&show=blocked`, `/plan?project=${project}&show=done`]));
    expect(within(byProject).getByRole("link", { name: "6 in demo" })).toHaveAttribute("href", `/plan?files=all&project=${project}`);
    const files = screen.getByRole("heading", { name: "Plan files" }).closest("section")!;
    expect(within(files).getAllByRole("link", { name: "1" }).map((a) => a.getAttribute("href"))).toEqual(expect.arrayContaining([`/plan?show=open&file=${file}`, `/plan?show=done&file=${file}`]));
  });

  it("reads every folder file when the address asks, and says so", async () => {
    const { calls } = renderScreen(<PlanScreen />, { mock: { "plan.list": { ...planList, folderCap: 400, allFiles: true } }, path: `/plan?files=all&project=${encodeURIComponent(PROJECT)}`, route: "/plan" });
    expect(await screen.findByText(/Every file of each project's plans folders was read/)).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "plan.list")!.args).toEqual({ allFiles: true });
    expect(screen.getByRole("link", { name: "Read the newest only" })).toHaveAttribute("href", "/plan");
  });

  it("keeps the wider read on every link while it is on, so a revealed row's file and counts still hold it", async () => {
    renderScreen(<PlanScreen />, { mock: { "plan.list": { ...planList, folderCap: 400, allFiles: true } }, path: "/plan?files=all", route: "/plan" });
    const row = (await screen.findByText("Draw the table")).closest("tr")!;
    const file = encodeURIComponent(`${PROJECT}/PLAN.md`);
    const project = encodeURIComponent(PROJECT);
    expect(within(row).getByRole("link", { name: "Build" })).toHaveAttribute("href", `/plan?show=all&file=${file}&files=all`);
    const byProject = screen.getByRole("heading", { name: "By project" }).closest("section")!;
    expect(within(byProject).getByRole("link", { name: "2" })).toHaveAttribute("href", `/plan?project=${project}&show=open&files=all`);
    const files = screen.getByRole("heading", { name: "Plan files" }).closest("section")!;
    expect(within(files).getAllByRole("link", { name: "1" }).map((a) => a.getAttribute("href"))).toEqual(expect.arrayContaining([`/plan?show=open&file=${file}&files=all`, `/plan?show=done&file=${file}&files=all`]));
  });

  it("offers the wider read when a link names a file the capped read left out", async () => {
    const skipped: PlanList = { ...planList, projects: [{ ...planList.projects[0], skippedFiles: 6 }] };
    const unread = `${PROJECT}/docs/plans/old.md`;
    const capped = renderScreen(<PlanScreen />, { mock: { "plan.list": skipped }, path: `/plan?show=all&file=${encodeURIComponent(unread)}`, route: "/plan" });
    expect(await screen.findByText(/old\.md/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("was not read: only the 25 most recently saved files");
    expect(screen.getByRole("link", { name: "Read every file in demo" })).toHaveAttribute("href", `/plan?show=all&file=${encodeURIComponent(unread)}&files=all`);
    capped.unmount();
    // The wider read lists the file, so the line goes away.
    renderScreen(<PlanScreen />, {
      mock: { "plan.list": { ...skipped, allFiles: true, folderCap: 400, files: [...skipped.files, { ...skipped.files[1], path: unread, rel: "docs/plans/old.md" }] } },
      path: `/plan?show=all&file=${encodeURIComponent(unread)}&files=all`,
      route: "/plan",
    });
    await screen.findByText(/Every file of each project's plans folders was read/);
    expect(screen.queryByText(/was not read/)).not.toBeInTheDocument();
  });

  it("narrows to dated and late items from the address, with counts that agree with the table", async () => {
    const late = planItem({ id: `${PROJECT}/PLAN.md:7:55555555`, text: "Send the invoice", line: 7, source: "PLAN.md:7", order: 3, due: addDays(today, -2) });
    const soon = planItem({ id: `${PROJECT}/PLAN.md:8:66666666`, text: "Book the room", line: 8, source: "PLAN.md:8", order: 4, due: addDays(today, 2) });
    renderScreen(<PlanScreen />, { mock: { "plan.list": { ...planList, items: [...planList.items, late, soon] } }, path: "/plan?when=late", route: "/plan" });
    expect(await screen.findByText("Send the invoice")).toBeInTheDocument();
    expect(screen.queryByText("Book the room")).not.toBeInTheDocument();
    const when = screen.getByRole("group", { name: "When" });
    expect(within(when).getByRole("button", { name: /^Late/ })).toHaveTextContent("Late1");
    expect(within(when).getByRole("button", { name: /^With a date/ })).toHaveTextContent("With a date2");
    expect(screen.getByText("2 days late")).toHaveClass("text-warn");
  });

  it("counts only the rows in the header context, like the table under them", async () => {
    useUi.setState({ context: { kind: "project", label: "other", projects: ["/p/other"] } as never, filterToContext: true });
    renderScreen(<PlanScreen />, { mock: { "plan.list": planList }, path: "/plan", route: "/plan" });
    const show = await screen.findByRole("group", { name: "Show" });
    expect(within(show).getByRole("button", { name: /^Open/ })).toHaveTextContent("Open0");
    expect(within(show).getByRole("button", { name: /^All/ })).toHaveTextContent("All0");
  });

  it("opens the item's detail screen from its row", async () => {
    renderScreen(<PlanScreen />, { mock: { "plan.list": planList }, path: "/plan", route: "/plan" });
    await userEvent.click((await screen.findByText("Draw the table")).closest("tr")!);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("ticks a box through a preview and then a confirmed change", async () => {
    const preview = { effect: "Ticks the box at ~/me/p/demo/PLAN.md:6. Nothing is committed.", command: "edit ~/me/p/demo/PLAN.md:6\n- - [ ] Draw the table\n+ - [x] Draw the table", cwd: "~/me/p/demo", destructive: false };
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

  it("names a linked project that has plan files but no items, instead of claiming all projects", async () => {
    const quiet = "/Users/me/p/quiet";
    const withQuiet: PlanList = { ...planList, projects: [...planList.projects, { project: quiet, projectName: "quiet", open: 0, done: 0, blocked: 0, files: 1, skippedFiles: 0, modified: null }] };
    renderScreen(<PlanScreen />, { mock: { "plan.list": withQuiet }, path: `/plan?project=${encodeURIComponent(quiet)}`, route: "/plan" });
    const select = (await screen.findByRole("combobox")) as HTMLSelectElement;
    expect(select.value).toBe(quiet);
    expect(select.selectedOptions[0].textContent).toBe("quiet (no items)");
    // The side table still counts only projects with items.
    expect(screen.getByText("1 with plan items")).toBeInTheDocument();
  });

  it("treats an unknown show or when in the address as the default", async () => {
    renderScreen(<PlanScreen />, { mock: { "plan.list": planList }, path: "/plan?show=bogus&when=soon", route: "/plan" });
    expect(await screen.findByText("Draw the table")).toBeInTheDocument();
    expect(screen.queryByText("Parse the files")).not.toBeInTheDocument();
  });

  it("asks for exactly the id in the address, even when its path holds a percent sign", async () => {
    const id = "/Users/me/p/sale%41items/PLAN.md:6:0a1b2c3d";
    const { calls } = renderScreen(<PlanDetailScreen />, { mock: { "plan.get": planDetail }, path: `/plan/${encodeURIComponent(id)}`, route: "/plan/:id" });
    await screen.findByRole("heading", { name: "Draw the table" });
    expect(calls.find((c) => c.cmd === "plan.get")!.args).toEqual({ id });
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
        if (cmd === "plan.list") throw new Error("could not read ~/me/p/demo/PLAN.md");
        return {};
      },
      path: "/plan",
      route: "/plan",
    });
    expect(await screen.findByText("could not read ~/me/p/demo/PLAN.md")).toBeInTheDocument();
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
    expect(screen.getByRole("link", { name: "demo" })).toHaveAttribute("href", `/projects/${encodeURIComponent(PROJECT)}`);
  });

  it("opening the file is a launch in the item's own project, so it does not ask for a context", async () => {
    const { calls } = renderScreen(<PlanDetailScreen />, { mock: { "plan.get": planDetail }, path: `/plan/${encodeURIComponent(draw.id)}`, route: "/plan/:id" });
    await screen.findByRole("heading", { name: "Draw the table" });
    await userEvent.click(screen.getAllByRole("button", { name: "Open file" })[0]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "plan.open")).toBe(true));
    const sent = calls.find((c) => c.cmd === "plan.open")!.args;
    expect(sent.id).toBe(draw.id);
    expect((sent.context as { projects: string[] }).projects).toEqual([PROJECT]);
    expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument();
  });

  it("gives every parsed field its place in the file, and the place opens the file there", async () => {
    const { calls } = renderScreen(<PlanDetailScreen />, { mock: { "plan.get": { ...planDetail, item: { ...draw, owner: "kevin", priority: "P1", due: addDays(today, 3) } } }, path: `/plan/${encodeURIComponent(draw.id)}`, route: "/plan/:id" });
    await screen.findByRole("heading", { name: "Draw the table" });
    const owner = screen.getByRole("rowheader", { name: "Owner" }).closest("tr")!;
    const place = within(owner).getByRole("button", { name: "PLAN.md:6" });
    const due = screen.getByRole("rowheader", { name: "Due" }).closest("tr")!;
    expect(within(due).getByRole("button", { name: "PLAN.md:6" })).toBeInTheDocument();
    expect(within(screen.getByRole("rowheader", { name: "Priority" }).closest("tr")!).getByRole("button", { name: "PLAN.md:6" })).toBeInTheDocument();
    await userEvent.click(place);
    await waitFor(() => expect(calls.some((c) => c.cmd === "plan.open" && c.args.id === draw.id)).toBe(true));
    // The file's counts open the file's items under that status.
    expect(within(screen.getByRole("rowheader", { name: "Open in file" }).closest("tr")!).getByRole("link", { name: "1" })).toHaveAttribute("href", `/plan?show=open&file=${encodeURIComponent(`${PROJECT}/PLAN.md`)}`);
    expect(within(screen.getByRole("rowheader", { name: "Done in file" }).closest("tr")!).getByRole("link", { name: "1" })).toHaveAttribute("href", `/plan?show=done&file=${encodeURIComponent(`${PROJECT}/PLAN.md`)}`);
  });

  it("lets a day's bar narrow the commits only when there are commits to narrow", async () => {
    renderScreen(<PlanDetailScreen />, { mock: { "plan.get": planDetail }, path: `/plan/${encodeURIComponent(draw.id)}`, route: "/plan/:id" });
    await screen.findByRole("heading", { name: "Draw the table" });
    // With a commits table under it the chart is a group of pickable bars.
    expect(screen.getByRole("group", { name: "Bar chart of Commits to the file" })).toBeInTheDocument();
    // An issue's events have no table to narrow, so its bars are a picture, not a dead control.
    const detail: TodoDetail = { ...todoDetail, item: issue, siblings: [], history: { tracked: true, commits: [], days: [{ day: "2026-12-01", events: 1 }] } };
    renderScreen(<TodoDetailScreen />, { mock: { "todos.get": detail }, path: `/todos/${encodeURIComponent(issue.id)}`, route: "/todos/:id" });
    expect(await screen.findByRole("img", { name: "Bar chart of Comments and changes" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Bar chart of Comments and changes" })).not.toBeInTheDocument();
  });

  it("lists what an item waits on and holds up as tables, each row leading to its item", async () => {
    const gate = planItem({ id: `${PROJECT}/docs/plans/next.md:2:aaaa1111`, text: "Gate", status: "in progress", label: "WI-1", line: 2, source: "docs/plans/next.md:2", rel: "docs/plans/next.md", path: `${PROJECT}/docs/plans/next.md`, canTick: false, written: "table row", suggested: "openFile" });
    const ship = planItem({ id: `${PROJECT}/docs/plans/next.md:4:bbbb2222`, text: "Ship", status: "open", label: "WI-4", blockedBy: "WI-3", line: 4, source: "docs/plans/next.md:4", rel: "docs/plans/next.md", path: `${PROJECT}/docs/plans/next.md`, canTick: false, written: "table row", suggested: "openFile" });
    const detail: PlanDetail = { ...planDetail, item: rollout, siblings: [gate, rollout, ship], waitsOn: [gate], blocks: [ship], fileCounts: { items: 3, done: 0, open: 3 } };
    renderScreen(<PlanDetailScreen />, { mock: { "plan.get": detail }, path: `/plan/${encodeURIComponent(rollout.id)}`, route: "/plan/:id" });
    await screen.findByRole("heading", { name: "Roll it out" });
    const waits = screen.getByRole("heading", { name: "Waits on" }).closest("section")!;
    expect(within(waits).getByRole("link", { name: "Gate" })).toHaveAttribute("href", `/plan/${encodeURIComponent(gate.id)}`);
    const holds = screen.getByRole("heading", { name: "Holds up" }).closest("section")!;
    expect(within(holds).getByRole("link", { name: "Ship" })).toHaveAttribute("href", `/plan/${encodeURIComponent(ship.id)}`);
    // The item itself is not a link to itself in its own section.
    const same = screen.getByRole("heading", { name: /Same section/ }).closest("section")!;
    expect(within(same).queryByRole("link", { name: "Roll it out" })).not.toBeInTheDocument();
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
    const preview = { effect: "Adds one line to the end of ~/me/p/demo/TODO.md. Nothing is committed.", command: "printf '%s\\n' '- [ ] Call the bank' >> /Users/me/p/demo/TODO.md", cwd: "~/me/p/demo", destructive: false };
    const { calls } = renderScreen(<TodosScreen />, {
      mock: { "todos.list": todoList, "todos.add": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Added to ~/me/p/demo/TODO.md" } : { preview }) },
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

  it("says when GitHub was read and asks it again through the core's preview", async () => {
    const preview = { effect: "Asks GitHub again for the open issues assigned to you and keeps the answer for five minutes.", command: "gh search issues --assignee=@me --state=open --limit 100 --json number,title", cwd: null, destructive: false };
    const { calls } = renderScreen(<TodosScreen />, {
      mock: { "todos.list": todoList, "todos.refresh": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Read 1 assigned issue from GitHub" } : { preview }) },
      path: "/todos",
      route: "/todos",
    });
    expect(await screen.findByText(/GitHub read/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "todos.refresh").length).toBe(2));
    expect(calls.filter((c) => c.cmd === "todos.refresh")[1].args.confirm).toBe(true);
  });

  it("links the code comments it did not list, and lists them all when asked", async () => {
    const capped: TodoList = { ...todoList, notListed: [{ project: PROJECT, projectName: "demo", codeComments: 12 }] };
    renderScreen(<TodosScreen />, { mock: { "todos.list": capped }, path: "/todos", route: "/todos" });
    expect(await screen.findByRole("link", { name: "12 in demo" })).toHaveAttribute("href", `/todos?kind=code&code=all&project=${encodeURIComponent(PROJECT)}`);
    const { calls } = renderScreen(<TodosScreen />, { mock: { "todos.list": { ...todoList, codeCap: 500, allCode: true } }, path: `/todos?kind=code&code=all&project=${encodeURIComponent(PROJECT)}`, route: "/todos" });
    expect((await screen.findAllByText(/Every code comment was listed/)).length).toBeGreaterThan(0);
    expect(calls.find((c) => c.cmd === "todos.list")!.args).toEqual({ allCode: true });
    expect(screen.getAllByText("handle the empty case").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Only demo/).length).toBeGreaterThan(0);
  });

  it("narrows to late to-dos from the address and marks late in amber", async () => {
    const late = { ...task, id: `task:${PROJECT}/TODO.md:4:77777777`, text: "Pay the invoice", due: addDays(today, -3), line: 4, source: "TODO.md:4" };
    renderScreen(<TodosScreen />, { mock: { "todos.list": { ...todoList, items: [...todoList.items, late] } }, path: "/todos?when=late", route: "/todos" });
    expect(await screen.findByText("Pay the invoice")).toBeInTheDocument();
    expect(screen.queryByText("Renew the domain")).not.toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "When" })).getByRole("button", { name: /^Late/ })).toHaveTextContent("Late1");
    expect(screen.getByText("3 days late")).toHaveClass("text-warn");
  });

  it("says why Add to-do is not ready yet", async () => {
    renderScreen(<TodosScreen />, { mock: { "todos.list": todoList }, path: "/todos", route: "/todos" });
    const add = await screen.findByRole("button", { name: "Add to-do" });
    expect(add).toBeDisabled();
    expect(screen.getByLabelText("Add to-do: Choose a project and write what needs doing")).toBeInTheDocument();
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

  it("does not break on a kind or time in the address it does not know", async () => {
    for (const path of ["/todos?kind=comment", "/todos?kind=", "/todos?kind=bogus&when=soon"]) {
      const { unmount } = renderScreen(<TodosScreen />, { mock: { "todos.list": todoList }, path, route: "/todos" });
      expect(await screen.findByText("Renew the domain")).toBeInTheDocument();
      unmount();
    }
  });

  it("asks for exactly the to-do id in the address, even when its path holds a percent sign", async () => {
    const id = "task:/Users/me/p/100%25/TODO.md:3:0a1b2c3d";
    const { calls } = renderScreen(<TodoDetailScreen />, { mock: { "todos.get": todoDetail }, path: `/todos/${encodeURIComponent(id)}`, route: "/todos/:id" });
    await screen.findByRole("heading", { name: "Renew the domain" });
    expect(calls.find((c) => c.cmd === "todos.get")!.args).toEqual({ id });
  });

  it("shows a to-do in depth and offers to tick it", async () => {
    const { calls } = renderScreen(<TodoDetailScreen />, { mock: { "todos.get": todoDetail }, path: `/todos/${encodeURIComponent(task.id)}`, route: "/todos/:id" });
    expect(await screen.findByRole("heading", { name: "Renew the domain" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "todos.get")!.args).toEqual({ id: task.id });
    expect(screen.getByText("Task file")).toBeInTheDocument();
    expect(screen.getByText("~/me/p/demo/TODO.md")).toBeInTheDocument();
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

  it("opens a comment at its own place on the issue", async () => {
    const detail: TodoDetail = {
      ...todoDetail,
      item: issue,
      siblings: [],
      comments: [{ author: "sam", when: "2026-12-02T10:00:00Z", text: "Started on it", url: "https://github.com/owner/demo/issues/7#issuecomment-123" }],
      context: { text: "Index them.", startLine: 1, endLine: 1, truncated: false, totalLines: 1 },
      history: { tracked: true, commits: [], days: [{ day: "2026-12-01", events: 1 }], command: "gh issue view 7 -R owner/demo" },
    };
    const { calls } = renderScreen(<TodoDetailScreen />, { mock: { "todos.get": detail }, path: `/todos/${encodeURIComponent(issue.id)}`, route: "/todos/:id" });
    await userEvent.click((await screen.findByText("Started on it")).closest("tr")!);
    await waitFor(() => expect(calls.some((c) => c.cmd === "todos.open")).toBe(true));
    expect(calls.find((c) => c.cmd === "todos.open")!.args).toMatchObject({ id: issue.id, url: "https://github.com/owner/demo/issues/7#issuecomment-123" });
    // Issue fields say which command read them.
    expect(screen.getAllByText("gh issue view 7 -R owner/demo").length).toBeGreaterThan(0);
  });

  it("says why an issue could not be read", async () => {
    renderScreen(<TodoDetailScreen />, {
      mock: { "todos.get": { available: false, reason: "GitHub's gh tool is not installed", fix: "brew install gh" } },
      path: `/todos/${encodeURIComponent(issue.id)}`,
      route: "/todos/:id",
    });
    // A missing tool is a state with its fix and a way back, not an error.
    expect(await screen.findByText("GitHub's gh tool is not installed")).toBeInTheDocument();
    expect(screen.getByText("brew install gh")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Back to to-dos" }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("Calendar", () => {
  it("asks the core for whole days only", async () => {
    const empty = { items: [], source: calendar.sources[3] };
    for (const [path, days] of [["/calendar?days=7.5", 8], ["/calendar?days=0.4", 30], ["/calendar?days=500", 120]] as const) {
      const { calls, unmount } = renderScreen(<CalendarScreen />, { mock: { "calendar.list": calendar, "calendar.milestones": empty }, path, route: "/calendar" });
      await screen.findByRole("table", { name: "Calendar" });
      expect(calls.find((c) => c.cmd === "calendar.list")!.args).toEqual({ days });
      unmount();
    }
  });

  it("draws a seven-column grid with today marked and entries on their days", async () => {
    renderScreen(<CalendarScreen />, { mock: { "calendar.list": calendar, "calendar.milestones": { items: [], source: calendar.sources[3] } }, path: "/calendar", route: "/calendar" });
    const grid = await screen.findByRole("table", { name: "Calendar" });
    expect(within(grid).getAllByRole("columnheader").length).toBe(7);
    const todayCell = grid.querySelector(`td[data-day="${today}"]`)!;
    expect(todayCell).toHaveAttribute("aria-current", "date");
    expect(within(todayCell as HTMLElement).getByText("Today")).toBeInTheDocument();
    // Every entry says its state and kind in words, not only in colour.
    const dueCell = grid.querySelector(`td[data-day="${addDays(today, 2)}"]`) as HTMLElement;
    expect(within(dueCell).getByRole("link", { name: "Due · Plan · Draw the table" })).toHaveAttribute("href", `/plan/${encodeURIComponent(draw.id)}`);
    // A scheduled run leads to the job's own record, not the whole list.
    const jobCell = grid.querySelector(`td[data-day="${addDays(today, 1)}"]`) as HTMLElement;
    expect(within(jobCell).getByRole("link", { name: "Scheduled · Scheduled job · dev.demo.report runs" })).toHaveAttribute("href", "/jobs/user%3Adev.demo.report");
    // The grid keeps room for seven days and scrolls sideways on a phone instead of squeezing.
    expect(grid.className).toContain("min-w-");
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
    expect(screen.getAllByRole("button", { name: "Open job" }).length).toBeGreaterThan(0);
    expect(screen.getByText("dev.demo.report runs")).toBeInTheDocument();
  });

  it("leads from each source and its count to that source's entries", async () => {
    renderScreen(<CalendarScreen />, { mock: { "calendar.list": calendar, "calendar.milestones": { items: [], source: calendar.sources[3] } }, path: "/calendar", route: "/calendar" });
    const reads = (await screen.findByRole("heading", { name: "What the calendar reads" })).closest("section")!;
    const jobs = within(reads).getByText("Scheduled jobs").closest("tr")!;
    expect(within(jobs).getByRole("link", { name: "1" })).toHaveAttribute("href", "/calendar?kind=job");
    expect(within(reads).getAllByText("Yes").length).toBe(5);
    // A source row narrows the calendar to that source; the filter lives in the address, so the chip follows.
    await userEvent.click(within(reads).getByText("Releases").closest("tr")!.querySelector("td")!);
    await waitFor(() => expect(within(screen.getByRole("group", { name: "Kind" })).getByRole("button", { name: /^Releases/ })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByText("Draw the table")).not.toBeInTheDocument();
  });

  it("counts a source's dated entries in the header context, the same rows its link opens, over the same days", async () => {
    useUi.setState({ context: { kind: "project", label: "other", projects: ["/p/other"] } as never, filterToContext: true });
    renderScreen(<CalendarScreen />, { mock: { "calendar.list": calendar, "calendar.milestones": { items: [], source: calendar.sources[3] } }, path: "/calendar?days=60", route: "/calendar" });
    const reads = (await screen.findByRole("heading", { name: "What the calendar reads" })).closest("section")!;
    const jobs = within(reads).getByText("Scheduled jobs").closest("tr")!;
    // The core counted one job; none is in this context, so the cell says 0 and is not a link to an empty list.
    expect(within(jobs).queryByRole("link", { name: "1" })).not.toBeInTheDocument();
    expect(within(jobs).getByText("0")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Kind" })).getByRole("button", { name: /^Jobs/ })).toHaveTextContent("Jobs0");
    useUi.setState({ context: null, filterToContext: true });
    await waitFor(() => expect(within(jobs).getByRole("link", { name: "1" })).toHaveAttribute("href", "/calendar?kind=job&days=60"));
  });

  it("opens a scheduled run's job file from its source cell", async () => {
    const { calls } = renderScreen(<CalendarScreen />, { mock: { "calendar.list": calendar, "calendar.milestones": { items: [], source: calendar.sources[3] } }, path: "/calendar", route: "/calendar" });
    await screen.findByText("Next 30 days");
    await userEvent.click(screen.getByRole("button", { name: "~/Library/LaunchAgents/dev.demo.report.plist" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "calendar.open")).toBe(true));
    expect(calls.find((c) => c.cmd === "calendar.open")!.args).toMatchObject({ id: "job:dev.demo.report:x" });
    // Scheduled runs are not "running", so they are ink, not green.
    expect(screen.getAllByText("Scheduled")[0]).not.toHaveClass("text-go");
  });

  it("says so, with a retry, when GitHub does not answer for milestones", async () => {
    renderScreen(<CalendarScreen />, {
      mock: (cmd) => {
        if (cmd === "calendar.milestones") throw new Error("gh: connection reset");
        if (cmd === "calendar.list") return calendar;
        return {};
      },
      path: "/calendar",
      route: "/calendar",
    });
    expect(await screen.findByText("GitHub milestones could not be read")).toBeInTheDocument();
    expect(screen.getByText(/GitHub did not answer: gh: connection reset/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByText("Not available")).toBeInTheDocument();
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

describe("filters in the address", () => {
  function Probe() {
    const filters = useFilters();
    const navigate = useNavigate();
    return (
      <>
        <output>{filters.get("show") ?? "none"}</output>
        <button type="button" onClick={() => filters.set({ show: "done" })}>
          pick
        </button>
        <button type="button" onClick={() => filters.set({ day: "2026-12-24" }, { replace: true })}>
          day
        </button>
        <button type="button" onClick={() => navigate(-1)}>
          back
        </button>
      </>
    );
  }

  it("step back through filter changes, except a day picked on the grid", async () => {
    render(
      <MemoryRouter initialEntries={["/plan"]}>
        <Probe />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole("button", { name: "pick" }));
    expect(screen.getByRole("status")).toHaveTextContent("done");
    await userEvent.click(screen.getByRole("button", { name: "day" }));
    await userEvent.click(screen.getByRole("button", { name: "back" }));
    // Back undoes the chip, not the day toggle that replaced the entry.
    expect(screen.getByRole("status")).toHaveTextContent("none");
  });
});

describe("due dates in words", () => {
  it("says today, tomorrow and how late", () => {
    expect(dueWords("2026-12-24", "2026-12-24")).toBe("Today");
    expect(dueWords("2026-12-25", "2026-12-24")).toBe("Tomorrow");
    expect(dueWords("2026-12-21", "2026-12-24")).toBe("3 days late");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("names the year only when it is not this year", () => {
    expect(dueWords("2027-12-24", "2026-12-24")).toMatch(/2027/);
    expect(dayLabel("2025-12-24", "2026-12-24")).toMatch(/2025/);
    expect(dueWords("2026-12-28", "2026-12-24")).not.toMatch(/2026/);
  });
});
