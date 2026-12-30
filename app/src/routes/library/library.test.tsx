import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { CommandScreen } from "./command-detail";
import { CommandsList, listPath } from "./commands-list";
import { datasets, routes } from "./index";
import { runAction, runsInLabel, suggested } from "./parts";
import { SettingsScreen } from "./settings";
import type { AnyRun, Command, CommandDetail, CommandList, RunList, SettingsData, ToolList, UpdateInfo } from "./types";

/** One row shaped exactly like `commands.list` answers. Test data, not shown anywhere in the app. */
function command(over: Partial<Command> = {}): Command {
  return {
    id: "git/status",
    title: "Status",
    category: "Git",
    categoryPath: "Git",
    command: "git status -sb",
    danger: false,
    report: true,
    reportFrom: "text",
    asksFor: [],
    blankProblem: null,
    runsIn: "context",
    project: null,
    projectName: null,
    lastUsed: null,
    timesUsed: 0,
    lastProject: null,
    ...over,
  };
}

const status = command({ lastUsed: "2026-12-23T09:00:00-07:00", timesUsed: 3, lastProject: "/Users/me/code/shop" });
const branch = command({ id: "git/new-branch", title: "New branch", command: "git switch -c <branch>", report: false, asksFor: ["branch"] });
const discard = command({ id: "git/discard-all-local-changes", title: "Discard all local changes", command: "git reset --hard", report: false, danger: true });
const disk = command({ id: "dev/disk", title: "Disk", category: "Dev", categoryPath: "Dev", command: "df -h", report: false, runsIn: "home" });
const unsafe = command({ id: "dev/eval", title: "Eval", category: "Dev", categoryPath: "Dev", command: "echo $(ls <dir>)", report: false, asksFor: ["dir"], blankProblem: "A blank inside $( ) cannot be quoted safely." });

const list: CommandList = {
  available: true,
  file: "~/Library/Application Support/MacBolt/commands.json",
  usageFile: "~/Library/Application Support/MacBolt/command-usage.json",
  commands: [status, branch, discard, disk, unsafe],
  categories: [
    { name: "Git", count: 3 },
    { name: "Dev", count: 2 },
  ],
  defaultsMissing: 2,
  counts: { all: 5, danger: 1, used: 1, blanks: 2 },
};

function detail(c: Command, over: Partial<CommandDetail> = {}): CommandDetail {
  return {
    ...c,
    file: list.file,
    usageFile: list.usageFile,
    history: [],
    byDay: [
      { day: "2026-12-23", runs: 0 },
      { day: "2026-12-24", runs: 0 },
    ],
    firstUsed: null,
    inDefaults: false,
    defaultCommand: null,
    categories: ["Git", "Dev"],
    siblings: [],
    ...over,
  };
}

const shopContext = { kind: "project" as const, id: "/Users/me/code/shop", name: "shop", projects: ["/Users/me/code/shop"] };

beforeEach(() => useUi.setState({ context: null, themeChoice: "system", filterToContext: true }));
afterEach(() => vi.restoreAllMocks());

// jsdom has no layout. When a test gives elements a size so a chart draws, the code editor on the same screen
// starts measuring text too, through Range methods jsdom does not have; these keep it quiet.
const noRect = { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
Range.prototype.getClientRects ??= () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => noRect;

describe("routes", () => {
  it("uses the sidebar paths and has a screen for one command", () => {
    expect(routes.map((r) => r.path)).toEqual(["/commands", "/commands/:id", "/settings"]);
  });
});

describe("commands list", () => {
  it("shows every command with where it runs and its one next step", async () => {
    useUi.setState({ context: shopContext });
    renderScreen(<CommandsList />, { mock: { "commands.list": list } });
    const row = (await screen.findByRole("link", { name: "Status" })).closest("tr")!;
    expect(within(row).getByText("git status -sb")).toBeInTheDocument();
    expect(within(row).getByText("3")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Run" })).toBeInTheDocument();
    // The category and the project it last ran in both lead to their screens.
    expect(within(row).getByRole("link", { name: "Git" })).toHaveAttribute("href", "/commands?category=Git");
    expect(within(row).getByRole("link", { name: "shop" })).toHaveAttribute("href", "/projects/%2FUsers%2Fme%2Fcode%2Fshop");
    // The last-used time leads to that day's runs on the command's screen.
    const links = within(row).getAllByRole("link").map((l) => l.getAttribute("href"));
    expect(links).toContain("/commands/git%2Fstatus?day=2026-12-23");
    const risky = screen.getByRole("link", { name: "Discard all local changes" }).closest("tr")!;
    expect(within(risky).getByText("Asks first")).toBeInTheDocument();
    const home = screen.getByRole("link", { name: "Disk" }).closest("tr")!;
    expect(within(home).getByText("Home folder")).toBeInTheDocument();
    // A row tinted for an unsafe blank says why in a cell, not only in its button.
    const bad = screen.getByRole("link", { name: "Eval" }).closest("tr")!;
    expect(within(bad).getByText("Blanks unsafe")).toHaveAttribute("title", "A blank inside $( ) cannot be quoted safely.");
    expect(within(bad).getByRole("button", { name: "Fix the text" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import 2 default commands" })).toBeInTheDocument();
  });

  it("opens a command when its row is clicked", async () => {
    renderScreen(<CommandsList />, { mock: { "commands.list": list }, path: "/commands", route: "/commands" });
    await userEvent.click(await screen.findByText("git status -sb"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("filters by category and keeps the view in the address", async () => {
    renderScreen(<CommandsList />, { mock: { "commands.list": list }, path: "/commands?show=blanks", route: "/commands" });
    await screen.findByRole("link", { name: "New branch" });
    expect(screen.queryByRole("link", { name: "Status" })).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Category" }), "Dev");
    expect(screen.queryByRole("link", { name: "New branch" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Eval" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Dev: need a value" })).toBeInTheDocument();
    expect(listPath("Dev", "blanks")).toBe("/commands?category=Dev&show=blanks");
    expect(listPath("", null)).toBe("/commands");
  });

  it("makes each count a link to the rows behind it, counted within the category shown", async () => {
    renderScreen(<CommandsList />, { mock: { "commands.list": list }, path: "/commands?category=Dev", route: "/commands" });
    await screen.findByRole("link", { name: "Disk" });
    expect(screen.getByRole("link", { name: "0 ask first" })).toHaveAttribute("href", "/commands?category=Dev&show=danger");
    expect(screen.getByRole("link", { name: "1 need a value" })).toHaveAttribute("href", "/commands?category=Dev&show=blanks");
    expect(screen.getByRole("link", { name: "0 used from here" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "1 need a value" }));
    expect(await screen.findByRole("link", { name: "Eval" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Disk" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Show all" })).toHaveAttribute("href", "/commands?category=Dev");
  });

  it("opens the file the commands are kept in through the core's path check", async () => {
    const { calls } = renderScreen(<CommandsList />, { mock: { "commands.list": list, "inspect.open": { done: true, ok: true } } });
    await screen.findByRole("link", { name: "Status" });
    await userEvent.click(screen.getByRole("button", { name: list.file }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.open")?.args.path).toBe(list.file));
  });

  it("hides fixed-folder commands outside the header context and says how many", async () => {
    const fixed = command({ id: "blog/deploy", title: "Deploy blog", category: "Blog", categoryPath: "Blog", command: "pnpm deploy", report: false, runsIn: "project", project: "/Users/me/code/blog", projectName: "blog" });
    useUi.setState({ context: shopContext, filterToContext: true });
    renderScreen(<CommandsList />, { mock: { "commands.list": { ...list, commands: [status, fixed] } } });
    await screen.findByRole("link", { name: "Status" });
    expect(screen.queryByRole("link", { name: "Deploy blog" })).not.toBeInTheDocument();
    expect(screen.getByText(/1 other rows hidden/)).toBeInTheDocument();
  });

  it("runs a command in the header's context", async () => {
    useUi.setState({ context: shopContext });
    const { calls } = renderScreen(<CommandsList />, { mock: { "commands.list": list, "commands.run": { done: true, ok: true, message: "Running Status" } } });
    const row = (await screen.findByRole("link", { name: "Status" })).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Run" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "commands.run")).toBe(true));
    const sent = calls.find((c) => c.cmd === "commands.run")!;
    expect(sent.args.id).toBe("git/status");
    expect((sent.args.context as { id: string }).id).toBe("/Users/me/code/shop");
  });

  it("shows a risky command and waits for a yes before it runs", async () => {
    useUi.setState({ context: shopContext });
    const preview = { effect: "Marked risky, so read it first.", command: "cd /Users/me/code/shop && git reset --hard", cwd: "~/code/shop", destructive: true };
    const { calls } = renderScreen(<CommandsList />, {
      mock: { "commands.list": list, "commands.run": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) },
    });
    const row = (await screen.findByRole("link", { name: "Discard all local changes" })).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Run" }));
    expect(await screen.findByText("cd /Users/me/code/shop && git reset --hard")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "commands.run" && c.args.confirm).length).toBe(0);
  });

  it("sends a command with blanks to its screen instead of running it", () => {
    expect(suggested(branch)).toMatchObject({ kind: "nav", to: "/commands/git%2Fnew-branch" });
    expect(suggested(status)).toMatchObject({ kind: "launch", cmd: "commands.run", args: { id: "git/status" } });
    expect(runsInLabel(status, null)).toBe("You pick a project");
  });

  it("names no folder for a space the runner will ask about, and never asks for a home command", async () => {
    const space = { kind: "space" as const, id: "work", name: "Work", projects: ["/Users/me/code/shop", "/Users/me/code/blog"] };
    expect(runsInLabel(status, space)).toBe("You pick a project in Work");
    expect(runsInLabel(status, shopContext)).toBe("shop");
    // A command fixed to the home folder ignores the context, so running it must not ask for one.
    expect(runAction(disk)).toMatchObject({ kind: "change", cmd: "commands.run" });
    expect(runAction(status)).toMatchObject({ kind: "launch" });
    const { calls } = renderScreen(<CommandsList />, { mock: { "commands.list": list, "commands.run": { done: true, ok: true, message: "Running Disk" } } });
    const row = (await screen.findByRole("link", { name: "Disk" })).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Run" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "commands.run")).toBe(true));
    expect(calls.find((c) => c.cmd === "commands.run")!.args).toEqual({ id: "dev/disk" });
    expect(screen.queryByText(/Which context/)).not.toBeInTheDocument();
  });

  it("says what to do when there is no library yet", async () => {
    const none: CommandList = { ...list, available: false, reason: "There is no commands.json yet.", fix: "Import the 120 default commands to start your library.", canImport: true, commands: [], categories: [], defaultsMissing: 120 };
    const { calls } = renderScreen(<CommandsList />, { mock: { "commands.list": none, "commands.import": { done: true, ok: true } } });
    expect(await screen.findByText("There is no commands.json yet.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Import 120 default commands" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "commands.import")).toBe(true));
  });

  it("opens a broken file in the editor without asking for a context", async () => {
    const broken: CommandList = { ...list, available: false, reason: "commands.json is not valid JSON", fix: "Open it and fix it.", canImport: false, commands: [], categories: [], defaultsMissing: 0 };
    const { calls } = renderScreen(<CommandsList />, { mock: { "commands.list": broken, "inspect.open": { done: true, ok: true } } });
    await userEvent.click(await screen.findByRole("button", { name: "Open commands.json" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.open")?.args).toEqual({ path: list.file }));
    expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument();
  });

  it("offers to add one when the library is empty", async () => {
    renderScreen(<CommandsList />, { mock: { "commands.list": { ...list, commands: [], categories: [], counts: { all: 0, danger: 0, used: 0, blanks: 0 } } } });
    expect(await screen.findByText("No saved commands yet")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Add a command" }).length).toBeGreaterThan(0);
  });

  it("shows the error and a way to try again", async () => {
    renderScreen(<CommandsList />, {
      mock: () => {
        throw new Error("commands.json could not be read");
      },
    });
    expect(await screen.findByText("commands.json could not be read")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("one command", () => {
  const at = (id: string, query = "") => ({ path: `/commands/${encodeURIComponent(id)}${query}`, route: "/commands/:id" });
  const runs = [
    { at: "2026-12-24T09:00:00-07:00", project: "/Users/me/code/blog", projectName: "blog", text: "git status -sb", report: "/Users/me/code/blog/docs/reports/2026-12-24-blog-status.md" },
    { at: "2026-12-23T09:00:00-07:00", project: "/Users/me/code/shop", projectName: "shop", text: "git status -sb", report: null },
  ];

  it("shows its fields, where each comes from, and its runs", async () => {
    const data = detail(status, { history: runs, byDay: [{ day: "2026-12-23", runs: 1 }, { day: "2026-12-24", runs: 1 }], siblings: [branch] });
    renderScreen(<CommandScreen />, { mock: { "commands.get": data }, ...at("git/status") });
    // The heading is the name alone; the "asks first" tag sits under it, not in the accessible name.
    expect(await screen.findByRole("heading", { name: "Status" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Status");
    expect(screen.getByLabelText("Category")).toHaveValue("Git");
    expect(screen.getByText("3 times")).toBeInTheDocument();
    // Sources are the files themselves, each a button that opens it in the editor.
    expect(screen.getAllByRole("button", { name: list.usageFile }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: list.file }).length).toBeGreaterThan(0);
    expect(screen.getByText("decided from the command text")).toBeInTheDocument();
    expect(screen.getByText("Place in the file").closest("tr")).toHaveTextContent("Git");
    // Runs: one time per run, the project it ran in, and the report it wrote.
    expect(screen.getByRole("link", { name: "shop" })).toHaveAttribute("href", "/projects/%2FUsers%2Fme%2Fcode%2Fshop");
    expect(screen.getByRole("button", { name: "2026-12-24-blog-status.md" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Ago" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New branch" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("says when the list keeps fewer runs than the count", async () => {
    const data = detail({ ...status, timesUsed: 250 }, { history: runs, byDay: [{ day: "2026-12-23", runs: 1 }, { day: "2026-12-24", runs: 1 }] });
    renderScreen(<CommandScreen />, { mock: { "commands.get": data }, ...at("git/status") });
    expect(await screen.findByText(/250 in all, the last 2 listed/)).toBeInTheDocument();
  });

  it("names where a report decision and the run folder come from", async () => {
    const data = detail(command({ ...disk, reportFrom: "file" }));
    renderScreen(<CommandScreen />, { mock: { "commands.get": data }, ...at("dev/disk") });
    await screen.findByRole("heading", { name: "Disk" });
    expect(screen.getByText("Report").closest("tr")).toHaveTextContent("report in");
    expect(screen.getByText("Runs next in").closest("tr")).toHaveTextContent("runsIn in");
  });

  it("shows one day's runs when a bar is picked, and keeps the day in the address", async () => {
    // jsdom measures nothing, so the chart is given a size to draw its bars in.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(140);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 640, height: 140, top: 0, left: 0, right: 640, bottom: 140, x: 0, y: 0, toJSON: () => ({}) });
    const data = detail(status, { history: runs, byDay: [{ day: "2026-12-23", runs: 1 }, { day: "2026-12-24", runs: 1 }] });
    renderScreen(<CommandScreen />, { mock: { "commands.get": data }, ...at("git/status", "?day=2026-12-23") });
    await screen.findByRole("heading", { name: "Status" });
    expect(screen.getByRole("link", { name: "shop" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "blog" })).not.toBeInTheDocument();
    expect(screen.getByText(/1 run on/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all days" }));
    expect(await screen.findByRole("link", { name: "blog" })).toBeInTheDocument();
    const group = screen.getByRole("group", { name: "Bar chart of Runs" });
    const bars = within(group).getAllByRole("button");
    bars[1].focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("link", { name: "shop" })).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: "blog" })).toBeInTheDocument();
  });

  it("saves a new name and follows the command to its new id", async () => {
    useUi.setState({ context: shopContext });
    const preview = { effect: "Saves the command.", command: "write commands.json", cwd: null, destructive: false };
    const { calls } = renderScreen(<CommandScreen />, {
      mock: {
        "commands.get": detail(status),
        "commands.save": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Command saved", id: "git/short-status" } : { preview }),
      },
      ...at("git/status"),
    });
    const name = await screen.findByRole("textbox", { name: "Name" });
    await userEvent.clear(name);
    await userEvent.type(name, "Short status");
    expect(screen.getByText("Not saved")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Discard changes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "commands.save" && c.args.confirm).length).toBe(1));
    const sent = calls.find((c) => c.cmd === "commands.save")!.args.command as { id: string; title: string; command: string };
    expect(sent).toMatchObject({ id: "git/status", title: "Short status", command: "git status -sb" });
    await waitFor(() => expect(calls.some((c) => c.cmd === "commands.get" && c.args.id === "git/short-status")).toBe(true));
  });

  it("asks for each blank before it can run, and sends the values", async () => {
    useUi.setState({ context: shopContext });
    const { calls } = renderScreen(<CommandScreen />, {
      mock: { "commands.get": detail(branch), "commands.run": { done: true, ok: true } },
      ...at("git/new-branch"),
    });
    const blank = await screen.findByRole("textbox", { name: "branch" });
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
    await userEvent.type(blank, "fix/cart");
    await userEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "commands.run")).toBe(true));
    expect(calls.find((c) => c.cmd === "commands.run")!.args).toMatchObject({ id: "git/new-branch", values: { branch: "fix/cart" } });
  });

  it("asks before deleting", async () => {
    const preview = { effect: "Removes the command Status from Git.", command: "write commands.json\nremove Git / Status", cwd: null, destructive: true };
    const { calls } = renderScreen(<CommandScreen />, {
      mock: { "commands.get": detail(status), "commands.delete": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) },
      ...at("git/status"),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Removes the command Status from Git.")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "commands.delete" && c.args.confirm).length).toBe(0);
  });

  it("says so when the command is gone", async () => {
    renderScreen(<CommandScreen />, {
      mock: () => {
        throw new Error("No saved command has the id git/nope. It may have been renamed or removed.");
      },
      ...at("git/nope"),
    });
    expect(await screen.findByText("This command is not in your library")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to commands" })).toBeInTheDocument();
  });

  it("adds a new command and opens it", async () => {
    const preview = { effect: "Adds the command.", command: "write commands.json", cwd: null, destructive: false };
    const { calls } = renderScreen(<CommandScreen />, {
      mock: (cmd, args) => {
        if (cmd === "commands.list") return list;
        if (cmd === "projects.list") return { projects: [] };
        if (cmd === "commands.save") return args.confirm ? { done: true, ok: true, id: "dev/uptime" } : { preview };
        return {};
      },
      path: "/commands/new?category=Dev",
      route: "/commands/:id",
    });
    expect(await screen.findByRole("heading", { name: "Add a command" })).toBeInTheDocument();
    expect(screen.getByLabelText("Category")).toHaveValue("Dev");
    expect(screen.getByRole("button", { name: "Add command" })).toBeDisabled();
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Uptime");
    // The command text is typed in the editor; here the name alone must not be enough.
    expect(screen.getByRole("button", { name: "Add command" })).toBeDisabled();
    expect(screen.getByText("Type the command text.")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "commands.save")).toBe(false);
  });
});

const settings: SettingsData = {
  file: "~/Library/Application Support/MacBolt/settings.json",
  fileExists: true,
  problem: null,
  roots: [
    { root: "~/code", path: "/Users/me/code", short: "~/code", exists: true, projects: 12, fallback: false },
    { root: "~/old", path: "/Users/me/old", short: "~/old", exists: false, projects: 0, fallback: false },
  ],
  usingDefaultRoots: false,
  projectsFound: 12,
  suggestedRoots: ["~/Developer"],
  scanDepth: 3,
  shortcut: "",
  sound: true,
  alphabetize: true,
  reportsFolder: "docs/reports",
  monthlyBudgetUsd: null,
  terminalApp: "",
  terminalInUse: "Ghostty",
  editorApp: "Zed",
  editorInUse: "Zed",
  terminals: [
    { name: "Terminal", path: "/System/Applications/Utilities/Terminal.app" },
    { name: "Ghostty", path: "/Applications/Ghostty.app" },
  ],
  editors: [{ name: "Zed", path: "/Applications/Zed.app" }],
  other: [{ key: "boxPath", value: '""' }],
  data: {
    dir: "~/Library/Application Support/MacBolt",
    files: [
      { name: "cache", path: "~/Library/Application Support/MacBolt/cache", kind: "folder", holds: "Indexes MacBolt rebuilds when needed", bytes: 2048, files: 2, modified: "2026-12-24T09:00:00-07:00" },
      { name: "settings.json", path: "~/Library/Application Support/MacBolt/settings.json", kind: "file", holds: "Settings", bytes: 132, files: 1, modified: "2026-12-24T08:00:00-07:00" },
    ],
    cachePath: "~/Library/Application Support/MacBolt/cache",
    cacheBytes: 2048,
    cacheFiles: 2,
    cached: [
      { name: "pulls-yours.json", path: "~/Library/Application Support/MacBolt/cache/pulls-yours.json", kind: "file", holds: "", bytes: 1024, files: 1, modified: "2026-12-24T09:00:00-07:00" },
      { name: "settings-update.json", path: "~/Library/Application Support/MacBolt/cache/settings-update.json", kind: "file", holds: "", bytes: 1024, files: 1, modified: "2026-12-24T09:00:00-07:00" },
    ],
  },
  sources: [
    { key: "agentRuntimeConfig", what: "Agent configuration", value: "", inUse: "~/agent-runtime-config", exists: true, inEffect: true },
    { key: "modelPricesDir", what: "Model prices", value: "~/prices", inUse: "~/prices", exists: false, inEffect: true },
    { key: "sharedComponentsRoot", what: "Shared components", value: "", inUse: "~/projects/shared-components", exists: true, inEffect: false },
    { key: "designSystemRoot", what: "Design system", value: "~/ds", inUse: "~/ds", exists: false, inEffect: false },
  ],
  mac: { appVersion: "2.0.0", coreVersion: "0.1.0", macos: "26.1", home: "/Users/me", dataDir: "~/Library/Application Support/MacBolt" },
  docs: [{ which: "repository", label: "Source code", target: "https://github.com/klappe-pm/macbolt2" }],
};

const toolList: ToolList = {
  tools: [
    { tool: "git", found: true, version: "2.47.1", path: "/usr/bin/git", usedFor: "Reads every project", install: "xcode-select --install" },
    { tool: "docker", found: false, version: null, path: null, usedFor: "Containers", install: "brew install --cask orbstack" },
  ],
};

const behind: UpdateInfo = {
  known: true,
  previous: { version: "1.9.0", keptAt: "2026-12-20T10:00:00Z", path: "~/Library/Application Support/MacBolt/previous-app/MacBolt 2.app" },
  source: "~/projects/bolt",
  installedCommit: "9cdabbb1",
  installedBranch: "macbolt-2",
  installedAt: "2026-12-24T19:00:00Z",
  head: "9cdabbb1",
  branch: "macbolt-2",
  upstream: "origin/macbolt-2",
  fetched: true,
  ahead: 0,
  behind: 2,
  localNewer: 0,
  newest: [{ hash: "abc1234", at: "2026-12-24T20:00:00Z", subject: "Fix the thing" }],
  dirty: false,
  state: "behind",
  checkedAt: "2026-12-24T20:05:00Z",
};

describe("settings", () => {
  it("shows the folders and the apps on this Mac, and reads the tools apart", async () => {
    renderScreen(<SettingsScreen />, { mock: { "settings.get": settings, "settings.tools": toolList } });
    // The count leads to the projects under that folder.
    // The count leads to the projects under that folder, in the ~ form the projects list writes its paths in.
    expect(await screen.findByRole("link", { name: "12 projects" })).toHaveAttribute("href", "/projects?root=~%2Fcode");
    expect(screen.getByText("This folder is missing")).toBeInTheDocument();
    // Terminals and editors: one row each, with the one in use marked and its path shown.
    // Each app's path is shown once, so it names the row (the pick lists read "Ghostty" and "Zed" too).
    const appRow = (path: string) => screen.getByText(path).closest("tr")!;
    const ghostty = appRow("/Applications/Ghostty.app");
    expect(within(ghostty).getByText("Ghostty")).toBeInTheDocument();
    expect(within(ghostty).getByText("Opens launches")).toBeInTheDocument();
    expect(within(appRow("/Applications/Zed.app")).getByText("Opens files")).toBeInTheDocument();
    expect(within(appRow("/System/Applications/Utilities/Terminal.app")).queryByText("Opens launches")).not.toBeInTheDocument();
    // Tools come from their own call, with the screen each is used by.
    const docker = await screen.findByText("docker");
    const dockerRow = docker.closest("tr")!;
    expect(within(dockerRow).getByText("Missing")).toBeInTheDocument();
    expect(within(dockerRow).getByText("brew install --cask orbstack")).toBeInTheDocument();
    expect(within(dockerRow).getByRole("link", { name: "Containers" })).toHaveAttribute("href", "/containers");
    const git = screen.getByText("git").closest("tr")!;
    expect(within(git).getByText("2.47.1")).toBeInTheDocument();
    expect(within(git).getByRole("button", { name: "Show in Finder" })).toBeInTheDocument();
    expect(screen.getByText("1 of 2 tools missing")).toBeInTheDocument();
    expect(screen.getByText("boxPath")).toBeInTheDocument();
    expect(screen.getByText("2.0.0")).toBeInTheDocument();
  });

  it("shows folders that are set but gone, so they can be removed, beside the folder searched instead", async () => {
    const gone: SettingsData = {
      ...settings,
      usingDefaultRoots: true,
      roots: [
        { root: "~/old", path: "/Users/me/old", short: "~/old", exists: false, projects: 0, fallback: false },
        { root: "~/projects", path: "/Users/me/projects", short: "~/projects", exists: true, projects: 4, fallback: true },
      ],
    };
    renderScreen(<SettingsScreen />, { mock: { "settings.get": gone, "settings.tools": toolList } });
    expect(await screen.findByText(/None of the folders set exists, so MacBolt searches ~\/projects/)).toBeInTheDocument();
    const old = screen.getByText("This folder is missing").closest("tr")!;
    expect(within(old).getByRole("button", { name: "Remove folder" })).toBeEnabled();
    const fallback = screen.getByRole("link", { name: "4 projects" }).closest("tr")!;
    expect(within(fallback).getByText("searched because no folder set exists")).toBeInTheDocument();
    expect(within(fallback).queryByRole("button", { name: "Remove folder" })).not.toBeInTheDocument();
  });

  it("shows an app in the Finder only through the core's fixed list", async () => {
    const { calls } = renderScreen(<SettingsScreen />, { mock: { "settings.get": settings, "settings.tools": toolList, "settings.app": { done: true, ok: true } } });
    const ghostty = (await screen.findByText("/Applications/Ghostty.app")).closest("tr")!;
    await userEvent.click(within(ghostty).getByRole("button", { name: "Show in Finder" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "settings.app")?.args).toEqual({ name: "Ghostty" }));
  });

  it("keeps the rest of the page when the tools cannot be read", async () => {
    renderScreen(<SettingsScreen />, {
      mock: (cmd) => {
        if (cmd === "settings.get") return settings;
        if (cmd === "settings.tools") throw new Error("which is not on the PATH");
        return {};
      },
    });
    expect(await screen.findByText("which is not on the PATH")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "12 projects" })).toBeInTheDocument();
  });

  it("saves the scan depth to the settings file when picked", async () => {
    const preview = { effect: "Saves one setting.", command: "write settings.json\nscanDepth = 4", cwd: null, destructive: false };
    const { calls } = renderScreen(<SettingsScreen />, {
      mock: { "settings.get": settings, "settings.save": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) },
    });
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Scan depth" }), "4");
    await waitFor(() => expect(calls.filter((c) => c.cmd === "settings.save" && c.args.confirm).length).toBe(1));
    expect(calls.find((c) => c.cmd === "settings.save")!.args.patch).toEqual({ scanDepth: 4 });
  });

  it("saves the monthly budget as typed and leaves the checking to the core", async () => {
    const preview = { effect: "Saves one setting.", command: "write settings.json\nmonthlyBudgetUsd = 50", cwd: null, destructive: false };
    const { calls } = renderScreen(<SettingsScreen />, {
      mock: { "settings.get": settings, "settings.save": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) },
    });
    const box = await screen.findByRole("textbox", { name: "Monthly budget" });
    expect(box).toHaveValue("");
    expect(screen.getByText(/blank for none/)).toBeInTheDocument();
    await userEvent.type(box, "50");
    await userEvent.click(within(box.closest("span")!).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "settings.save" && c.args.confirm).length).toBe(1));
    expect(calls.find((c) => c.cmd === "settings.save")!.args.patch).toEqual({ monthlyBudgetUsd: "50" });
  });

  it("saves a typed value on Enter too", async () => {
    const { calls } = renderScreen(<SettingsScreen />, { mock: { "settings.get": settings, "settings.save": { done: true, ok: true } } });
    const box = await screen.findByRole("textbox", { name: "Shortcut" });
    await userEvent.type(box, "{Enter}");
    expect(calls.some((c) => c.cmd === "settings.save")).toBe(false);
    await userEvent.type(box, "==");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(calls.find((c) => c.cmd === "settings.save")?.args.patch).toEqual({ shortcut: "==" }));
  });

  it("shows the budget that is set", async () => {
    renderScreen(<SettingsScreen />, { mock: { "settings.get": { ...settings, monthlyBudgetUsd: 120 } } });
    expect(await screen.findByRole("textbox", { name: "Monthly budget" })).toHaveValue("120");
  });

  it("picks a terminal, and the appearance changes the window at once", async () => {
    const { calls } = renderScreen(<SettingsScreen />, { mock: { "settings.get": settings, "settings.save": { done: true, ok: true } } });
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Terminal" }), "Terminal");
    await waitFor(() => expect(calls.find((c) => c.cmd === "settings.save")?.args.patch).toEqual({ terminalApp: "Terminal" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Appearance" }), "dark");
    expect(useUi.getState().themeChoice).toBe("dark");
    expect(useUi.getState().theme).toBe("dark");
  });

  it("adds a typed folder and offers the ones found on this Mac", async () => {
    const { calls } = renderScreen(<SettingsScreen />, { mock: { "settings.get": settings, "settings.addRoot": { done: true, ok: true } } });
    const box = await screen.findByRole("textbox", { name: "Folder to add" });
    expect(screen.getByRole("button", { name: "Add folder" })).toBeDisabled();
    await userEvent.type(box, "~/work");
    await userEvent.click(screen.getByRole("button", { name: "Add folder" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "settings.addRoot")?.args.path).toBe("~/work"));
    expect(screen.getByRole("button", { name: "Add ~/Developer" })).toBeInTheDocument();
  });

  it("asks before removing a folder or clearing the cache", async () => {
    const preview = { effect: "Deletes 2 cached files (2 KB).", command: "rm -rf '/Users/me/Library/Application Support/MacBolt/cache'", cwd: null, destructive: true };
    const { calls } = renderScreen(<SettingsScreen />, {
      mock: { "settings.get": settings, "settings.clearCache": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Clear cache" }));
    expect(await screen.findByText(preview.command)).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "settings.clearCache" && c.args.confirm).length).toBe(0);
    await userEvent.click(screen.getAllByRole("button", { name: "Clear cache" }).at(-1)!);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "settings.clearCache" && c.args.confirm).length).toBe(1));
  });

  it("lists what is cached and shows each file or data file through the core's path check", async () => {
    const { calls } = renderScreen(<SettingsScreen />, { mock: { "settings.get": settings, "inspect.reveal": { done: true, ok: true }, "inspect.open": { done: true, ok: true } } });
    const cached = (await screen.findByText("pulls-yours.json")).closest("tr")!;
    await userEvent.click(within(cached).getByRole("button", { name: "Show in Finder" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.reveal")?.args.path).toBe(settings.data.cached[0].path));
    // A JSON file of MacBolt's own opens in the editor; a folder is shown in the Finder.
    const file = screen.getByRole("cell", { name: "Settings" }).closest("tr")!;
    await userEvent.click(within(file).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.open")?.args.path).toBe(settings.file));
    const folder = screen.getByText("Indexes MacBolt rebuilds when needed").closest("tr")!;
    expect(within(folder).getByRole("button", { name: "Show in Finder" })).toBeInTheDocument();
  });

  it("opens a link only through the core's fixed list, with no context asked", async () => {
    const { calls } = renderScreen(<SettingsScreen />, { mock: { "settings.get": settings, "settings.openDoc": { done: true, ok: true } } });
    const row = (await screen.findByText("https://github.com/klappe-pm/macbolt2")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "settings.openDoc")?.args.which).toBe("repository"));
    expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument();
  });

  it("says when the settings file is broken, and when nothing could be read", async () => {
    const { unmount } = renderScreen(<SettingsScreen />, { mock: { "settings.get": { ...settings, problem: "settings.json is not valid JSON" } } });
    expect(await screen.findByRole("alert")).toHaveTextContent("settings.json is not valid JSON");
    expect(within(screen.getByRole("alert")).getByRole("button", { name: "Open settings.json" })).toBeInTheDocument();
    unmount();
    renderScreen(<SettingsScreen />, {
      mock: () => {
        throw new Error("the data folder could not be read");
      },
    });
    expect(await screen.findByText("the data folder could not be read")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("says when no tool is missing and the cache is empty", async () => {
    const tidy: SettingsData = { ...settings, data: { ...settings.data, files: [], cached: [], cacheBytes: 0, cacheFiles: 0 } };
    renderScreen(<SettingsScreen />, { mock: { "settings.get": tidy, "settings.tools": { tools: [toolList.tools[0]] } } });
    expect(await screen.findByText("All 1 tools found")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear cache" })).toBeDisabled();
    expect(screen.getByText("The cache is empty")).toBeInTheDocument();
    expect(screen.getByText("MacBolt has not saved anything yet")).toBeInTheDocument();
  });

  it("shows where each central source resolves, whether it exists, and the screen that reads it", async () => {
    renderScreen(<SettingsScreen />, { mock: { "settings.get": settings } });
    const config = (await screen.findByText("Agent configuration")).closest("tr")!;
    expect(within(config).getByText("Found at ~/agent-runtime-config")).toBeInTheDocument();
    expect(within(config).getByRole("button", { name: "Show configuration" })).toBeInTheDocument();
    expect(within(config).getByRole("button", { name: "settings.json" })).toBeInTheDocument();
    const prices = screen.getByText("Model prices").closest("tr")!;
    expect(within(prices).getByText("Not found at ~/prices")).toBeInTheDocument();
    expect(within(prices).getByRole("textbox", { name: "Model prices" })).toHaveValue("~/prices");
    // The two checkouts are not read from the setting yet, so their rows say what is set, not "Found".
    const shared = screen.getByText("Shared components").closest("tr")!;
    expect(within(shared).getByText("Default ~/projects/shared-components; not read by the screens yet")).toBeInTheDocument();
    expect(within(shared).queryByText(/Found at/)).not.toBeInTheDocument();
    expect(within(shared).getByRole("button", { name: "Show component control" })).toBeInTheDocument();
    const ds = screen.getByText("Design system").closest("tr")!;
    expect(within(ds).getByText("Set to ~/ds (missing); not read by the screens yet")).toBeInTheDocument();
  });

  it("offers no GitHub page for a SHA-256 commit, which GitHub does not host", async () => {
    const sha256 = "9cdabbbe8001" + "0".repeat(43) + "fb3f72d90";
    renderScreen(<SettingsScreen />, {
      mock: { "settings.get": settings, "settings.update": { ...behind, installedCommit: sha256, head: sha256, cachedAt: "2026-12-24T20:05:00Z" } },
    });
    const installedRow = (await screen.findByText("Installed commit")).closest("tr")!;
    expect(installedRow).toHaveTextContent("9cdabbb");
    expect(within(installedRow).queryByRole("button", { name: "Open on GitHub" })).not.toBeInTheDocument();
    expect(within(screen.getByText("Checked-out commit").closest("tr")!).queryByRole("button", { name: "Open on GitHub" })).not.toBeInTheDocument();
  });

  it("offers the update when newer code exists, one fact per row, and each commit opens on the repository", async () => {
    const preview = { effect: "Opens a terminal that pulls the latest code and replaces this app.", command: "cd ~/projects/bolt/app && zsh scripts/install.sh --update", cwd: "~/projects/bolt/app", destructive: true };
    const { calls } = renderScreen(<SettingsScreen />, {
      mock: {
        "settings.get": settings,
        "settings.update": { ...behind, cachedAt: "2026-12-24T20:05:00Z" },
        "settings.runUpdate": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "The update is running in your terminal" } : { preview }),
        "settings.openDoc": { done: true, ok: true },
      },
    });
    expect(await screen.findByText("2 commits newer on origin/macbolt-2")).toBeInTheDocument();
    const installedRow = screen.getByText("Installed commit").closest("tr")!;
    expect(installedRow).toHaveTextContent("9cdabbb");
    expect(screen.getByText("Installed branch").closest("tr")).toHaveTextContent("macbolt-2");
    // The installed and checked-out commits open on the repository too, through the core's hash check.
    await userEvent.click(within(installedRow).getByRole("button", { name: "Open on GitHub" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "settings.openDoc")?.args).toEqual({ which: "commit", hash: "9cdabbb1" }));
    expect(within(screen.getByText("Checked-out commit").closest("tr")!).getByRole("button", { name: "Open on GitHub" })).toBeInTheDocument();
    expect(screen.getByText("Uncommitted changes").closest("tr")).toHaveTextContent("None");
    expect(screen.getAllByRole("button", { name: "install.json" }).length).toBeGreaterThan(0);
    expect(screen.getByText(/kept five minutes/)).toBeInTheDocument();
    // The newest commits are a table whose rows open on GitHub through the core.
    const commit = screen.getByText("Fix the thing").closest("tr")!;
    await userEvent.click(within(commit).getByRole("button", { name: "Open on GitHub" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "settings.openDoc").at(-1)?.args).toEqual({ which: "commit", hash: "abc1234" }));
    const updateCalls = () => calls.filter((c) => c.cmd === "settings.update").length;
    const before = updateCalls();
    await userEvent.click(screen.getByRole("button", { name: "Update now" }));
    // Replacing the app asks first, with the exact command.
    expect(await screen.findByText(preview.command)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Update now" }).at(-1)!);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "settings.runUpdate").length).toBe(2));
    // Starting the installer refreshes nothing here: the state on screen is old only once the app is replaced,
    // and asking again now would only re-read (and re-cache) the state before the install.
    expect(updateCalls()).toBe(before);
    // The kept copy can be put back from the same place.
    expect(screen.getByText("Previous version").closest("tr")).toHaveTextContent("1.9.0");
    expect(screen.getByRole("button", { name: "Put it back" })).toBeInTheDocument();
    // Check again asks the core to read past its five-minute cache.
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "settings.update" && c.args.refresh === true)).toBe(true));
  });

  it("says so with a way to try again when the update check fails, and keeps the rest of the page", async () => {
    const { calls } = renderScreen(<SettingsScreen />, {
      mock: (cmd) => {
        if (cmd === "settings.get") return settings;
        if (cmd === "settings.update") throw new Error("git fetch timed out after 25 seconds");
        return {};
      },
    });
    expect(await screen.findByText("git fetch timed out after 25 seconds")).toBeInTheDocument();
    expect(screen.getByText("The update check could not be read")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "12 projects" })).toBeInTheDocument();
    expect(screen.queryByText("Checking for newer code")).not.toBeInTheDocument();
    const before = calls.filter((c) => c.cmd === "settings.update").length;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "settings.update").length).toBeGreaterThan(before));
  });

  it("says when it does not know where the code lives", async () => {
    renderScreen(<SettingsScreen />, { mock: { "settings.get": settings, "settings.update": { known: false, reason: "This copy was not installed by scripts/install.sh, so MacBolt does not know where its code lives.", fix: "Install it with scripts/install.sh from the macbolt checkout." } } });
    expect(await screen.findByText(/does not know where its code lives/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Update now" })).not.toBeInTheDocument();
  });
});

describe("library datasets", () => {
  const runList: RunList = {
    available: true,
    usageFile: list.usageFile,
    runs: [
      { at: "2026-12-24T09:00:00-07:00", id: "git/status", title: "Status", category: "Git", command: "git status -sb", text: "git status -sb", project: "/Users/me/code/blog", projectName: "blog", report: "/Users/me/code/blog/docs/reports/2026-12-24-blog-status.md", danger: false },
      { at: "2026-12-23T09:00:00-07:00", id: null, title: null, category: null, command: "make it so", text: "make it so", project: null, projectName: null, report: null, danger: false },
    ],
  };
  const row = (r: object) => r as Record<string, unknown>;

  it("have unique ids in the domain's name, a name field each, and a list screen", () => {
    const ids = datasets.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of datasets) {
      expect(d.id.startsWith("library.")).toBe(true);
      expect(d.domain).toBe("library");
      expect(d.fields.some((f) => f.key === d.nameField)).toBe(true);
      expect(d.listTo.startsWith("/")).toBe(true);
      if (d.dateField) expect(d.fields.some((f) => f.key === d.dateField && f.kind === "date")).toBe(true);
      if (d.projectField) expect(d.fields.some((f) => f.key === d.projectField)).toBe(true);
    }
  });

  it("pull their rows from answers shaped like the core's, and lead each row to its screen", () => {
    const by = Object.fromEntries(datasets.map((d) => [d.id, d]));
    expect(by["library.commands"].rows(list)).toHaveLength(5);
    expect(by["library.commands"].detailTo!(row(status))).toBe("/commands/git%2Fstatus");
    expect(by["library.commands"].tone!(row(discard))).toBe("stop");
    expect(by["library.commands"].tone!(row(unsafe))).toBe("warn");
    expect(by["library.categories"].rows(list).map((r) => by["library.categories"].detailTo!(r))).toEqual(["/commands?category=Git", "/commands?category=Dev"]);
    const runs = by["library.runs"].rows(runList) as unknown as AnyRun[];
    expect(runs).toHaveLength(2);
    expect(by["library.runs"].detailTo!(row(runs[0]))).toBe("/commands/git%2Fstatus");
    expect(by["library.runs"].detailTo!(row(runs[1]))).toBeUndefined();
    expect(by["library.runs"].dateField).toBe("at");
    expect(by["library.roots"].rows(settings)).toHaveLength(2);
    expect(by["library.roots"].detailTo!(row(settings.roots[0]))).toBe("/projects?root=~%2Fcode");
    expect(by["library.roots"].tone!(row(settings.roots[1]))).toBe("warn");
    expect(by["library.sources"].rows(settings)).toHaveLength(4);
    // A run whose command is gone still has a name: what ran.
    expect(by["library.runs"].nameField).toBe("text");
    expect(by["library.runs"].rowKey(row(runs[0]))).not.toBe(by["library.runs"].rowKey(row({ ...runs[0], project: "/Users/me/code/shop" })));
    expect(by["library.tools"].rows(toolList)).toHaveLength(2);
    expect(by["library.dataFiles"].rows(settings)).toHaveLength(2);
    expect(by["library.terminals"].rows(settings)).toHaveLength(2);
    expect(by["library.editors"].rows(settings)).toHaveLength(1);
    expect(by["library.otherKeys"].rows(settings)).toHaveLength(1);
    expect(by["library.newestCommits"].rows(behind)).toHaveLength(1);
    expect(by["library.newestCommits"].rows({ known: false })).toHaveLength(0);
  });

  it("name fields that exist on the rows", () => {
    const sample: Record<string, object> = {
      "library.commands": status,
      "library.categories": list.categories[0],
      "library.runs": runList.runs[0],
      "library.roots": settings.roots[0],
      "library.sources": settings.sources[0],
      "library.tools": toolList.tools[0],
      "library.dataFiles": settings.data.files[0],
      "library.terminals": settings.terminals[0],
      "library.editors": settings.editors[0],
      "library.otherKeys": settings.other[0],
      "library.newestCommits": behind.newest![0],
    };
    for (const d of datasets) {
      const sampleRow = sample[d.id];
      expect(sampleRow, d.id).toBeDefined();
      for (const f of d.fields) expect(f.key.split(".")[0] in sampleRow, `${d.id}.${f.key}`).toBe(true);
    }
  });
});
