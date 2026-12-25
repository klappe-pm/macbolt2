import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { ProjectScreen } from "./detail";
import { ProjectsList } from "./list";
import { routes } from "./index";
import { suggested } from "./suggest";
import type { Project, ProjectDetail, ProjectList } from "./types";

/** One row shaped exactly like `projects.list` answers. Test data, not shown anywhere in the app. */
function project(over: Partial<Project> = {}): Project {
  const id = over.id ?? "/Users/t/code/shop";
  return {
    id,
    project: id,
    name: id.split("/").pop()!,
    projectName: "Shop",
    path: id.replace("/Users/t", "~"),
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
const blog = project({ id: "/Users/t/code/blog", projectName: "Blog", unpushed: 2, devScript: null, canRun: 0, registryId: "blog", state: "inactive" });
const notes = project({ id: "/Users/t/code/notes", projectName: "notes", dirty: 3, ...unregistered });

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
      { field: "Last commit", value: "cart: keep items after sign in", at: "2026-12-20T10:00:00-08:00", detail: "0a1b2c3d4e5f · T", source: "git log -1" },
    ],
    scripts: [
      { id: "pnpm:dev", name: "dev", command: "pnpm run dev", source: "pnpm", file: "package.json", runs: "vite", dev: true },
      { id: "pnpm:build", name: "build", command: "pnpm run build", source: "pnpm", file: "package.json", runs: "vite build", dev: false },
    ],
    running: [],
    launch: [{ field: "Dev script", value: "pnpm run dev", source: "~/code/shop/package.json" }],
    agentFiles: [{ id: "Project:Instructions:CLAUDE.md:CLAUDE.md", kind: "Instructions", name: "CLAUDE.md", path: "CLAUDE.md", source: "~/code/shop/CLAUDE.md", changed: "2026-12-01T11:00:34-07:00", scope: "Project" }],
    connected: [{ service: "Vercel", value: "shop-site", detail: "project prj_1", source: "~/code/shop/.vercel/project.json", to: "/vercel" }],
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

beforeEach(() => useUi.setState({ context: null, filterToContext: false }));

describe("suggested action", () => {
  it("follows the order: push, review, open, start dev, terminal", () => {
    expect(suggested(project({ unpushed: 2, dirty: 5 }))).toMatchObject({ label: "Push", kind: "nav", to: `/repos/${encodeURIComponent(shop.id)}` });
    expect(suggested(project({ dirty: 5, isRunning: true }))).toMatchObject({ label: "Review changes", kind: "nav" });
    expect(suggested(project({ isRunning: true }))).toMatchObject({ label: "Open", kind: "launch", cmd: "projects.open", args: { id: shop.id, target: "web" } });
    expect(suggested(shop)).toMatchObject({ label: "Start dev", kind: "launch", cmd: "projects.run", args: { id: shop.id, script: "pnpm:dev" } });
    expect(suggested(project({ devScript: null }))).toMatchObject({ label: "Open terminal", kind: "launch", args: { target: "terminal" } });
  });
});

const second = project({ id: "/Users/t/code/shop-two", worktree: true, worktreeOf: "/Users/t/code/shop", inRegistry: false, state: null });

describe("projects list", () => {
  it("exports the two routes the sidebar and the rows use", () => {
    expect(routes.map((r) => r.path)).toEqual(["/projects", "/projects/:id"]);
  });

  it("starts on every project, worktrees apart, and shows each with its next action", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([{ ...shop, priorityExplicit: true }, blog, notes, second]) }, path: "/projects", route: "/projects" });
    expect(await screen.findByRole("link", { name: "shop" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "blog" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "shop-two" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start dev" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^All3/ })).toHaveAttribute("aria-current", "page");
    for (const header of ["Project", "Suggested", "State", "Branch", "Changed", "Unpushed", "Last commit", "Can run", "Tier", "Sandbox", "Runtimes", "Priority", "Remote", "Folder"])
      expect(screen.getByRole("columnheader", { name: header })).toBeInTheDocument();
    expect(screen.getAllByText("off (inherited)").length).toBeGreaterThan(0);
    expect(screen.getByText(/1 to push, 0 running/)).toBeInTheDocument();
  });

  it("filters by state and by not being in the registry", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop, blog, notes]) }, path: "/projects", route: "/projects" });
    await screen.findByRole("link", { name: "shop" });
    await userEvent.click(screen.getByRole("link", { name: /^Inactive\d/ }));
    expect(screen.getByRole("link", { name: "blog" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Push" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "shop" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: /^Not in registry\d/ }));
    expect(screen.getByRole("link", { name: "notes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review changes" })).toBeInTheDocument();
    // A state with no projects gets no tab.
    expect(screen.queryByRole("link", { name: /^Archived\d/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: /^All\d/ }));
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(expect.arrayContaining(["shop", "blog", "notes"]));
  });

  it("lists linked worktrees apart, each with the project it belongs to", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop, second]) }, path: "/projects?state=worktrees", route: "/projects" });
    expect(await screen.findByRole("link", { name: "shop-two" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "shop" })).toHaveAttribute("href", "/projects/%2FUsers%2Ft%2Fcode%2Fshop");
  });

  it("a project name leads to its detail screen", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop]) }, path: "/projects", route: "/projects" });
    await userEvent.click(await screen.findByRole("link", { name: "shop" }));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("Push goes to the repository screen without calling anything", async () => {
    const { calls } = renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([blog]) }, path: "/projects?state=all", route: "/projects" });
    await userEvent.click(await screen.findByRole("button", { name: "Push" }));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
    expect(calls.every((c) => c.cmd.endsWith(".list"))).toBe(true);
  });

  it("Start dev runs the project's own dev script in the current context", async () => {
    useUi.setState({ context });
    const preview = { effect: "Opens Ghostty in ~/code/shop and runs: pnpm run dev", command: "cd /Users/t/code/shop && pnpm run dev", cwd: "~/code/shop", destructive: false };
    const { calls } = renderScreen(<ProjectsList />, {
      mock: { "projects.list": listOf([shop]), "projects.run": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Started dev in shop" } : { preview }) },
      path: "/projects",
      route: "/projects",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Start dev" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "projects.run" && c.args.confirm).length).toBe(1));
    const sent = calls.find((c) => c.cmd === "projects.run")!;
    expect(sent.args).toMatchObject({ id: shop.id, script: "pnpm:dev" });
    expect((sent.args.context as { id: string }).id).toBe(shop.id);
  });

  it("asks for a context before launching when none is set", async () => {
    const { calls } = renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop]) }, path: "/projects", route: "/projects" });
    await userEvent.click(await screen.findByRole("button", { name: "Start dev" }));
    expect(await screen.findByText("Which context should this run in?")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "projects.run")).toBe(false);
  });

  it("marks what is running and lists registered projects that have no folder here", async () => {
    const live = project({ isRunning: true, running: [{ pid: 9, command: "node", port: 3330, addresses: ["127.0.0.1"], directory: shop.id, exposed: false, url: "http://localhost:3330/" }] });
    const away = { registryId: "maps", name: "Maps", state: "active", repository: "t/maps", path: "~/code/maps", tier: "normal", source: "~/agent-runtime-config/projects/registry.json" };
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([live], { notOnThisMac: [away] }) }, path: "/projects", route: "/projects" });
    expect(await screen.findByText(":3330")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: /^Not on this Mac\d/ }));
    expect(screen.getByText("Maps")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open on GitHub" })).toBeEnabled();
  });

  it("says so when there are no projects", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([]) }, path: "/projects", route: "/projects" });
    expect(await screen.findByText("No git projects were found")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose code folders" })).toBeInTheDocument();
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
  const path = `/projects/${encodeURIComponent(shop.id)}`;

  it("asks for the project by its full path and shows its fields with their sources", async () => {
    const { calls } = renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(shop) }, path, route: "/projects/:id" });
    expect(await screen.findByRole("heading", { name: "Shop" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "projects.get")!.args).toEqual({ id: shop.id });
    expect(screen.getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/projects");
    expect(screen.getByText("~/agent-runtime-config/projects/registry.json")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "State" })).toHaveValue("active");
    for (const title of ["Details", "Can run", "Running now", "Git", "Commits by day, last 60 days", "Recent commits", "Contributors", "Launch settings", "How the sandbox is decided", "Agent runtime here", "Connected"])
      expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute("href", `/sessions?project=${encodeURIComponent(shop.id)}`);
    expect(screen.getByRole("link", { name: "CLAUDE.md" })).toHaveAttribute("href", "/config/agents");
    expect(screen.getByRole("link", { name: "Vercel" })).toHaveAttribute("href", "/vercel");
    expect(screen.getByText("Nothing of this project is running")).toBeInTheDocument();
    for (const name of ["Terminal", "Editor", "Finder", "GitHub", "Repository", "Pull requests"]) expect(screen.getByRole("button", { name })).toBeEnabled();
  });

  it("runs one of the project's own scripts", async () => {
    useUi.setState({ context });
    const { calls } = renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(shop), "projects.run": { done: true, ok: true } }, path, route: "/projects/:id" });
    await userEvent.click(await screen.findByRole("button", { name: "Run build" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "projects.run")).toBe(true));
    expect(calls.find((c) => c.cmd === "projects.run")!.args).toMatchObject({ id: shop.id, script: "pnpm:build" });
  });

  it("saves a harmless field straight after its preview", async () => {
    const preview = { effect: "Sets the sandbox for shop to on (was inherit) in its project record.", command: "edit ~/agent-runtime-config/projects/roots/shop/project.md\n  sandbox: inherit -> on", cwd: "~/agent-runtime-config", destructive: false };
    const { calls } = renderScreen(<ProjectScreen />, {
      mock: { "projects.get": detailOf(shop), "projects.setField": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Saved sandbox: inherit to on" } : { preview }) },
      path,
      route: "/projects/:id",
    });
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Sandbox" }), "on");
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
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/"state": "active" -> "archived"/)).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "projects.setField" && c.args.confirm).length).toBe(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(calls.filter((c) => c.cmd === "projects.setField" && c.args.confirm).length).toBe(0);
  });

  it("offers to open what is running, and says what is missing when nothing can run", async () => {
    const listener = { pid: 9, command: "node", port: 3330, addresses: ["*"], directory: shop.id, exposed: true, url: "http://localhost:3330/" };
    const live = project({ isRunning: true, running: [listener] });
    const first = renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(live, { running: [listener] }) }, path, route: "/projects/:id" });
    expect(await screen.findByText("Your network")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Open :3330" }).length).toBe(2);
    first.unmount();

    const bare = project({ ...unregistered, devScript: null, canRun: 0, remoteWeb: null, remoteUrl: null, github: null });
    renderScreen(<ProjectScreen />, {
      mock: { "projects.get": detailOf(bare, { scripts: [], agentFiles: [], connected: [], commitsByDay: [], commitsInWindow: 0, recentCommits: [], contributors: [], editors: [], details: [{ field: "State", value: "Not in the Workbench registry", source: null }] }) },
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
  });

  it("says so when the project cannot be read", async () => {
    renderScreen(<ProjectScreen />, {
      mock: (cmd: string) => {
        if (cmd === "projects.get") throw new Error("/Users/t/code/shop is not one of your projects");
        return cmd === "projects.list" ? { projects: [] } : {};
      },
      path,
      route: "/projects/:id",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("is not one of your projects");
    expect(screen.getByRole("button", { name: "All projects" })).toBeInTheDocument();
  });
});
