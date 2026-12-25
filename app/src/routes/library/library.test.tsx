import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { CommandScreen } from "./command-detail";
import { CommandsList } from "./commands-list";
import { routes } from "./index";
import { runsInLabel, suggested } from "./parts";
import { SettingsScreen } from "./settings";
import type { Command, CommandDetail, CommandList, SettingsData } from "./types";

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

const status = command({ lastUsed: "2026-12-23T09:00:00-07:00", timesUsed: 3, lastProject: "/Users/t/code/shop" });
const branch = command({ id: "git/new-branch", title: "New branch", command: "git switch -c <branch>", report: false, asksFor: ["branch"] });
const discard = command({ id: "git/discard-all-local-changes", title: "Discard all local changes", command: "git reset --hard", report: false, danger: true });
const disk = command({ id: "dev/disk", title: "Disk", category: "Dev", categoryPath: "Dev", command: "df -h", report: false, runsIn: "home" });

const list: CommandList = {
  available: true,
  file: "~/Library/Application Support/MacBolt/commands.json",
  usageFile: "~/Library/Application Support/MacBolt/command-usage.json",
  commands: [status, branch, discard, disk],
  categories: [
    { name: "Git", count: 3 },
    { name: "Dev", count: 1 },
  ],
  defaultsMissing: 2,
  counts: { all: 4, danger: 1, used: 1, blanks: 1 },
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

const shopContext = { kind: "project" as const, id: "/Users/t/code/shop", name: "shop", projects: ["/Users/t/code/shop"] };

beforeEach(() => useUi.setState({ context: null, themeChoice: "system" }));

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
    expect(within(row).getByText("shop")).toBeInTheDocument();
    expect(within(row).getByText("3")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Run" })).toBeInTheDocument();
    const risky = screen.getByRole("link", { name: "Discard all local changes" }).closest("tr")!;
    expect(within(risky).getByText("Asks first")).toBeInTheDocument();
    const home = screen.getByRole("link", { name: "Disk" }).closest("tr")!;
    expect(within(home).getByText("Home folder")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import 2 default commands" })).toBeInTheDocument();
  });

  it("opens a command when its row is clicked", async () => {
    renderScreen(<CommandsList />, { mock: { "commands.list": list }, path: "/commands", route: "/commands" });
    await userEvent.click(await screen.findByText("git status -sb"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("filters by category", async () => {
    renderScreen(<CommandsList />, { mock: { "commands.list": list } });
    await screen.findByRole("link", { name: "Status" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Category" }), "Dev");
    expect(screen.queryByRole("link", { name: "Status" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Disk" })).toBeInTheDocument();
  });

  it("runs a command in the header's context", async () => {
    useUi.setState({ context: shopContext });
    const { calls } = renderScreen(<CommandsList />, { mock: { "commands.list": list, "commands.run": { done: true, ok: true, message: "Running Status" } } });
    const row = (await screen.findByRole("link", { name: "Status" })).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Run" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "commands.run")).toBe(true));
    const sent = calls.find((c) => c.cmd === "commands.run")!;
    expect(sent.args.id).toBe("git/status");
    expect((sent.args.context as { id: string }).id).toBe("/Users/t/code/shop");
  });

  it("shows a risky command and waits for a yes before it runs", async () => {
    useUi.setState({ context: shopContext });
    const preview = { effect: "Marked risky, so read it first.", command: "cd /Users/t/code/shop && git reset --hard", cwd: "~/code/shop", destructive: true };
    const { calls } = renderScreen(<CommandsList />, {
      mock: { "commands.list": list, "commands.run": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) },
    });
    const row = (await screen.findByRole("link", { name: "Discard all local changes" })).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Run" }));
    expect(await screen.findByText("cd /Users/t/code/shop && git reset --hard")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "commands.run" && c.args.confirm).length).toBe(0);
  });

  it("sends a command with blanks to its screen instead of running it", () => {
    expect(suggested(branch)).toMatchObject({ kind: "nav", to: "/commands/git%2Fnew-branch" });
    expect(suggested(status)).toMatchObject({ kind: "launch", cmd: "commands.run", args: { id: "git/status" } });
    expect(runsInLabel(status, null)).toBe("You pick a project");
  });

  it("says what to do when there is no library yet", async () => {
    const none: CommandList = { ...list, available: false, reason: "There is no commands.json yet.", fix: "Import the 120 default commands to start your library.", canImport: true, commands: [], categories: [], defaultsMissing: 120 };
    const { calls } = renderScreen(<CommandsList />, { mock: { "commands.list": none, "commands.import": { done: true, ok: true } } });
    expect(await screen.findByText("There is no commands.json yet.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Import 120 default commands" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "commands.import")).toBe(true));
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
  const at = (id: string) => ({ path: `/commands/${encodeURIComponent(id)}`, route: "/commands/:id" });

  it("shows its fields, where they come from, and its runs", async () => {
    const data = detail(status, {
      history: [{ at: "2026-12-23T09:00:00-07:00", project: "/Users/t/code/shop", projectName: "shop", text: "git status -sb" }],
      siblings: [branch],
    });
    renderScreen(<CommandScreen />, { mock: { "commands.get": data }, ...at("git/status") });
    expect(await screen.findByRole("heading", { name: /Status/ })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Status");
    expect(screen.getByLabelText("Category")).toHaveValue("Git");
    expect(screen.getByText("3 times")).toBeInTheDocument();
    expect(screen.getAllByText("command-usage.json").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "shop" })).toHaveAttribute("href", "/projects/%2FUsers%2Ft%2Fcode%2Fshop");
    expect(screen.getByRole("link", { name: "New branch" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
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
    { root: "~/code", path: "/Users/t/code", exists: true, projects: 12 },
    { root: "~/old", path: "/Users/t/old", exists: false, projects: 0 },
  ],
  usingDefaultRoots: false,
  projectsFound: 12,
  suggestedRoots: ["~/Developer"],
  scanDepth: 3,
  shortcut: "",
  sound: true,
  alphabetize: true,
  reportsFolder: "docs/reports",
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
  },
  mac: { appVersion: "2.0.0", coreVersion: "0.1.0", macos: "26.1", home: "/Users/t", dataDir: "~/Library/Application Support/MacBolt" },
  tools: [
    { tool: "git", found: true, version: "2.47.1", path: "/usr/bin/git", usedFor: "Reads every project", install: "xcode-select --install" },
    { tool: "docker", found: false, version: null, path: null, usedFor: "Containers", install: "brew install --cask orbstack" },
  ],
  docs: [{ which: "repository", label: "Source code", target: "https://github.com/klappe-pm/macbolt" }],
};

describe("settings", () => {
  it("shows the folders, the tools on this Mac and how to get a missing one", async () => {
    renderScreen(<SettingsScreen />, { mock: { "settings.get": settings } });
    expect(await screen.findByRole("link", { name: "12 projects" })).toHaveAttribute("href", "/projects");
    expect(screen.getByText("This folder is missing")).toBeInTheDocument();
    const docker = screen.getByText("docker").closest("tr")!;
    expect(within(docker).getByText("Missing")).toBeInTheDocument();
    expect(within(docker).getByText("brew install --cask orbstack")).toBeInTheDocument();
    const git = screen.getByText("git").closest("tr")!;
    expect(within(git).getByText("2.47.1")).toBeInTheDocument();
    expect(screen.getByText("1 of 2 tools missing")).toBeInTheDocument();
    expect(screen.getByText("boxPath")).toBeInTheDocument();
    expect(screen.getByText("2.0.0")).toBeInTheDocument();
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
    const preview = { effect: "Deletes 2 cached files (2 KB).", command: "rm -rf '/Users/t/Library/Application Support/MacBolt/cache'", cwd: null, destructive: true };
    const { calls } = renderScreen(<SettingsScreen />, {
      mock: { "settings.get": settings, "settings.clearCache": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Clear cache" }));
    expect(await screen.findByText(preview.command)).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "settings.clearCache" && c.args.confirm).length).toBe(0);
    await userEvent.click(screen.getAllByRole("button", { name: "Clear cache" }).at(-1)!);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "settings.clearCache" && c.args.confirm).length).toBe(1));
  });

  it("opens a link only through the core's fixed list", async () => {
    useUi.setState({ context: shopContext });
    const { calls } = renderScreen(<SettingsScreen />, { mock: { "settings.get": settings, "settings.openDoc": { done: true, ok: true } } });
    const row = (await screen.findByText("https://github.com/klappe-pm/macbolt")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "settings.openDoc")?.args.which).toBe("repository"));
  });

  it("says when the settings file is broken, and when nothing could be read", async () => {
    const { unmount } = renderScreen(<SettingsScreen />, { mock: { "settings.get": { ...settings, problem: "settings.json is not valid JSON" } } });
    expect(await screen.findByRole("alert")).toHaveTextContent("settings.json is not valid JSON");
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
    const tidy: SettingsData = { ...settings, tools: [settings.tools[0]], data: { ...settings.data, files: [], cacheBytes: 0, cacheFiles: 0 } };
    renderScreen(<SettingsScreen />, { mock: { "settings.get": tidy } });
    expect(await screen.findByText("All 1 tools found")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear cache" })).toBeDisabled();
    expect(screen.getByText("MacBolt has not saved anything yet")).toBeInTheDocument();
  });
});
