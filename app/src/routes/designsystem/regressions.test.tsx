// ds-lint-ignore-file: the colour values and words below are test data shaped like the core's JSON.
/** Regression tests for the design system screens: each case is a bug that was found and fixed. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { fmt } from "@/components/bolt";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { ControlProjectScreen } from "./control";
import { component, control, detail, noControl, parts, plain, releases, status, system } from "./fixtures";
import { Overview, asShow } from "./overview";
import { ProjectComponents, ProjectLint, ProjectSummary, designFileState, dsBlocked, noUpgradeReason } from "./project";
import { ReleaseScreen, ReleasesScreen, releasesAfter } from "./releases";
import type { ControlPlan, ControlProject } from "./control-types";
import type { Commits, ProjectDetail } from "./types";

// CodeMirror measures text with ranges; jsdom has none (the same shim the other design system tests use).
const noRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }) as DOMRect;

const projectPath = (p: string, tail = "") => `/components/projects/${fmt.enc(p)}${tail}`;
const at = (p: ProjectDetail, tail = "") => ({ mock: { "ds.get": p }, path: projectPath(p.project, tail), route: `/components/projects/:id${tail}` });

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("DS-2: a DESIGN.md without tokens", () => {
  it("is called notes, not design tokens", () => {
    expect(designFileState({ state: "partial", designFile: "~/p/a/DESIGN.md" })).toBe("Has design tokens, no ds.config.json");
    expect(designFileState({ state: "none", designFile: "~/p/a/DESIGN.md" })).toBe("Has notes, no design tokens");
    expect(designFileState({ state: "none", designFile: null })).toBe("None");
  });

  it("shows notes on the not-adopted screen", async () => {
    const notes: ProjectDetail = {
      ...plain, available: true, worktree: false, path: "~/p/cli", system, configFile: null, designFile: "~/p/cli/DESIGN.md", designModified: null, otherRoots: [], tool: null,
      references: [], vendor: [], adopt: null,
    };
    renderScreen(<ProjectSummary />, at(notes));
    expect(await screen.findByText("Has notes, no design tokens")).toBeInTheDocument();
    expect(screen.queryByText("Has design tokens, no ds.config.json")).not.toBeInTheDocument();
  });
});

describe("DS-4: ?show= takes only its own values", () => {
  it("ignores prototype keys", () => {
    for (const v of ["__proto__", "hasOwnProperty", "toString", "constructor"]) expect(asShow(v)).toBe("all");
    expect(asShow("stale")).toBe("stale");
  });

  it("renders the overview for ?show=__proto__", async () => {
    renderScreen(<Overview />, {
      mock: { "ds.status": status, "ds.parts": parts, "ds.releases": releases, "ds.componentControl": noControl },
      path: "/components?show=__proto__",
      route: "/components",
    });
    expect(await screen.findByRole("link", { name: "portal" })).toBeInTheDocument();
  });
});

describe("DS-7, DS-14: the releases after a version", () => {
  const withNext = {
    ...releases,
    releases: [{ ...releases.releases[0], version: "0.1.13", latest: false, file: null, path: null, projects: 0, usedBy: [] }, ...releases.releases],
  };

  it("stops at the latest release, as Behind counts", () => {
    expect(releasesAfter(withNext.releases, "0.1.10", "0.1.12").map((r) => r.version)).toEqual(["0.1.12", "0.1.11"]);
    expect(releasesAfter(withNext.releases, "0.1.10", null).map((r) => r.version)).toEqual(["0.1.13", "0.1.12", "0.1.11"]);
  });

  it("leaves out a changelog version newer than the latest", async () => {
    renderScreen(<ReleasesScreen />, { mock: { "ds.releases": withNext }, path: "/components/releases?after=0.1.10", route: "/components/releases" });
    expect(await screen.findByRole("link", { name: "0.1.12" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "0.1.13" })).not.toBeInTheDocument();
  });

  it("keeps ?after= when the day is closed", async () => {
    const commits: Commits = { available: true, day: "2026-11-18", in: "the design system", cwd: "~/p/design-system", commits: [] };
    renderScreen(<ReleasesScreen />, {
      mock: { "ds.releases": releases, "ds.commits": commits },
      path: "/components/releases?after=0.1.11&day=2026-11-18",
      route: "/components/releases",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Every day" }));
    expect(await screen.findByRole("heading", { name: "Work on the design system by day" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Releases after 0.1.11" })).toBeInTheDocument();
  });
});

describe("DS-8: a release's project count", () => {
  it("comes from the release while the status cannot be read", async () => {
    renderScreen(<ReleaseScreen />, {
      mock: (cmd) => {
        if (cmd === "ds.status") throw new Error("could not read ~/projects");
        return cmd === "ds.releases" ? releases : {};
      },
      path: "/components/releases/0.1.12",
      route: "/components/releases/:version",
    });
    expect(await screen.findByText(/2 projects are on it\./)).toBeInTheDocument();
    expect(screen.queryByText(/0 projects are on it/)).not.toBeInTheDocument();
  });
});

describe("DS-9: no design/spec.json", () => {
  const noSpec: ProjectDetail = { ...detail, design: null };

  it("still shows the lint findings", async () => {
    renderScreen(<ProjectLint />, at(noSpec, "/lint"));
    expect(await screen.findByText("#7a5af8")).toBeInTheDocument();
    expect(screen.queryByText("The generated tokens are missing")).not.toBeInTheDocument();
  });

  it("still shows the parts used, and says the tokens are missing only for the components table", async () => {
    renderScreen(<ProjectComponents />, at(noSpec, "/components"));
    expect(await screen.findByRole("heading", { name: "Parts used" })).toBeInTheDocument();
    expect(screen.getByText("The generated tokens are missing")).toBeInTheDocument();
  });
});

describe("DS-10: why Upgrade is off", () => {
  it("does not claim the latest when the latest is not known", () => {
    expect(noUpgradeReason({ version: "0.1.12", behind: 0, latest: "0.1.12" })).toBe("Already on 0.1.12, the latest release.");
    expect(noUpgradeReason({ version: "0.1.10", behind: null, latest: null })).toMatch(/latest release is not known/);
    expect(noUpgradeReason({ version: null, behind: null, latest: "0.1.12" })).toMatch(/version in use is not known/);
  });
});

describe("DS-11: ds installed but refused", () => {
  it("turns Sync and Check off with the reason", async () => {
    // As the core answers it: ds did not run, so the files were not checked and nothing suggests a sync.
    const refused: ProjectDetail = {
      ...detail, check: "unknown", stale: false, staleFiles: [], diff: null, suggested: { kind: "open", label: "Open" },
      checkResult: { available: false, reason: "Node is not installed", fix: "brew install node" },
    };
    expect(dsBlocked(refused)).toBe("Node is not installed. brew install node");
    expect(dsBlocked(detail)).toBeNull();
    renderScreen(<ProjectSummary />, at(refused));
    expect(await screen.findByRole("button", { name: "Check" })).toBeDisabled();
    for (const b of screen.getAllByRole("button", { name: "Sync" })) expect(b).toBeDisabled();
  });
});

describe("a project whose ds MacBolt may not run yet", () => {
  it("offers Allow ds, and asks before it is stored", async () => {
    const waiting: ProjectDetail = {
      ...detail, check: "unknown", stale: false, staleFiles: [], diff: null, suggested: { kind: "allow", label: "Allow ds" },
      checkResult: { available: false, needsOk: true, reason: "MacBolt has not run this project's ds yet, and asks you first", fix: "Choose Allow ds if you trust this project. It is asked once." },
    };
    const preview = { effect: "Lets MacBolt run the ds program.", command: "node_modules/.bin/ds check", cwd: null, destructive: true };
    const { calls } = renderScreen(<ProjectSummary />, { ...at(waiting), mock: { "ds.get": waiting, "ds.allow": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) } });
    const [button] = await screen.findAllByRole("button", { name: "Allow ds" });
    await userEvent.click(button);
    expect(await screen.findByText("node_modules/.bin/ds check")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "ds.allow" && c.args.confirm)).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });
});

describe("a project whose ds MacBolt may run", () => {
  it("offers to take that back, and only then", async () => {
    const preview = { effect: "Stops MacBolt running ds.", command: "remove shop from the list", cwd: null, destructive: true };
    const { calls } = renderScreen(<ProjectSummary />, { ...at(detail), mock: { "ds.get": { ...detail, dsAllowed: true }, "ds.allow": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) } });
    await userEvent.click(await screen.findByRole("button", { name: "Stop allowing ds" }));
    expect(await screen.findByText("remove shop from the list")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "ds.allow")!.args).toMatchObject({ id: detail.project, on: false });
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop allowing ds" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "ds.allow" && c.args.confirm && c.args.on === false)).toHaveLength(1));
  });

  it("does not offer it for a project that was never allowed", async () => {
    renderScreen(<ProjectSummary />, at(detail));
    expect(await screen.findByRole("button", { name: "Check" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop allowing ds" })).not.toBeInTheDocument();
  });
});

describe("DS-12, DS-13: the component picker for one project", () => {
  const plan: ControlPlan = {
    project: "shop", newProject: false, ok: true, before: ["billing"], after: ["billing"], added: [], refused: [], warnings: [],
    file: "registry/projects.json", changed: true, diff: "-old\n+new",
  };
  const route = { path: "/components/control/projects/shop", route: "/components/control/projects/:name" };
  const shop = (options: Record<string, unknown>): ControlProject => ({
    available: true, project: "shop", stack: { frontend: "next", backend: "supabase" }, unknown: [], problems: [], entry: control.projects[0],
    components: control.components.map((c) => ({ ...c, state: c.name === "billing" ? "on" : "off", requiredBy: [], options: c.name === "billing" ? options : {} })),
  });

  it("shows a name that is not in the register as a state with a way back", async () => {
    renderScreen(<ControlProjectScreen />, {
      mock: { "ds.componentControl": control, "ds.controlProject": { available: false, project: "nope", reason: "nope is not in the register", fix: "Pick a project." } },
      ...route,
      path: "/components/control/projects/nope",
    });
    expect(await screen.findByText("nope is not in the register")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All projects" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("offers Not set only while nothing is set", async () => {
    const user = userEvent.setup();
    renderScreen(<ControlProjectScreen />, { mock: { "ds.componentControl": control, "ds.controlProject": shop({ mode: "test" }), "ds.controlPlan": plan }, ...route });
    const mode = await screen.findByLabelText("mode");
    expect(within(mode).queryByRole("option", { name: "Not set" })).not.toBeInTheDocument();
    await user.selectOptions(mode, "live");
    expect(within(mode).queryByRole("option", { name: "Not set" })).not.toBeInTheDocument();
  });

  it("lets Not set take back a value picked for an option the register has not set", async () => {
    const user = userEvent.setup();
    const { calls } = renderScreen(<ControlProjectScreen />, { mock: { "ds.componentControl": control, "ds.controlProject": shop({}), "ds.controlPlan": plan }, ...route });
    const mode = await screen.findByLabelText("mode");
    await user.selectOptions(mode, "live");
    await waitFor(() => expect(calls.some((c) => c.cmd === "ds.controlPlan")).toBe(true));
    await user.selectOptions(screen.getByLabelText("mode"), "Not set");
    expect(screen.getByLabelText("mode")).toHaveValue("");
    expect(await screen.findByText("Nothing changed yet")).toBeInTheDocument();
  });

  it("puts an emptied text option back to the value in use and plans nothing", async () => {
    const user = userEvent.setup();
    const withText = { ...control, components: [component("billing", { options: { schema: { type: "string" } } })] };
    const { calls } = renderScreen(<ControlProjectScreen />, { mock: { "ds.componentControl": withText, "ds.controlProject": shop({ schema: "old" }), "ds.controlPlan": plan }, ...route });
    const field = await screen.findByLabelText("schema");
    await user.type(field, "x{Enter}");
    await waitFor(() => expect(calls.some((c) => c.cmd === "ds.controlPlan")).toBe(true));
    await user.clear(screen.getByLabelText("schema"));
    await user.tab();
    await waitFor(() => expect(screen.getByLabelText("schema")).toHaveValue("old"));
    expect(screen.getByText("Nothing changed yet")).toBeInTheDocument();
  });
});
