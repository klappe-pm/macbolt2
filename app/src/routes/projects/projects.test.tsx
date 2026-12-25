import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { fmt } from "@/components/bolt";
import { renderScreen } from "@/test/render";
import { allDatasets, datasets, forProject } from "./datasets";
import { ProjectScreen, localDay } from "./detail";
import { ProjectsList } from "./list";
import { routes, datasets as exported } from "./index";
import { isPathSource } from "./source";
import { suggested } from "./suggest";
import type { Project, ProjectDetail, ProjectList } from "./types";

/** One row shaped exactly like `projects.list` answers. Test data, not shown anywhere in the app. */
function project(over: Partial<Project> = {}): Project {
  const id = over.id ?? "/Users/me/code/shop";
  return {
    id,
    project: id,
    name: id.split("/").pop()!,
    projectName: "Shop",
    path: id.replace("/Users/me", "~"),
    worktree: false,
    branch: "main",
    detached: false,
    upstream: "origin/main",
    dirty: 0,
    conflicts: 0,
    unpushed: 0,
    behind: 0,
    lastCommit: { sha: "0a1b2c3d4e5f", at: "2026-12-20T10:00:00-08:00", subject: "cart: keep items after sign in", author: "T" },
    lastCommitAt: "2026-12-20T10:00:00-08:00",
    remoteUrl: "https://github.com/t/shop.git",
    remoteWeb: "https://github.com/t/shop",
    github: "t/shop",
    packageManager: "pnpm",
    canRun: 4,
    devScript: { id: "pnpm:dev", name: "dev", command: "pnpm run dev" },
    running: [],
    isRunning: false,
    inRegistry: true,
    registryId: "shop",
    state: "active",
    recordStatus: "active",
    tier: "normal",
    sandbox: "inherit",
    sandboxEffective: "off",
    sandboxSource: "~/agent-runtime-config/permissions.json",
    sandboxGlobal: "off",
    runtimes: ["claude", "codex"],
    priority: "p0",
    priorityExplicit: false,
    prioritySource: "~/agent-runtime-config/workbench/control-plane/data/priorities.json",
    fixedPort: 3330,
    url: "http://127.0.0.1:3330/",
    repository: "t/shop",
    ...over,
  };
}

const unregistered = {
  inRegistry: false,
  registryId: null,
  state: null,
  recordStatus: null,
  tier: null,
  sandbox: null,
  sandboxEffective: null,
  sandboxSource: null,
  sandboxGlobal: null,
  runtimes: null,
  priority: null,
  priorityExplicit: null,
  prioritySource: null,
  fixedPort: null,
  url: null,
  repository: null,
} satisfies Partial<Project>;

const shop = project();
const blog = project({ id: "/Users/me/code/blog", projectName: "Blog", unpushed: 2, devScript: null, canRun: 0, registryId: "blog", state: "inactive" });
const notes = project({ id: "/Users/me/code/notes", projectName: "notes", dirty: 3, ...unregistered });
const listener = (pid: number, port: number, exposed = false) => ({ pid, command: "node", port, addresses: [exposed ? "*" : "127.0.0.1"], directory: shop.id, exposed, url: `http://localhost:${port}/` });

function listOf(projects: Project[], over: Partial<ProjectList> = {}): ProjectList {
  const count = (s: string) => projects.filter((p) => p.state === s).length;
  return {
    projects,
    counts: { all: projects.length, active: count("active"), inactive: count("inactive"), archived: count("archived"), unregistered: projects.filter((p) => !p.inRegistry).length },
    notOnThisMac: [],
    registry: { available: true, root: "~/agent-runtime-config", revision: 12, problems: [] },
    ...over,
  };
}

function detailOf(p: Project, over: Partial<ProjectDetail> = {}): ProjectDetail {
  return {
    project: p,
    details: [
      { field: "Folder", value: p.path, source: "git project found in your code folders" },
      {
        field: "State",
        value: "active",
        source: "~/agent-runtime-config/projects/registry.json",
        edit: { field: "state", value: "active", options: [{ value: "active", label: "Active" }, { value: "inactive", label: "Inactive" }, { value: "archived", label: "Archived" }] },
      },
      {
        field: "Sandbox",
        value: "inherit",
        source: "~/agent-runtime-config/projects/roots/shop/project.md",
        edit: { field: "sandbox", value: "inherit", options: [{ value: "inherit", label: "Inherit (off)" }, { value: "on", label: "On" }, { value: "off", label: "Off" }] },
      },
      { field: "Sandbox in effect", value: "off", source: "~/agent-runtime-config/permissions.json" },
    ],
    git: [
      { field: "Branch", value: "main", source: "git status" },
      { field: "Changed files", value: 0, source: "git status" },
      { field: "Last commit", value: "cart: keep items after sign in", at: "2026-12-20T10:00:00-08:00", sha: "0a1b2c3d4e5f", author: "T", detail: "0a1b2c3d4e5f · T", source: "git log -1" },
    ],
    scripts: [
      { id: "pnpm:dev", name: "dev", command: "pnpm run dev", source: "pnpm", file: "package.json", runs: "vite", dev: true, risky: false },
      { id: "pnpm:build", name: "build", command: "pnpm run build", source: "pnpm", file: "package.json", runs: "vite build", dev: false, risky: false },
      { id: "pnpm:deploy", name: "deploy", command: "pnpm run deploy", source: "pnpm", file: "package.json", runs: "vercel --prod", dev: false, risky: true },
    ],
    running: [],
    launch: [
      { field: "Dev script", value: "pnpm run dev", source: "~/code/shop/package.json" },
      { field: "Terminal", value: "Ghostty", source: "MacBolt settings" },
      { field: "Editor", value: null, source: "MacBolt settings" },
    ],
    agentFiles: [
      { id: "Project:Instructions:CLAUDE.md:CLAUDE.md", kind: "Instructions", name: "CLAUDE.md", path: "CLAUDE.md", source: "~/code/shop/CLAUDE.md", changed: "2026-12-01T11:00:34-07:00", scope: "Project" },
      { id: "Workbench source:Project record:projects/roots/shop/project.md:project.md", kind: "Project record", name: "project.md", path: "projects/roots/shop/project.md", source: "~/agent-runtime-config/projects/roots/shop/project.md", changed: "2026-12-01T11:00:34-07:00", scope: "Workbench source" },
    ],
    connected: [
      { service: "Vercel", value: "shop-site", detail: "project prj_1", source: "~/code/shop/.vercel/project.json", to: "/vercel/prj_1" },
      { service: "GitHub Actions", value: "2 workflows", detail: null, source: "~/code/shop/.github/workflows", to: null },
    ],
    commitsByDay: [
      { day: "2026-12-19", commits: 0, merges: 0 },
      { day: "2026-12-20", commits: 3, merges: 1 },
    ],
    commitsInWindow: 3,
    activityDays: 60,
    recentCommits: [{ sha: "0a1b2c3d4e5f", at: "2026-12-20T10:00:00-08:00", subject: "cart: keep items after sign in", author: "T" }],
    contributors: [{ name: "T", commits: 41, last: "2026-12-20T10:00:00-08:00" }],
    editors: ["Visual Studio Code"],
    terminal: "Ghostty",
    registry: { available: true, root: "~/agent-runtime-config", revision: 12, problems: [] },
    ...over,
  };
}

const context = { kind: "project" as const, id: shop.id, name: "shop", projects: [shop.id] };
const enc = encodeURIComponent;

beforeEach(() => useUi.setState({ context: null, filterToContext: false }));

describe("suggested action", () => {
  it("follows the order: push, review, open, start dev, terminal", () => {
    expect(suggested(project({ unpushed: 2, dirty: 5 }))).toMatchObject({ label: "Push", kind: "nav", to: `/repos/${enc(shop.id)}` });
    expect(suggested(project({ dirty: 5, isRunning: true }))).toMatchObject({ label: "Review changes", kind: "nav" });
    expect(suggested(project({ isRunning: true }))).toMatchObject({ label: "Open", kind: "launch", cmd: "projects.open", args: { id: shop.id, target: "web" } });
    expect(suggested(shop)).toMatchObject({ label: "Start dev", kind: "launch", cmd: "projects.run", args: { id: shop.id, script: "pnpm:dev" } });
    expect(suggested(project({ devScript: null }))).toMatchObject({ label: "Open terminal", kind: "launch", args: { target: "terminal" } });
  });
});

describe("datasets", () => {
  const sampleList = listOf([shop, project({ id: "/Users/me/code/live", isRunning: true, running: [listener(9, 3330), listener(10, 5173, true)] })], {
    notOnThisMac: [{ registryId: "maps", name: "Maps", state: "active", repository: "t/maps", path: "~/code/maps", tier: "normal", source: "~/agent-runtime-config/projects/registry.json" }],
  });
  const sampleDetail = detailOf(shop);
  const all = allDatasets(shop.id);

  it("are exported beside the routes, with unique ids and a name field among the fields", () => {
    expect(exported).toBe(datasets);
    expect(datasets.map((d) => d.id)).toEqual(["projects.projects", "projects.listeners", "projects.notOnThisMac"]);
    const ids = all.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of all) {
      expect(d.domain, d.id).toBe("projects");
      expect(d.fields.map((f) => f.key), d.id).toContain(d.nameField);
      expect(d.about.length, d.id).toBeGreaterThan(20);
      if (d.dateField) expect(d.fields.map((f) => f.key), d.id).toContain(d.dateField);
      if (d.projectField) expect(d.fields.some((f) => f.key === d.projectField) || d.projectField === "project", d.id).toBe(true);
    }
  });

  it("pull their rows out of answers shaped like the Rust", () => {
    const by = (id: string) => all.find((d) => d.id === id)!;
    expect(by("projects.projects").rows(sampleList)).toHaveLength(2);
    expect(by("projects.projects").detailTo!(shop as never)).toBe(`/projects/${enc(shop.id)}`);
    expect(by("projects.projects").tone!(project({ unpushed: 1 }) as never)).toBe("act");
    expect(by("projects.projects").tone!(project({ state: "archived" }) as never)).toBe("warn");
    const listeners = by("projects.listeners").rows(sampleList);
    expect(listeners.map((l) => [l.port, l.project])).toEqual([
      [3330, "/Users/me/code/live"],
      [5173, "/Users/me/code/live"],
    ]);
    expect(by("projects.listeners").detailTo!(listeners[1])).toBe("/running/10");
    expect(by("projects.listeners").tone!(listeners[1])).toBe("warn");
    expect(by("projects.notOnThisMac").rows(sampleList).map((r) => r.name)).toEqual(["Maps"]);
    // Nothing from projects.list is read off a projects.get answer, and the other way round.
    expect(by("projects.projects").rows(sampleDetail)).toEqual([]);
    // projects.commits reads its own command; every other table of the record reads projects.get.
    for (const d of forProject(shop.id).filter((x) => x.id !== "projects.commits")) {
      expect(d.args, d.id).toEqual({ id: shop.id });
      expect(d.cmd, d.id).toBe("projects.get");
      expect(d.rows(sampleDetail).length, d.id).toBeGreaterThan(0);
      expect(d.rows(sampleList), d.id).toEqual([]);
    }
    // Both land on the commits section: the chart and the people sit in the side column.
    expect(by("projects.commitsByDay").detailTo!({ day: "2026-12-20", commits: 3, merges: 1 })).toBe(`/projects/${enc(shop.id)}?day=2026-12-20#recent-commits`);
    expect(by("projects.contributors").detailTo!({ name: "T", commits: 41, last: "" })).toBe(`/projects/${enc(shop.id)}?author=T#recent-commits`);
    expect(by("projects.connected").detailTo!(sampleDetail.connected[0] as never)).toBe("/vercel/prj_1");
    expect(by("projects.connected").detailTo!(sampleDetail.connected[1] as never)).toBeUndefined();
    // A recent commit opens on its repository's screen, as projects.commits does.
    expect(by("projects.recentCommits").detailTo!({ sha: "abc123", at: "", subject: "s", author: "T" } as never)).toBe(`/repos/${enc(shop.id)}?commit=abc123`);
    // A Workbench-source file has its Configuration record; a file of the project itself has none.
    const file = { id: "1", kind: "Skills", name: "x", path: "skills/x/SKILL.md", source: "", changed: null };
    expect(by("projects.agentFiles").detailTo!({ ...file, scope: "Workbench source" } as never)).toBe(`/config/item/file/${enc("skills/x/SKILL.md")}`);
    expect(by("projects.agentFiles").detailTo!({ ...file, scope: "Project" } as never)).toBeUndefined();
  });

  it("tell a path source from a command", () => {
    expect(isPathSource("~/agent-runtime-config/projects/registry.json")).toBe(true);
    expect(isPathSource("/Users/me/code/shop/package.json")).toBe(true);
    expect(isPathSource("git status")).toBe(false);
    expect(isPathSource("MacBolt settings")).toBe(false);
    expect(isPathSource(null)).toBe(false);
    expect(localDay("2026-12-20T10:00:00-08:00")).toMatch(/^2026-12-(19|20|21)$/);
    expect(localDay("nope")).toBeNull();
  });
});

const second = project({ id: "/Users/me/code/shop-two", worktree: true, worktreeOf: "/Users/me/code/shop", inRegistry: false, state: null });

describe("projects list", () => {
  it("exports the two routes the sidebar and the rows use", () => {
    expect(routes.map((r) => r.path)).toEqual(["/projects", "/projects/:id"]);
  });

  it("starts on every project, worktrees apart, and shows each with its next action", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([{ ...shop, priorityExplicit: true }, blog, notes, second]) }, path: "/projects", route: "/projects" });
    expect(await screen.findByRole("link", { name: "shop" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "blog" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "shop-two" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start dev shop" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^All3/ })).toHaveAttribute("aria-current", "page");
    for (const header of ["Project", "Suggested", "State", "Branch", "Changed", "Unpushed", "Last commit", "Can run", "Tier", "Sandbox", "Sandbox set by", "Runtimes", "Priority", "Remote", "Folder"])
      expect(screen.getByRole("columnheader", { name: header })).toBeInTheDocument();
    // One value per cell: the sandbox and where it was set are two columns.
    expect(screen.getAllByText("inherited").length).toBeGreaterThan(0);
    expect(screen.queryByText(/\(inherited\)/)).not.toBeInTheDocument();
    // The counts in the sentence open the rows behind them.
    expect(screen.getByRole("link", { name: "1 to push" })).toHaveAttribute("href", "/projects?show=push");
    expect(screen.getByRole("link", { name: "0 running" })).toHaveAttribute("href", "/projects?show=running");
    // And a count on a row opens the files or commits behind it on the repository screen.
    expect(screen.getByRole("link", { name: "2" })).toHaveAttribute("href", `/repos/${enc(blog.id)}`);
    expect(screen.getByRole("link", { name: "3" })).toHaveAttribute("href", `/repos/${enc(notes.id)}`);
    expect(screen.getAllByRole("link", { name: "4" })[0]).toHaveAttribute("href", `/projects/${enc(shop.id)}#can-run`);
  });

  it("narrows a tab to what needs a push, from the address", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop, blog, notes]) }, path: "/projects?show=push", route: "/projects" });
    expect(await screen.findByRole("link", { name: "blog" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "shop" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Show all" })).toHaveAttribute("href", "/projects");
    // The tabs keep the cut, so switching state keeps showing only what needs a push.
    expect(screen.getByRole("link", { name: /^Inactive\d/ })).toHaveAttribute("href", "/projects?state=inactive&show=push");
  });

  it("filters by state and by not being in the registry", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop, blog, notes]) }, path: "/projects", route: "/projects" });
    await screen.findByRole("link", { name: "shop" });
    await userEvent.click(screen.getByRole("link", { name: /^Inactive\d/ }));
    expect(screen.getByRole("link", { name: "blog" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Push blog" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "shop" })).not.toBeInTheDocument();
    // The state column says the same on every row of a state's tab, so it is left out there only.
    expect(screen.queryByRole("columnheader", { name: "State" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: /^Not in registry\d/ }));
    expect(screen.getByRole("link", { name: "notes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review changes notes" })).toBeInTheDocument();
    // A state with no projects gets no tab.
    expect(screen.queryByRole("link", { name: /^Archived\d/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: /^All\d/ }));
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(expect.arrayContaining(["shop", "blog", "notes"]));
  });

  it("lists linked worktrees apart, each with the project it belongs to", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop, { ...second, inRegistry: true, state: "inactive" }]) }, path: "/projects?state=worktrees", route: "/projects" });
    expect(await screen.findByRole("link", { name: "shop-two" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "shop" })).toHaveAttribute("href", "/projects/%2FUsers%2Fme%2Fcode%2Fshop");
    // A second checkout can differ in state from the main one, so the column stays on this tab.
    expect(screen.getByRole("columnheader", { name: "State" })).toBeInTheDocument();
  });

  it("a project name leads to its detail screen", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop]) }, path: "/projects", route: "/projects" });
    await userEvent.click(await screen.findByRole("link", { name: "shop" }));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("Push goes to the repository screen without calling anything", async () => {
    const { calls } = renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([blog]) }, path: "/projects?state=all", route: "/projects" });
    await userEvent.click(await screen.findByRole("button", { name: "Push blog" }));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
    expect(calls.every((c) => c.cmd.endsWith(".list"))).toBe(true);
  });

  it("Start dev runs the project's own dev script in the current context", async () => {
    useUi.setState({ context });
    const preview = { effect: "Opens Ghostty in ~/code/shop and runs: pnpm run dev", command: "cd /Users/me/code/shop && pnpm run dev", cwd: "~/code/shop", destructive: false };
    const { calls } = renderScreen(<ProjectsList />, {
      mock: { "projects.list": listOf([shop]), "projects.run": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Started dev in shop" } : { preview }) },
      path: "/projects",
      route: "/projects",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Start dev shop" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "projects.run" && c.args.confirm).length).toBe(1));
    const sent = calls.find((c) => c.cmd === "projects.run")!;
    expect(sent.args).toMatchObject({ id: shop.id, script: "pnpm:dev" });
    expect((sent.args.context as { id: string }).id).toBe(shop.id);
  });

  it("a launch from a row runs in that row's project when no context is set", async () => {
    const { calls } = renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop]), "projects.run": { done: true, ok: true } }, path: "/projects", route: "/projects" });
    await userEvent.click(await screen.findByRole("button", { name: "Start dev shop" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "projects.run")).toBe(true));
    expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument();
    expect((calls.find((c) => c.cmd === "projects.run")!.args.context as { id: string }).id).toBe(shop.id);
  });

  it("marks what is running, one port per cell, and lists registered projects that have no folder here", async () => {
    const live = project({ isRunning: true, running: [listener(9, 3330), listener(10, 5173)] });
    const away = { registryId: "maps", name: "Maps", state: "active", repository: "t/maps", path: "~/code/maps", tier: "normal", source: "~/agent-runtime-config/projects/registry.json" };
    const { calls } = renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([live], { notOnThisMac: [away] }), "inspect.open": { done: true, ok: true } }, path: "/projects", route: "/projects" });
    expect(await screen.findByRole("link", { name: ":3330" })).toHaveAttribute("href", "/running/9");
    expect(screen.getByRole("link", { name: "+1" })).toHaveAttribute("href", `/projects/${enc(shop.id)}#running`);
    expect(screen.queryByText(":5173")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open shop" })).toBeInTheDocument();
    // The registry file that governs state opens from here.
    await userEvent.click(screen.getByRole("button", { name: "~/agent-runtime-config/projects/registry.json" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "inspect.open")).toBe(true));
    expect(calls.find((c) => c.cmd === "inspect.open")!.args).toMatchObject({ path: "~/agent-runtime-config/projects/registry.json" });
    await userEvent.click(screen.getByRole("link", { name: /^Not on this Mac\d/ }));
    expect(screen.getByText("Maps")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open on GitHub Maps" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "~/agent-runtime-config/projects/registry.json" })).toBeInTheDocument();
  });

  it("says so when there are no projects, and when no code folder is set at all", async () => {
    const first = renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([]) }, path: "/projects", route: "/projects" });
    expect(await screen.findByText("No git projects were found")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose code folders" })).toBeInTheDocument();
    first.unmount();
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([], { available: false, reason: "No project folder is set", fix: "Add one in Settings" }) }, path: "/projects", route: "/projects" });
    expect(await screen.findByText("No project folder is set")).toBeInTheDocument();
    expect(screen.getByText("Add one in Settings")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose code folders" })).toBeInTheDocument();
  });

  it("names what is empty on each view", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([second, shop]) }, path: "/projects?state=archived", route: "/projects" });
    expect(await screen.findByText("No archived projects")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all projects" }));
    expect(screen.getByRole("link", { name: "shop" })).toBeInTheDocument();
  });

  it("still lists every project when the Workbench registry is not on this Mac", async () => {
    const registry = { available: false, reason: "No Workbench project registry was found on this Mac.", fix: "Clone agent-runtime-config to ~/agent-runtime-config." };
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([notes], { registry }) }, path: "/projects", route: "/projects" });
    expect(await screen.findByRole("link", { name: "notes" })).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("No Workbench project registry was found on this Mac.");
    expect(screen.getByRole("link", { name: /^All\d/ })).toHaveAttribute("aria-current", "page");
  });

  it("shows the error and a retry when the list cannot be read", async () => {
    renderScreen(<ProjectsList />, {
      mock: (cmd: string) => {
        if (cmd === "projects.list") throw new Error("git is not installed");
        return {};
      },
      path: "/projects",
      route: "/projects",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("git is not installed");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("project detail", () => {
  const path = `/projects/${enc(shop.id)}`;

  it("asks for the project by its full path and shows its fields with their sources", async () => {
    const listed = { available: true, files: [{ id: "/Users/me/code/shop/CLAUDE.md" }] };
    const { calls } = renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(shop), "config.agentFiles": listed }, path, route: "/projects/:id" });
    expect(await screen.findByRole("heading", { name: "Shop" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "projects.get")!.args).toEqual({ id: shop.id });
    expect(screen.getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/projects");
    expect(screen.getByRole("combobox", { name: "State" })).toHaveValue("active");
    for (const title of ["Details", "Can run", "Running now", "Git", "Commits by day, last 60 days", "Recent commits", "Contributors", "Launch settings", "How the sandbox is decided", "Agent runtime here", "Connected"])
      expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sessions here" })).toBeInTheDocument();
    // A file kept in the Workbench source has a record, and so has a registered project's instruction file
    // (Configuration knows it by its full path). The file column opens the file itself.
    expect(screen.getByRole("link", { name: "project.md" })).toHaveAttribute("href", `/config/item/file/${enc("projects/roots/shop/project.md")}`);
    expect(await screen.findByRole("link", { name: "CLAUDE.md" })).toHaveAttribute("href", `/config/item/agentfile/${enc("/Users/me/code/shop/CLAUDE.md")}`);
    expect(screen.getByRole("button", { name: "~/code/shop/CLAUDE.md" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Instructions" })).toHaveAttribute("href", "/config/agents");
    expect(screen.getByRole("link", { name: "Vercel" })).toHaveAttribute("href", "/vercel/prj_1");
    expect(screen.queryByRole("link", { name: "GitHub Actions" })).not.toBeInTheDocument();
    expect(screen.getByText("Nothing of this project is running")).toBeInTheDocument();
    for (const name of ["Terminal", "Editor", "Finder", "GitHub", "Repository", "Pull requests"]) expect(screen.getByRole("button", { name })).toBeEnabled();
    // A risky script says so in words, not only in the colour of its button.
    expect(screen.getByRole("columnheader", { name: "Asks first" })).toBeInTheDocument();
    expect(screen.getByText("Risky")).toBeInTheDocument();
    // A blank launch setting keeps its row and its next step; each button says which setting it is for.
    expect(screen.getByRole("button", { name: "Choose editor" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change terminal" })).toBeInTheDocument();
  });

  it("opens a field's source file in the editor through the core's check", async () => {
    const { calls } = renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(shop), "inspect.open": { done: true, ok: true } }, path, route: "/projects/:id" });
    await userEvent.click(await screen.findByRole("button", { name: "~/agent-runtime-config/projects/registry.json" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "inspect.open")).toBe(true));
    expect(calls.find((c) => c.cmd === "inspect.open")!.args).toMatchObject({ path: "~/agent-runtime-config/projects/registry.json" });
    // A command is its own source and stays as text.
    expect(screen.getAllByText("git status").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "git status" })).not.toBeInTheDocument();
  });

  it("shows a commit as four values and opens its page from the id", async () => {
    const { calls } = renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(shop), "projects.open": { done: true, ok: true } }, path, route: "/projects/:id" });
    await screen.findByRole("heading", { name: "Shop" });
    for (const field of ["Last commit", "Committed", "Commit id", "Author"]) expect(screen.getByRole("rowheader", { name: field })).toBeInTheDocument();
    expect(screen.queryByText(/0a1b2c3d4e5f · T/)).not.toBeInTheDocument();
    // In the Git table and in Recent commits.
    const ids = screen.getAllByRole("button", { name: "0a1b2c3d4e5f" });
    expect(ids).toHaveLength(2);
    await userEvent.click(ids[1]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "projects.open")).toBe(true));
    expect(calls.find((c) => c.cmd === "projects.open")!.args).toMatchObject({ id: shop.id, target: "commit", sha: "0a1b2c3d4e5f" });
    // The author and the day lead to the commits behind them.
    expect(screen.getAllByRole("link", { name: "T" })[0]).toHaveAttribute("href", `${path}?author=T#recent-commits`);
    expect(screen.getByRole("link", { name: "41" })).toHaveAttribute("href", `${path}?author=T#recent-commits`);
    const at = "2026-12-20T10:00:00-08:00";
    expect(screen.getByRole("link", { name: fmt.dateTime(at) })).toHaveAttribute("href", `${path}?day=${localDay(at)}#recent-commits`);
  });

  it("a day or a person in the address shows the commits behind the count", async () => {
    const answer = { project: shop.id, day: "2026-12-20", author: null, cap: 200, truncated: false, commits: [{ sha: "bbbbbbbbbbbb", at: "2026-12-20T15:00:00-08:00", subject: "on a branch", author: "T" }] };
    const { calls } = renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(shop), "projects.commits": answer }, path: `${path}?day=2026-12-20`, route: "/projects/:id" });
    expect(await screen.findByRole("heading", { name: /^Commits on/ })).toBeInTheDocument();
    expect(await screen.findByText("on a branch")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "projects.commits")!.args).toEqual({ id: shop.id, day: "2026-12-20" });
    expect(screen.queryByRole("heading", { name: "Recent commits" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show newest" })).toBeInTheDocument();
    expect(screen.queryByText(/Only the newest/)).not.toBeInTheDocument();
  });

  it("says when a day or a person has more commits than are listed", async () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ sha: `c${String(i).padStart(11, "0")}`, at: "2026-12-20T15:00:00-08:00", subject: `change ${i}`, author: "Tim" }));
    const answer = { project: shop.id, day: null, author: "Tim", cap: 200, truncated: true, commits: many };
    const { calls } = renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(shop), "projects.commits": answer }, path: `${path}?author=Tim#recent-commits`, route: "/projects/:id" });
    expect(await screen.findByRole("heading", { name: "Commits by Tim" })).toBeInTheDocument();
    expect(await screen.findByText("Only the newest 200 are listed.")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "projects.commits")!.args).toEqual({ id: shop.id, author: "Tim" });
  });

  it("runs one of the project's own scripts", async () => {
    useUi.setState({ context });
    const { calls } = renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(shop), "projects.run": { done: true, ok: true } }, path, route: "/projects/:id" });
    await userEvent.click(await screen.findByRole("button", { name: "Run build" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "projects.run")).toBe(true));
    expect(calls.find((c) => c.cmd === "projects.run")!.args).toMatchObject({ id: shop.id, script: "pnpm:build" });
  });

  it("picking a value changes nothing until Set, then saves a harmless field after its preview", async () => {
    const preview = { effect: "Sets the sandbox for shop to on (was inherit) in its project record.", command: "edit ~/agent-runtime-config/projects/roots/shop/project.md\n  sandbox: inherit -> on", cwd: "~/agent-runtime-config", destructive: false };
    const { calls } = renderScreen(<ProjectScreen />, {
      mock: { "projects.get": detailOf(shop), "projects.setField": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Saved sandbox: inherit to on" } : { preview }) },
      path,
      route: "/projects/:id",
    });
    expect(await screen.findByRole("button", { name: "Set sandbox" })).toBeDisabled();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sandbox" }), "on");
    expect(calls.filter((c) => c.cmd === "projects.setField").length).toBe(0);
    // The button is drawn again once it has something to do, so it is looked up again.
    const set = screen.getByRole("button", { name: "Set sandbox" });
    expect(set).toBeEnabled();
    await userEvent.click(set);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "projects.setField").length).toBe(2));
    expect(calls.filter((c) => c.cmd === "projects.setField")[1].args).toMatchObject({ id: shop.id, field: "sandbox", value: "on", confirm: true });
  });

  it("archiving shows the exact edit and waits for a yes", async () => {
    const preview = { effect: "Archives shop in the Workbench registry.", command: 'edit ~/agent-runtime-config/projects/registry.json\n  project shop: "state": "active" -> "archived"', cwd: "~/agent-runtime-config", destructive: true };
    const { calls } = renderScreen(<ProjectScreen />, {
      mock: { "projects.get": detailOf(shop), "projects.setField": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) },
      path,
      route: "/projects/:id",
    });
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "State" }), "archived");
    await userEvent.click(screen.getByRole("button", { name: "Set state" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/"state": "active" -> "archived"/)).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "projects.setField" && c.args.confirm).length).toBe(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(calls.filter((c) => c.cmd === "projects.setField" && c.args.confirm).length).toBe(0);
  });

  it("offers to open what is running, and says what is missing when nothing can run", async () => {
    const exposed = listener(9, 3330, true);
    const live = project({ isRunning: true, running: [exposed] });
    const first = renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(live, { running: [exposed] }) }, path, route: "/projects/:id" });
    expect(await screen.findByText("Your network")).toBeInTheDocument();
    // Once: on its Running row. The header suggests "Open" for it; Details does not repeat it.
    expect(screen.getAllByRole("button", { name: "Open :3330" }).length).toBe(1);
    expect(screen.getByRole("button", { name: "Open" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: ":3330" })).toHaveAttribute("href", "/running/9");
    first.unmount();

    const bare = project({ ...unregistered, devScript: null, canRun: 0, remoteWeb: null, remoteUrl: null, github: null });
    renderScreen(<ProjectScreen />, {
      mock: {
        "projects.get": detailOf(bare, {
          scripts: [],
          agentFiles: [],
          connected: [],
          commitsByDay: [],
          commitsInWindow: 0,
          recentCommits: [],
          contributors: [],
          editors: [],
          details: [{ field: "State", value: "Not in the Workbench registry", source: null }],
          launch: [{ field: "Dev script", value: null, source: null }],
        }),
      },
      path,
      route: "/projects/:id",
    });
    expect(await screen.findByText("Nothing to run was found")).toBeInTheDocument();
    expect(screen.getByText("No agent files in this project")).toBeInTheDocument();
    expect(screen.getByText("No connected services")).toBeInTheDocument();
    expect(screen.getByText("No commits in the last 60 days")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "How the sandbox is decided" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Editor" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remote page" })).toBeDisabled();
    // Without a GitHub remote a commit id is only an id.
    expect(screen.queryByRole("button", { name: "0a1b2c3d4e5f" })).not.toBeInTheDocument();
    // A missing dev script still has a row, with the one thing to do about it.
    expect(screen.getByRole("rowheader", { name: "Dev script" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Open terminal" }).length).toBeGreaterThan(0);
  });

  it("says so when the project cannot be read", async () => {
    renderScreen(<ProjectScreen />, {
      mock: (cmd: string) => {
        if (cmd === "projects.get") throw new Error("/Users/me/code/shop is not one of your projects");
        return cmd === "projects.list" ? { projects: [] } : {};
      },
      path,
      route: "/projects/:id",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("is not one of your projects");
    expect(screen.getByRole("button", { name: "All projects" })).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
});

describe("projects.notOnThisMac rows", () => {
  const maps = { registryId: "maps", name: "Maps", state: "active" as const, repository: "t/maps", path: null, tier: null, source: "~/agent-runtime-config/projects/registry.json" };
  const cms = { registryId: "cms", name: "Content store", state: "archived" as const, repository: null, path: null, tier: null, source: "~/agent-runtime-config/projects/registry.json" };

  it("lead to the Not on this Mac tab narrowed to that project", () => {
    const away = datasets.find((d) => d.id === "projects.notOnThisMac")!;
    expect(away.rows({ notOnThisMac: [maps, cms] }).map((r) => away.detailTo!(r))).toEqual(["/projects?state=away&registryId=maps", "/projects?state=away&registryId=cms"]);
  });

  it("are narrowed to one by ?registryId=, with the way back to all of them", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop], { notOnThisMac: [maps, cms] } as never) }, path: "/projects?state=away&registryId=cms", route: "/projects" });
    expect(await screen.findByText("Content store")).toBeInTheDocument();
    expect(screen.queryByText("Maps")).not.toBeInTheDocument();
    expect(screen.getByText(/Only cms/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "show all 2" })).toHaveAttribute("href", "/projects?state=away");
  });
});

describe("projects.commits", () => {
  it("reads projects.commits for one project and opens each commit on its repository's screen", () => {
    const d = forProject(shop.id).find((x) => x.id === "projects.commits")!;
    expect(d.cmd).toBe("projects.commits");
    expect(d.args).toEqual({ id: shop.id });
    // The shape boltctl projects.commits sends.
    const answer = { project: shop.id, day: null, author: null, cap: 200, truncated: false, commits: [{ sha: "9cdabbbe8001", at: "2026-12-24T19:49:01-07:00", subject: "feat: add it", author: "T" }] };
    const rows = d.rows(answer);
    expect(rows).toHaveLength(1);
    expect(d.detailTo!(rows[0])).toBe(`/repos/${enc(shop.id)}?commit=9cdabbbe8001`);
    expect(d.rows(detailOf(shop))).toEqual([]);
  });
});

describe("setting the context from a row", () => {
  beforeEach(() => useUi.setState({ context: null, filterToContext: false }));

  it("sets the project as the context in one click without opening it, then offers to clear it; Suggested stays second", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop, blog]) }, path: "/projects", route: "/projects" });
    await screen.findByRole("link", { name: "shop" });
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers.slice(0, 3)).toEqual(["Project", "Suggested", "Context"]);
    await userEvent.click(await screen.findByRole("button", { name: "Set as context shop" }));
    await waitFor(() => expect(useUi.getState().context).toMatchObject({ kind: "project", id: shop.id, name: "shop" }));
    // Still on the list: the row's own link was not followed.
    expect(screen.getByRole("link", { name: "blog" })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Clear context shop" }));
    await waitFor(() => expect(useUi.getState().context).toBeNull());
    expect(screen.getByRole("button", { name: "Set as context shop" })).toBeInTheDocument();
  });
});
