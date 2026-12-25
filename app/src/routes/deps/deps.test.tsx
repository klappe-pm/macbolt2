import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRoutes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { fmt } from "@/components/bolt";
import { renderScreen } from "@/test/render";
import { datasets, routes } from "./index";
import { picture } from "./picture";
import { componentFacts, projectFacts } from "./shared";
import type { DepComponent, DepGraph, DepProject } from "./types";

function Deps() {
  return useRoutes(routes);
}

// ── Mock answers, shaped exactly like the Rust output ──────────────────────

const WEB = "/p/web";
const API = "/p/api";

const graph: DepGraph = {
  available: true,
  readAt: new Date().toISOString(),
  nodes: [
    { id: "core:source", label: "Source tree", detail: "~/agent-runtime-config · synced 2026-12-20", tone: "none", col: 0, row: 0, type: "core", core: "source", found: true, to: "/dependencies/core/source" },
    { id: "core:ds", label: "Design system", detail: "~/projects/design-system · latest 0.2.0", tone: "none", col: 0, row: 1, type: "core", core: "ds", found: true, to: "/dependencies/core/ds" },
    { id: "core:shared", label: "Shared components", detail: "Not found at ~/projects/shared-components", tone: "warn", col: 0, row: 2, type: "core", core: "shared", found: false, to: "/dependencies/core/shared" },
    {
      id: "component:skills/code-review", label: "code-review", detail: "Skill · 2 projects", tone: "warn", col: 1, row: 0, type: "component", kind: "skills", kindLabel: "Skill",
      core: "source", componentId: "skills/code-review", unresolved: false, uses: 2, to: "/config/item/skills/code-review",
    },
    {
      id: "component:dsVersion", label: "@klappe/design-system", detail: "Design system · 2 projects", tone: "warn", col: 1, row: 1, type: "component", kind: "dsVersion", kindLabel: "Design system",
      core: "ds", componentId: "dsVersion", unresolved: false, uses: 2, to: "/components/releases/0.2.0",
    },
    {
      id: "component:rules/style", label: "style", detail: "Rule · 1 project", tone: "none", col: 1, row: 2, type: "component", kind: "rules", kindLabel: "Rule",
      core: "source", componentId: "rules/style", unresolved: false, uses: 1, to: "/config/item/rules/style",
    },
    { id: `project:${WEB}`, label: "web", detail: "2 of 3 out of date", tone: "warn", col: 2, row: 0, type: "project", project: WEB, known: true, outsideFilter: false, uses: 3, outOfDate: 2, to: `/projects/${fmt.enc(WEB)}` },
    { id: `project:${API}`, label: "api", detail: "2 current", tone: "none", col: 2, row: 1, type: "project", project: API, known: true, outsideFilter: false, uses: 2, outOfDate: 0, to: `/projects/${fmt.enc(API)}` },
  ],
  edges: [
    { from: "core:source", to: "component:skills/code-review", label: "Skill", state: null, tone: "none", driftTo: null },
    { from: "core:ds", to: "component:dsVersion", label: "Design system", state: null, tone: "none", driftTo: null },
    { from: "core:source", to: "component:rules/style", label: "Rule", state: null, tone: "none", driftTo: null },
    { from: "component:skills/code-review", to: `project:${WEB}`, label: "not loaded", state: "missing", tone: "warn", driftTo: "/drift/skills%7Ccode-review%7Cweb" },
    { from: "component:skills/code-review", to: `project:${API}`, label: "current", state: "current", tone: "none", driftTo: null },
    { from: "component:dsVersion", to: `project:${WEB}`, label: "0.1.0", state: "behind", tone: "warn", driftTo: null },
    { from: "component:dsVersion", to: `project:${API}`, label: "0.2.0", state: "current", tone: "none", driftTo: null },
    { from: "component:rules/style", to: `project:${WEB}`, label: "current", state: "current", tone: "none", driftTo: null },
  ],
  cores: [
    { id: "source", label: "Source tree", path: "~/agent-runtime-config", found: true, detail: "", lastSync: "2026-12-20T10:00:00Z", latest: null, reason: null, fix: null, to: "/dependencies/core/source", manageTo: "/config", components: 2 },
    { id: "ds", label: "Design system", path: "~/projects/design-system", found: true, detail: "", lastSync: null, latest: "0.2.0", reason: null, fix: null, to: "/dependencies/core/ds", manageTo: "/components", components: 1 },
    {
      id: "shared", label: "Shared components", path: "~/projects/shared-components", found: false, detail: "Not found at ~/projects/shared-components", lastSync: null, latest: null,
      reason: "The shared-components checkout was not found", fix: "Clone it to ~/projects/shared-components.", to: "/dependencies/core/shared", manageTo: "/components/control", components: 0,
    },
  ],
  counts: { components: 3, componentsDrawn: 3, projects: 2, projectsDrawn: 2, edges: 8, uses: 5, byState: { current: 3, behind: 1, missing: 1 } },
  hidden: { components: 0, filtered: 0, projects: 0, byKind: {} },
  notes: ["Shared components: The shared-components checkout was not found Clone it to ~/projects/shared-components."],
};

const sync = { label: "Sync project", kind: "change" as const, cmd: "config.syncProject", args: { project: "web" }, project: WEB, tone: "primary" as const };
const upgrade = { label: "Upgrade to 0.2.0", kind: "change" as const, cmd: "ds.upgrade", args: { id: WEB, version: "0.2.0" }, project: WEB, tone: "primary" as const };

const project: DepProject = {
  available: true,
  readAt: new Date().toISOString(),
  project: WEB,
  projectName: "web",
  known: true,
  to: `/projects/${fmt.enc(WEB)}`,
  scope: "web",
  counts: { rows: 3, outOfDate: 2, byState: { missing: 1, behind: 1, current: 1 } },
  rows: [
    {
      id: "skills/code-review", component: "code-review", kind: "skills", kindLabel: "Skill", core: "source", coreLabel: "Source tree", adopted: "not loaded",
      detail: "Switched on in source but not loaded here.", latest: null, changed: "2026-12-01T10:00:00Z", state: "missing", stateLabel: "missing", tone: "warn",
      since: "2026-12-22T10:00:00Z", source: "~/agent-runtime-config/projects/roots/control-plane.md", to: "/config/item/skills/code-review",
      projectTo: `/projects/${fmt.enc(WEB)}`, driftTo: "/drift/skills%7Ccode-review%7Cweb", push: sync, pushNote: null, suggested: sync,
    },
    {
      id: "dsVersion", component: "@klappe/design-system", kind: "dsVersion", kindLabel: "Design system", core: "ds", coreLabel: "Design system", adopted: "0.1.0",
      detail: "", latest: "0.2.0", changed: null, state: "behind", stateLabel: "behind", tone: "warn", since: null, source: "~/p/web/package.json",
      to: "/components/releases/0.2.0", projectTo: `/components/projects/${fmt.enc(WEB)}`, driftTo: null, push: upgrade, pushNote: null, suggested: upgrade,
    },
    {
      id: "rules/style", component: "style", kind: "rules", kindLabel: "Rule", core: "source", coreLabel: "Source tree", adopted: "current", detail: "", latest: null,
      changed: null, state: "current", stateLabel: "current", tone: "none", since: null, source: "~/agent-runtime-config/projects/roots/control-plane.md",
      to: "/config/item/rules/style", projectTo: `/projects/${fmt.enc(WEB)}`, driftTo: null, push: { ...sync, tone: "plain" }, pushNote: null,
      suggested: { label: "Open", kind: "nav", to: "/config/item/rules/style", tone: "plain" },
    },
  ],
  pushAll: sync,
  notes: [],
};

const component: DepComponent = {
  available: true,
  readAt: new Date().toISOString(),
  id: "skills/code-review",
  component: "code-review",
  kind: "skills",
  kindLabel: "Skill",
  core: "source",
  coreLabel: "Source tree",
  coreFound: true,
  coreTo: "/config",
  source: "~/agent-runtime-config/skills/code-review/SKILL.md",
  latest: null,
  changed: "2026-12-01T10:00:00Z",
  description: "Reviews a change for correctness.",
  to: "/config/item/skills/code-review",
  unresolved: false,
  counts: { usedBy: 2, outOfDate: 1 },
  usedBy: [
    {
      project: WEB, projectName: "web", known: true, adopted: "not loaded", detail: "Switched on in source but not loaded here.", state: "missing", stateLabel: "missing",
      tone: "warn", since: "2026-12-22T10:00:00Z", source: "~/agent-runtime-config/projects/roots/control-plane.md", to: `/projects/${fmt.enc(WEB)}`,
      driftTo: "/drift/skills%7Ccode-review%7Cweb", push: sync, pushNote: null,
    },
    {
      project: API, projectName: "api", known: true, adopted: "current", detail: "", state: "current", stateLabel: "current", tone: "none", since: null,
      source: "~/agent-runtime-config/projects/roots/control-plane.md", to: `/projects/${fmt.enc(API)}`, driftTo: null, push: { ...sync, args: { project: "api" }, project: API, tone: "plain" }, pushNote: null,
    },
  ],
  notes: [],
};

const ds = { available: true, latest: "0.2.0", projects: [{ project: WEB, version: "0.1.0", behind: 2 }, { project: API, version: "0.2.0", behind: 0 }] };

const table = (name: string) => screen.getByRole("heading", { name }).closest("section")!;

describe("dependencies overview", () => {
  it("lists the graph's components and projects as rows, and chips filter them", async () => {
    const user = userEvent.setup();
    const { calls } = renderScreen(<Deps />, { path: "/dependencies", mock: { "deps.graph": graph, "ds.status": ds } });
    const comps = await waitFor(() => table("Components"));
    expect(within(comps).getByRole("link", { name: "code-review" })).toHaveAttribute("href", `/dependencies/component/${fmt.enc("skills/code-review")}`);
    expect(within(comps).getByRole("link", { name: "@klappe/design-system" })).toBeInTheDocument();
    expect(within(comps).getByRole("link", { name: "style" })).toBeInTheDocument();
    // Every kind is asked for, so the tables count everything.
    expect(calls.find((c) => c.cmd === "deps.graph")?.args.kinds).toContain("skills");

    const projects = table("Projects");
    expect(within(projects).getByRole("link", { name: "web" })).toHaveAttribute("href", `/dependencies/project/${fmt.enc(WEB)}`);
    expect(within(projects).getByText("2 behind")).toBeInTheDocument();
    // Out of date is behind, not broken: the count is amber, not red.
    expect(within(within(projects).getByRole("link", { name: "web" }).closest("tr")!).getByText("2")).toHaveClass("text-warn");

    await user.click(within(screen.getByRole("group", { name: "Kind" })).getByRole("button", { name: /^Rules/ }));
    await waitFor(() => expect(within(table("Components")).queryByRole("link", { name: "code-review" })).not.toBeInTheDocument());
    expect(within(table("Components")).getByRole("link", { name: "style" })).toBeInTheDocument();

    await user.click(within(screen.getByRole("group", { name: "Kind" })).getByRole("button", { name: /^All kinds/ }));
    await user.click(within(screen.getByRole("group", { name: "State" })).getByRole("button", { name: /^Missing/ }));
    await waitFor(() => expect(within(table("Components")).queryByRole("link", { name: "style" })).not.toBeInTheDocument());
    expect(within(table("Components")).getByRole("link", { name: "code-review" })).toBeInTheDocument();
    // api takes code-review too, but its copy is current: it misses nothing, so the Missing chip leaves it out.
    expect(within(table("Projects")).getByRole("link", { name: "web" })).toBeInTheDocument();
    expect(within(table("Projects")).queryByRole("link", { name: "api" })).not.toBeInTheDocument();
  });

  it("folds the current components in the graph and says how to show them", async () => {
    const first = renderScreen(<Deps />, { path: "/dependencies", mock: { "deps.graph": graph, "ds.status": ds } });
    // With no chip the picture is grouped by kind, and only projects with something out of date are drawn.
    const g = await waitFor(() => table("Graph"));
    expect(within(g).getByText(/Grouped by kind: pick a kind to see its components\. Showing 1 of 2 projects/)).toBeInTheDocument();
    expect(within(g).getByRole("link", { name: "Show all" })).toHaveAttribute("href", "/dependencies?all=1");
    first.unmount();

    renderScreen(<Deps />, { path: "/dependencies?kind=rules", mock: { "deps.graph": graph, "ds.status": ds } });
    const rules = await waitFor(() => table("Graph"));
    expect(within(rules).getByText(/Showing 0 of 1 components; the ones that are current are folded/)).toBeInTheDocument();
    expect(within(rules).getByRole("link", { name: "Show all" })).toHaveAttribute("href", "/dependencies?kind=rules&all=1");
  });

  it("shows a core that is not on this Mac in red with where it was looked for", async () => {
    renderScreen(<Deps />, { path: "/dependencies", mock: { "deps.graph": graph, "ds.status": ds } });
    const cores = await waitFor(() => table("Cores"));
    const row = within(cores).getByText("Shared components").closest("tr")!;
    expect(within(row).getByText("Not found")).toHaveClass("text-warn");
    expect(within(row).getByText("~/projects/shared-components")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: /How to fix/ })).toBeInTheDocument();
    expect(within(cores).getByText("1 not found on this Mac")).toBeInTheDocument();
  });

  it("says so when the graph cannot be read", async () => {
    renderScreen(<Deps />, {
      path: "/dependencies",
      mock: (cmd) => {
        if (cmd === "deps.graph") throw new Error("config.inventory failed");
        return {};
      },
    });
    expect(await screen.findByText("The dependency graph could not be read")).toBeInTheDocument();
  });
});

describe("a project's dependencies", () => {
  it("shows the pushes and runs the owning command after its preview", async () => {
    const user = userEvent.setup();
    const preview = { effect: "Syncs web from the source tree.", command: "node scripts/sync.mjs --project web", cwd: "~/agent-runtime-config", destructive: true };
    const { calls } = renderScreen(<Deps />, {
      path: `/dependencies/project/${fmt.enc(WEB)}`,
      mock: {
        "deps.project": project,
        "config.syncProject": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Synced web" } : { preview }),
      },
    });
    const push = await waitFor(() => table("Push updates"));
    expect(within(push).getByText(/A push runs the owning command/)).toBeInTheDocument();
    expect(within(push).getByRole("button", { name: /Upgrade to 0.2.0/ })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "deps.project")?.args).toEqual({ project: WEB });

    const rows = table("Components");
    const missing = within(rows).getByRole("link", { name: "code-review" }).closest("tr")!;
    expect(within(missing).getByText("Missing")).toBeInTheDocument();
    // A current row opens the component; an out-of-date one offers its push.
    const current = within(rows).getByRole("link", { name: "style" }).closest("tr")!;
    expect(within(current).getByRole("button", { name: /Open/ })).toBeInTheDocument();

    await user.click(within(missing).getByRole("button", { name: /Sync project/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("node scripts/sync.mjs --project web")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "config.syncProject" && c.args.confirm)).toBe(false);
    await user.click(within(dialog).getByRole("button", { name: /Sync project/ }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "config.syncProject" && c.args.confirm === true && c.args.project === "web")).toBe(true));
  });

  const KERNEL_NOTE = "Component updates is not on this Mac (merge sc-updates/work in shared-components), or the project is not. Until then, copy kernel 0.2.0 from ~/projects/shared-components/kernel into the project and record 0.2.0 in its shared-components.json.";

  it("says why nothing can be pushed when there is no push", async () => {
    const shared: DepProject = {
      ...project,
      scope: null,
      pushAll: null,
      rows: [
        {
          ...project.rows[0], id: "shared/kernel", component: "kernel", kind: "shared", kindLabel: "Shared component", core: "shared", coreLabel: "Shared components",
          state: "behind", stateLabel: "behind", tone: "warn", adopted: "0.1.0", latest: "0.2.0",
          push: null, pushNote: KERNEL_NOTE, suggested: { label: "Open", kind: "nav", to: "/components/control/shared/kernel" },
        },
      ],
    };
    const { calls } = renderScreen(<Deps />, { path: `/dependencies/project/${fmt.enc(WEB)}`, mock: { "deps.project": shared } });
    const push = await waitFor(() => table("Push updates"));
    expect(within(push).getByText(KERNEL_NOTE)).toBeInTheDocument();
    // ds.controlApply changes only the register, so a behind shared component offers no change, only its screen.
    expect(within(push).queryByRole("button")).not.toBeInTheDocument();
    const rows = table("Components");
    expect(within(rows).getByText("Open")).toBeInTheDocument();
    expect(within(rows).queryByText(/Update shared components|Open pull request/)).not.toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "ds.controlApply" || c.cmd === "ds.controlPlan")).toBe(false);
  });

  it("offers Component updates for behind shared components, and keeps a major's note beside its push", async () => {
    const MAJOR = "A major release: Prepare makes and tests the branch, and its pull request waits for your approval. It never merges on its own.";
    const prep = (component: string) => ({ label: "Prepare 0.2.0", kind: "change" as const, cmd: "updates.prepare", args: { project: WEB, component }, project: WEB, tone: "primary" as const });
    const base = {
      ...project.rows[0], kind: "shared" as const, kindLabel: "Shared component", core: "shared" as const, coreLabel: "Shared components",
      state: "behind" as const, stateLabel: "behind", tone: "warn" as const, adopted: "0.1.0", latest: "0.2.0",
    };
    const shared: DepProject = {
      ...project,
      scope: null,
      pushAll: null,
      pushShared: { label: "Update shared components", kind: "change", cmd: "updates.prepare", args: { project: WEB }, project: WEB, tone: "primary" },
      rows: [
        { ...base, id: "shared/kernel", component: "kernel", push: prep("kernel"), pushNote: MAJOR, suggested: prep("kernel") },
        { ...base, id: "shared/kit", component: "kit", push: prep("kit"), pushNote: null, suggested: prep("kit") },
      ],
    };
    const { calls } = renderScreen(<Deps />, { path: `/dependencies/project/${fmt.enc(WEB)}`, mock: { "deps.project": shared } });
    const push = await waitFor(() => table("Push updates"));
    expect(within(push).getByText(MAJOR)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Update shared components/ }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "updates.prepare" && (c.args as { project?: string }).project === WEB && !("component" in c.args))).toBe(true));
    const rows = table("Components");
    expect(within(rows).getAllByRole("button", { name: /Prepare 0.2.0/ })).toHaveLength(2);
  });

  it("says everything is current rather than quoting a current row's note", async () => {
    const current: DepProject = {
      ...project,
      pushAll: null,
      counts: { ...project.counts, outOfDate: 0 },
      rows: [{ ...project.rows[2], push: null, pushNote: "A part moves with the project's design-system version." }],
    };
    renderScreen(<Deps />, { path: `/dependencies/project/${fmt.enc(WEB)}`, mock: { "deps.project": current } });
    const push = await waitFor(() => table("Push updates"));
    expect(within(push).getByText("Everything this project takes is current, so there is nothing to push.")).toBeInTheDocument();
    expect(within(push).queryByText("A part moves with the project's design-system version.")).not.toBeInTheDocument();
  });
});

/** The source cell of a FieldTable row, found by its field name. */
const sourceCell = (scope: HTMLElement, field: string) => within(scope).getByRole("rowheader", { name: field }).closest("tr")!.querySelectorAll("td")[1]!;

describe("where each figure comes from", () => {
  it("gives every field of a project a source, and the latest design system opens the releases it was read from", async () => {
    const user = userEvent.setup();
    const withLatest: DepProject = { ...project, rows: project.rows.map((r) => (r.id === "dsVersion" ? { ...r, latestSource: "~/projects/design-system/releases" } : r)) };
    const { calls } = renderScreen(<Deps />, { path: `/dependencies/project/${fmt.enc(WEB)}`, mock: { "deps.project": withLatest, "inspect.open": { done: true, ok: true } } });
    const facts = await waitFor(() => table("Project"));
    for (const th of within(facts).getAllByRole("rowheader")) expect(sourceCell(facts, th.textContent!).textContent, th.textContent!).not.toBe("");
    expect(sourceCell(facts, "Components")).toHaveTextContent("deps.project");
    expect(sourceCell(facts, "Design system")).toHaveTextContent("~/p/web/package.json");
    const latest = sourceCell(facts, "Latest design system");
    expect(latest).toHaveTextContent("ds.status · ~/projects/design-system/releases");
    await user.click(within(latest).getByRole("button", { name: "~/projects/design-system/releases" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.open")?.args).toEqual({ path: "~/projects/design-system/releases" }));
  });

  it("names the command when the core does not say where the latest version was read", async () => {
    renderScreen(<Deps />, { path: `/dependencies/project/${fmt.enc(WEB)}`, mock: { "deps.project": project } });
    const facts = await waitFor(() => table("Project"));
    expect(sourceCell(facts, "Latest design system")).toHaveTextContent(/^ds\.status$/);
  });

  it("gives every field of a component and of a core a source", async () => {
    const one = renderScreen(<Deps />, { path: `/dependencies/component/${fmt.enc("skills/code-review")}`, mock: { "deps.component": component } });
    const facts = await waitFor(() => table("Component"));
    for (const th of within(facts).getAllByRole("rowheader")) expect(sourceCell(facts, th.textContent!).textContent, th.textContent!).not.toBe("");
    one.unmount();
    renderScreen(<Deps />, { path: "/dependencies/core/ds", mock: { "deps.graph": graph } });
    const core = await waitFor(() => table("Core"));
    for (const th of within(core).getAllByRole("rowheader")) expect(sourceCell(core, th.textContent!).textContent, th.textContent!).not.toBe("");
    expect(sourceCell(core, "State")).toHaveTextContent("ds.status");
  });
});

describe("a component's users", () => {
  it("lists every project that takes it, with the drift record", async () => {
    const { calls } = renderScreen(<Deps />, { path: `/dependencies/component/${fmt.enc("skills/code-review")}`, mock: { "deps.component": component } });
    const users = await waitFor(() => table("Used by"));
    expect(calls.find((c) => c.cmd === "deps.component")?.args).toEqual({ id: "skills/code-review" });
    const web = within(users).getByRole("link", { name: "web" });
    expect(web).toHaveAttribute("href", `/dependencies/project/${fmt.enc(WEB)}`);
    expect(within(users).getByRole("link", { name: "api" })).toBeInTheDocument();
    expect(within(web.closest("tr")!).getByRole("link", { name: "Compare" })).toHaveAttribute("href", "/drift/skills%7Ccode-review%7Cweb");
    expect(within(web.closest("tr")!).getByRole("button", { name: /Sync project/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("code-review");
  });

  it("shows its core in amber when the core is not on this Mac, a state and not an error", async () => {
    renderScreen(<Deps />, { path: `/dependencies/component/${fmt.enc("skills/code-review")}`, mock: { "deps.component": { ...component, coreFound: false } } });
    const states = await screen.findAllByText("Not found on this Mac");
    expect(states.some((el) => el.closest(".text-warn"))).toBe(true);
    expect(states.every((el) => !el.closest(".text-stop"))).toBe(true);
  });
});

describe("a core", () => {
  it("lists the components it provides", async () => {
    renderScreen(<Deps />, { path: "/dependencies/core/source", mock: { "deps.graph": graph } });
    const comps = await waitFor(() => table("Components"));
    expect(within(comps).getByRole("link", { name: "code-review" })).toBeInTheDocument();
    expect(within(comps).queryByRole("link", { name: "@klappe/design-system" })).not.toBeInTheDocument();
  });

  it("says what is missing and how to fix it when the core is not here", async () => {
    renderScreen(<Deps />, { path: "/dependencies/core/shared", mock: { "deps.graph": graph } });
    expect(await screen.findByText("This core is not on this Mac")).toBeInTheDocument();
    expect(screen.getByText(/looked for it at ~\/projects\/shared-components\. Clone it/)).toBeInTheDocument();
  });
});

describe("graph tones", () => {
  const box = (p: ReturnType<typeof picture>, id: string) => p.nodes.find((n) => n.id === id)!;
  const opts = { kind: null, state: "all", all: false, withAll: "/dependencies?all=1" };

  it("keeps out-of-date kinds and projects amber when nothing is missing or unresolved", () => {
    const p = picture(graph, componentFacts(graph), projectFacts(graph), opts);
    // A delivery a sync makes and a design system that is behind are warn, so the boxes are too.
    expect(box(p, "kind:skills").tone).toBe("warn");
    expect(box(p, "kind:skills").detail).toBe("1 of 1 out of date");
    expect(box(p, "kind:dsVersion").tone).toBe("warn");
    expect(box(p, "kind:rules").tone).toBe("none");
    expect(box(p, `project:${WEB}`).tone).toBe("warn");
    // Nothing is missing or unresolved, so nothing is red; the absent core is amber.
    expect(p.nodes.filter((n) => n.tone === "stop").map((n) => n.id)).toEqual([]);
  });

  it("turns a kind and its project red only for what is missing or unresolved", () => {
    const stray = {
      id: "component:skills/stray", label: "stray", detail: "Not in source", tone: "stop" as const, col: 1, row: 3, type: "component" as const, kind: "skills" as const, kindLabel: "Skill",
      core: "source" as const, componentId: "skills/stray", unresolved: true, uses: 1, to: "/config/item/skills/stray",
    };
    const g: DepGraph = {
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === `project:${WEB}` ? { ...n, tone: "stop" as const } : n)).concat(stray),
      edges: [...graph.edges, { from: stray.id, to: `project:${WEB}`, label: "not in source", state: "unresolved", tone: "stop", driftTo: null }],
    };
    const p = picture(g, componentFacts(g), projectFacts(g), opts);
    expect(box(p, "kind:skills").tone).toBe("stop");
    expect(box(p, "kind:skills").detail).toBe("2 of 2 out of date · 1 missing or not in source");
    expect(box(p, "kind:dsVersion").tone).toBe("warn");
    expect(box(p, `project:${WEB}`).tone).toBe("stop");
  });
});

describe("datasets", () => {
  it("reads components, projects and adoptions from the graph", () => {
    const by = Object.fromEntries(datasets.map((d) => [d.id, d]));
    expect(by["deps.components"].rows(graph)).toHaveLength(3);
    expect(by["deps.projects"].rows(graph)).toHaveLength(2);
    const edges = by["deps.edges"].rows(graph);
    expect(edges).toHaveLength(5);
    expect(by["deps.projects"].detailTo?.(by["deps.projects"].rows(graph)[0])).toBe(`/dependencies/project/${fmt.enc(WEB)}`);
  });
});
