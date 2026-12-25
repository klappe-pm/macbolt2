import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { useCall } from "@/components/bolt";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { ProjectScreen } from "./detail";
import { ProjectsList } from "./list";
import type { Project, ProjectDetail, ProjectList } from "./types";

/** Regression tests for bugs found in the projects screens. Test data, not shown anywhere in the app. */
function project(over: Partial<Project> = {}): Project {
  const id = over.id ?? "/Users/me/code/shop";
  return {
    id,
    project: id,
    name: id.split("/").pop()!,
    projectName: id.split("/").pop()!,
    path: id.replace("/Users/me", "~"),
    worktree: false,
    branch: "main",
    detached: false,
    upstream: "origin/main",
    dirty: 0,
    conflicts: 0,
    unpushed: 0,
    behind: 0,
    lastCommit: { sha: "0a1b2c3d4e5f", at: "2026-12-20T10:00:00-08:00", subject: "one", author: "T" },
    lastCommitAt: "2026-12-20T10:00:00-08:00",
    remoteUrl: "https://github.com/t/shop.git",
    remoteWeb: "https://github.com/t/shop",
    github: "t/shop",
    packageManager: "pnpm",
    canRun: 0,
    devScript: null,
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
    runtimes: ["claude"],
    priority: "p0",
    priorityExplicit: false,
    prioritySource: null,
    fixedPort: null,
    url: null,
    repository: "t/shop",
    ...over,
  };
}

function listOf(projects: Project[]): ProjectList {
  return {
    projects,
    counts: { all: projects.length, active: projects.length, inactive: 0, archived: 0, unregistered: 0 },
    notOnThisMac: [],
    registry: { available: true, root: "~/agent-runtime-config", revision: 1, problems: [] },
  };
}

function detailOf(p: Project, over: Partial<ProjectDetail> = {}): ProjectDetail {
  return {
    project: p,
    details: [{ field: "Folder", value: p.path, source: "git project found in your code folders" }],
    git: [{ field: "Branch", value: "main", source: "git status" }],
    scripts: [],
    running: [],
    launch: [],
    agentFiles: [],
    connected: [],
    commitsByDay: [],
    commitsInWindow: 0,
    activityDays: 60,
    recentCommits: [],
    contributors: [],
    editors: [],
    terminal: "Terminal",
    registry: { available: true, root: "~/agent-runtime-config", revision: 1, problems: [] },
    ...over,
  };
}

const enc = encodeURIComponent;
const shop = project();
const blog = project({ id: "/Users/me/code/blog", registryId: "blog" });
const away = project({ id: "/Users/me/other/away", registryId: "away" });

/** The detail screen, and a page that shows where a button led. */
function WithLanding() {
  const Landed = () => {
    const at = useLocation();
    return <div data-testid="landed">{at.pathname + at.search}</div>;
  };
  return (
    <Routes>
      <Route path="/projects/:id" element={<ProjectScreen />} />
      <Route path="*" element={<Landed />} />
    </Routes>
  );
}

beforeEach(() => useUi.setState({ context: null, filterToContext: false }));

describe("projects list filtered to a code folder (PRJ-1)", () => {
  it("matches the full path Settings sends, and keeps the folder in the tabs and links", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop, blog, away]) }, path: `/projects?root=${enc("/Users/me/code")}`, route: "/projects" });
    expect(await screen.findByRole("link", { name: "shop" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "blog" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "away" })).not.toBeInTheDocument();
    // The tabs count and link within the folder.
    const all = screen.getAllByRole("link", { name: /^All/ }).find((l) => l.textContent !== "All folders")!;
    expect(all).toHaveAttribute("href", `/projects?root=${enc("/Users/me/code")}`);
    expect(all).toHaveTextContent("2");
    expect(screen.getByRole("link", { name: /to push/ })).toHaveAttribute("href", `/projects?show=push&root=${enc("/Users/me/code")}`);
    // The folder is shown, with a way out of it.
    expect(screen.getByText("in /Users/me/code")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All folders" })).toHaveAttribute("href", "/projects");
  });

  it("also matches a folder written with ~/", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([shop, away]) }, path: `/projects?root=${enc("~/code/")}`, route: "/projects" });
    expect(await screen.findByRole("link", { name: "shop" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "away" })).not.toBeInTheDocument();
  });
});

describe("projects list columns", () => {
  it("says a sandbox with no project record is inherited (PRJ-3)", async () => {
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([project({ sandbox: null, sandboxEffective: "off" })]) }, path: "/projects", route: "/projects" });
    expect(await screen.findByRole("link", { name: "shop" })).toBeInTheDocument();
    expect(screen.queryByText("this project")).not.toBeInTheDocument();
    expect(screen.getByText("inherited")).toBeInTheDocument();
  });

  it("sorts When by the moment, not by the text of the offset (PRJ-5)", async () => {
    const later = project({ id: "/Users/me/code/later", lastCommitAt: "2026-12-20T10:00:00-08:00" }); // 18:00Z
    const earlier = project({ id: "/Users/me/code/earlier", lastCommitAt: "2026-12-20T12:00:00Z" });
    const blank = project({ id: "/Users/me/code/blank", lastCommitAt: null, lastCommit: null });
    renderScreen(<ProjectsList />, { mock: { "projects.list": listOf([blank, earlier, later]) }, path: "/projects", route: "/projects" });
    await screen.findByRole("link", { name: "later" });
    const names = screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => within(r).getAllByRole("link")[0]?.textContent);
    expect(names).toEqual(["later", "earlier", "blank"]);
  });
});

describe("project detail", () => {
  it("drops an unsaved pick when another project opens from the cache (PRJ-7)", async () => {
    const stateRow = { field: "State", value: "active", source: "registry.json", edit: { field: "state", value: "active", options: [{ value: "active", label: "Active" }, { value: "archived", label: "Archived" }] } };
    const answer = (p: Project) => detailOf(p, { details: [stateRow] });
    // Keeps the other project's answer in the cache, the way an earlier visit does in the app.
    const Keep = () => {
      useCall("projects.get", { id: blog.id }, { retry: false });
      return null;
    };
    const Jump = () => {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate(`/projects/${enc(blog.id)}`)}>
          jump
        </button>
      );
    };
    renderScreen(
      <>
        <Keep />
        <ProjectScreen />
        <Jump />
      </>,
      { mock: { "projects.get": (a: { id: string }) => answer(a.id === blog.id ? blog : shop) }, path: `/projects/${enc(shop.id)}`, route: "/projects/:id" },
    );
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "State" }), "archived");
    expect(screen.getByRole("button", { name: "Set state" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "jump" }));
    expect(await screen.findByRole("heading", { name: "blog" })).toBeInTheDocument();
    expect(screen.queryByText("Reading this project")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "State" })).toHaveValue("active");
    expect(screen.getByRole("button", { name: "Set state" })).toBeDisabled();
  });

  it("asks for a folder whose name holds %41 by that exact name (PRJ-8)", async () => {
    const odd = project({ id: "/Users/me/code/sale-50%41off" });
    const { calls } = renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(odd) }, path: `/projects/${enc(odd.id)}`, route: "/projects/:id" });
    await screen.findByRole("heading", { name: odd.projectName });
    expect(calls.find((c) => c.cmd === "projects.get")!.args).toEqual({ id: "/Users/me/code/sale-50%41off" });
  });

  it("opens this project's pull requests, not every repository's (PRJ-12)", async () => {
    renderScreen(<WithLanding />, { mock: { "projects.get": detailOf(shop) }, path: `/projects/${enc(shop.id)}` });
    await userEvent.click(await screen.findByRole("button", { name: "Pull requests" }));
    expect(await screen.findByTestId("landed")).toHaveTextContent(`/pulls?repo=${enc("t/shop")}`);
  });

  it("says when git status could not be read instead of showing zeros (PRJ-10)", async () => {
    const problem = "git status could not be read in ~/code/shop: it failed or took longer than 10 seconds. Branch, changes and upstream are not known.";
    renderScreen(<ProjectScreen />, {
      mock: { "projects.get": detailOf(shop, { gitProblem: problem, git: [{ field: "Branch", value: null, source: "git status could not be read" }] }) },
      path: `/projects/${enc(shop.id)}`,
      route: "/projects/:id",
    });
    expect(await screen.findByText(problem)).toBeInTheDocument();
    expect(screen.queryByText("no commits yet")).not.toBeInTheDocument();
  });

  it("links an instruction file only when Configuration lists it (PRJ-11)", async () => {
    const files = [
      { id: "a", kind: "Instructions", name: "AGENTS.md", path: "AGENTS.md", source: "~/code/shop/AGENTS.md", changed: null, scope: "Project" },
      { id: "c", kind: "Instructions", name: "CLAUDE.md", path: "CLAUDE.md", source: "~/code/shop/CLAUDE.md", changed: null, scope: "Project" },
    ] as ProjectDetail["agentFiles"];
    const { calls } = renderScreen(<ProjectScreen />, {
      mock: { "projects.get": detailOf(shop, { agentFiles: files }), "config.agentFiles": { available: true, files: [{ id: "/Users/me/code/shop/CLAUDE.md" }] } },
      path: `/projects/${enc(shop.id)}`,
      route: "/projects/:id",
    });
    await screen.findByRole("heading", { name: "Agent runtime here" });
    expect(await screen.findByRole("link", { name: "CLAUDE.md" })).toHaveAttribute("href", `/config/item/agentfile/${enc("/Users/me/code/shop/CLAUDE.md")}`);
    expect(screen.queryByRole("link", { name: "AGENTS.md" })).not.toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "config.agentFiles")).toBe(true);
  });
});

describe("Set as context on a project", () => {
  it("makes the project the header's context in one click, the same object the picker sets", async () => {
    useUi.setState({ context: null });
    renderScreen(<ProjectScreen />, {
      mock: { "projects.get": detailOf(shop), "projects.list": { projects: [{ id: shop.id, name: "shop" }] } },
      path: `/projects/${enc(shop.id)}`,
      route: "/projects/:id",
    });
    const set = await screen.findByRole("button", { name: "Set as context shop" });
    await userEvent.click(set);
    expect(useUi.getState().context).toEqual({ kind: "project", id: shop.id, name: "shop", projects: [shop.id] });
    await userEvent.click(await screen.findByRole("button", { name: "Clear context shop" }));
    expect(useUi.getState().context).toBeNull();
  });

  it("is disabled, with the reason, for a project the context list does not have", async () => {
    useUi.setState({ context: null });
    renderScreen(<ProjectScreen />, { mock: { "projects.get": detailOf(shop) }, path: `/projects/${enc(shop.id)}`, route: "/projects/:id" });
    // The list has answered without it; the button stays, said plainly to be unavailable.
    await waitFor(() => expect(screen.getByRole("button", { name: "Set as context" })).toBeDisabled());
  });
});
