// ds-lint-ignore-file: the colour values and words below are test data shaped like the core's JSON.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { fmt } from "@/components/bolt";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { Overview } from "./overview";
import { PartScreen } from "./part";
import { ProjectComponents, ProjectLint, ProjectSummary, ProjectTokens } from "./project";
import { ReleaseScreen, ReleasesScreen } from "./releases";
import type { ComponentControl } from "./control-types";
import type { PartDetail, Parts, ProjectDetail, ProjectRow, Releases, Status } from "./types";

const system = { available: true, repo: "/p/design-system", repoName: "design-system", path: "~/p/design-system", latest: "0.1.12", versions: ["0.1.12", "0.1.11", "0.1.10"] };

function row(over: Partial<ProjectRow>): ProjectRow {
  return {
    project: "/p/shop", projectName: "shop", dsRoot: "~/p/shop", dsDir: ".", state: "adopted", adopted: true, candidate: false,
    version: "0.1.12", installed: "0.1.12", latest: "0.1.12", behind: 0, preset: "intent", lastSync: "2026-12-01T19:18:00Z",
    check: "current", stale: false, staleFiles: [], checkReason: null, lint: 0, lintColors: 0, lintCopy: 0, parts: 2, components: 3,
    imports: 4, filesScanned: 20, suggested: { kind: "open", label: "Open" }, rank: 1, partUsage: [],
    ...over,
  };
}

const behind = row({
  project: "/p/portal", projectName: "portal", version: "0.1.10", installed: "0.1.10", behind: 2, rank: 0,
  suggested: { kind: "upgrade", label: "Upgrade to 0.1.12", version: "0.1.12" },
});
const stale = row({
  project: "/p/watch", projectName: "watch", dsRoot: "~/p/watch/web", dsDir: "web", check: "stale", stale: true, staleFiles: ["design/ds.css"], rank: 0,
  suggested: { kind: "sync", label: "Sync" },
});
const current = row({});
const plain = row({
  project: "/p/cli", projectName: "cli", state: "none", adopted: false, candidate: true, version: null, installed: null, behind: null, preset: null,
  lastSync: null, check: null, stale: null, lint: null, lintColors: null, lintCopy: null, parts: null, components: null, imports: null,
  suggested: { kind: "adopt", label: "Adopt" }, rank: 2,
});

const status: Status = {
  available: true, reason: null, fix: null, system, latest: "0.1.12", projects: [behind, stale, current, plain],
  counts: { projects: 4, adopted: 3, behind: 1, stale: 1 }, worktreesHidden: 2, readAt: "2026-12-24T10:00:00Z", cached: false,
};

const parts: Parts = {
  available: true, system,
  parts: [
    { id: "button", file: "src/parts/button.tsx", kind: "renderer", materials: ["Button"], renders: "Button", exports: ["button", "ButtonPart"], summary: "Part renderer for Button", usedBy: 2, declared: 9, uses: 14, changed: "2026-11-18T08:16:26-08:00" },
    { id: "core", file: "src/parts/core.tsx", kind: "helper", materials: [], renders: "", exports: ["createPart"], summary: "What every Part shares", usedBy: 0, declared: 0, uses: 0, changed: null },
  ],
};

const releases: Releases = {
  available: true, system, latest: "0.1.12", changelogFile: "~/p/design-system/CHANGELOG.md", releasesDir: "~/p/design-system/releases",
  releases: [
    { version: "0.1.12", latest: true, file: "releases/klappe-design-system-0.1.12.tgz", path: "~/p/design-system/releases/klappe-design-system-0.1.12.tgz", size: 423906, date: "2026-11-18T08:16:26-08:00", dateFrom: "git log CHANGELOG.md", breaking: false, sections: "Fixed", notes: "### Fixed\n\n- Checkboxes keep their contrast.", projects: 2, usedBy: [{ project: "/p/shop", projectName: "shop" }] },
    { version: "0.1.11", latest: false, file: null, path: null, size: null, date: "2026-11-15T10:00:00Z", dateFrom: "git log CHANGELOG.md", breaking: true, sections: "Fixed, Added, Breaking", notes: "### Breaking\n\n- hub.config.json is no longer read.", projects: 0, usedBy: [] },
  ],
  commitsByDay: [{ day: "2026-11-15", commits: 3 }, { day: "2026-11-18", commits: 1 }],
};

const noControl: ComponentControl = { available: false, reason: "component-control is not installed yet", fix: "The shared-components checkout has no component-control folder yet.", checkout: "~/p/shared-components", project: "/p/shared-components", components: [], projects: [] };

const overviewMock = { "ds.status": status, "ds.parts": parts, "ds.releases": releases, "ds.componentControl": noControl };

const detail: ProjectDetail = {
  ...stale,
  available: true, worktree: false, path: "~/p/watch", system, configFile: "~/p/watch/web/ds.config.json", designFile: "~/p/watch/DESIGN.md",
  designModified: "2026-12-20T10:00:00Z", otherRoots: [], tool: "~/p/watch/web/node_modules/.bin/ds",
  references: [{ file: "~/p/watch/web/package.json", section: "devDependencies", spec: "file:vendor/klappe-design-system-0.1.12.tgz", version: "0.1.12" }],
  vendor: [{ version: "0.1.12", file: "klappe-design-system-0.1.12.tgz", path: "~/p/watch/web/vendor/klappe-design-system-0.1.12.tgz", size: 423906, modified: "2026-12-01T19:18:00Z", inUse: true }],
  design: {
    name: "Watch", description: null, spacingUnit: "4px",
    colors: [{ name: "blue", value: "#1456f0", roles: ["primary"], role: "primary" }, { name: "paper", value: "#ffffff", roles: ["surface", "on-primary"], role: "surface, on-primary" }],
    roles: [{ role: "primary", light: "#1456f0", dark: "#6f9bff", from: "blue" }, { role: "surface", light: "#ffffff", dark: "#0d1420", from: "paper" }],
    typography: [{ name: "title-medium", fontFamily: null, fontSize: "1.0625rem", fontWeight: "800", lineHeight: null, letterSpacing: null }, { name: "code", fontFamily: "Menlo, monospace", fontSize: "0.75rem", fontWeight: null, lineHeight: null, letterSpacing: null }],
    spacing: [{ name: "small", value: "8px" }],
    rounded: [{ name: "medium", value: "6px" }],
    components: [
      { name: "button-primary", material: "Button", variant: "contained", part: "button", state: null, base: null, global: true, modifier: false, label: null, properties: 6 },
      { name: "tag", material: "Badge", variant: null, part: null, state: null, base: null, global: false, modifier: false, label: null, properties: 2 },
    ],
  },
  diff: null,
  checkResult: { available: true, state: "stale", ok: false, stale: ["design/ds.css"], warnings: ["var(--x) was resolved from src/app.css"], errors: [], output: "stale: design/ds.css", command: "node_modules/.bin/ds check", cwd: "~/p/watch/web" },
  lintResult: {
    available: true, count: 2, colors: 1, copy: 1, summary: "2 findings (1 colors, 1 copy)", command: "node_modules/.bin/ds lint",
    findings: [
      { id: "src/app.css:7:0", file: "src/app.css", line: 7, kind: "color", text: "#7a5af8" },
      { id: "src/page.tsx:12:1", file: "src/page.tsx", line: 12, kind: "copy", text: "Close" },
    ],
  },
  partsUsed: [
    { name: "button", part: "button", declared: 1, named: 3, mui: 5, imports: 0, uses: 8 },
    { name: "Badge", part: null, declared: 1, named: 0, mui: 0, imports: 0, uses: 0 },
  ],
  files: [
    { kind: "source", label: "DESIGN.md (source)", path: "~/p/watch/DESIGN.md", file: "~/p/watch/DESIGN.md", exists: true, modified: "2026-12-20T10:00:00Z", size: 4000, stale: false },
    { kind: "spec", label: "Tokens as JSON", path: "~/p/watch/web/design/spec.json", file: "design/spec.json", exists: true, modified: "2026-12-01T19:18:00Z", size: 2944, stale: false },
    { kind: "css", label: "CSS variables", path: "~/p/watch/web/design/ds.css", file: "design/ds.css", exists: true, modified: "2026-12-01T19:18:00Z", size: 4326, stale: true },
  ],
  history: [{ day: "2026-12-01", commits: 2 }],
  upgradeTo: null,
};

const projectPath = (p: string, tail = "") => `/components/projects/${fmt.enc(p)}${tail}`;

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("design system overview", () => {
  it("lists every project with its next action, and tones the ones that drifted", async () => {
    renderScreen(<Overview />, { mock: overviewMock });
    const portal = (await screen.findByRole("link", { name: "portal" })).closest("tr")!;
    expect(within(portal).getByRole("button", { name: "Upgrade to 0.1.12" })).toBeInTheDocument();
    expect(within(portal).getByText("0.1.10")).toBeInTheDocument();
    expect(within(portal.closest("table")!).queryByRole("link", { name: "cli" })).not.toBeInTheDocument();
    expect(portal.className).toContain("bg-warn-soft");
    const watch = screen.getByRole("link", { name: "watch" }).closest("tr")!;
    expect(within(watch).getByRole("button", { name: "Sync" })).toBeInTheDocument();
    expect(within(watch).getByText("Stale")).toBeInTheDocument();
    expect(watch.className).toContain("bg-warn-soft");
    const shop = screen.getByRole("link", { name: "shop" }).closest("tr")!;
    expect(shop.className).not.toContain("bg-warn-soft");
    const cli = screen.getByRole("link", { name: "cli" }).closest("tr")!;
    expect(within(cli).getByRole("button", { name: "Adopt" })).toBeInTheDocument();
    expect(screen.getByText(/3 of 4 projects use it, 1 behind, 1 with stale files/)).toBeInTheDocument();
    expect(screen.getByText(/2 worktrees left out/)).toBeInTheDocument();
  });

  it("shows the shared parts, the releases and the honest state of component-control", async () => {
    renderScreen(<Overview />, { mock: overviewMock });
    expect(await screen.findByRole("link", { name: "button" })).toHaveAttribute("href", "/components/parts/button");
    expect(await screen.findByRole("link", { name: "0.1.11" })).toHaveAttribute("href", "/components/releases/0.1.11");
    expect(await screen.findByText("component-control is not installed yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open shared-components" })).toBeInTheDocument();
  });

  it("opens a project's detail from its row", async () => {
    renderScreen(<Overview />, { mock: overviewMock, path: "/components", route: "/components" });
    expect(await screen.findByRole("link", { name: "portal" })).toHaveAttribute("href", projectPath("/p/portal"));
    await userEvent.click(screen.getByText("0.1.10"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("previews a sync, then runs it, when Sync is pressed", async () => {
    const preview = { effect: "Rewrites the generated design files of watch.", command: "node_modules/.bin/ds sync", cwd: "~/p/watch/web", destructive: false };
    const { calls } = renderScreen(<Overview />, {
      mock: { ...overviewMock, "ds.sync": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "ds sync: wrote design/ds.css" } : { preview }) },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Sync" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "ds.sync").length).toBe(2));
    const sent = calls.filter((c) => c.cmd === "ds.sync");
    expect(sent[0].args).toEqual({ id: "/p/watch" });
    expect(sent[1].args).toEqual({ id: "/p/watch", confirm: true });
  });

  it("asks before an upgrade and shows each exact step", async () => {
    const preview = { effect: "Upgrades portal from 0.1.10 to 0.1.12.", command: "cp -n /p/design-system/releases/klappe-design-system-0.1.12.tgz ./vendor/\nnpm install --save-dev ./vendor/klappe-design-system-0.1.12.tgz", cwd: "~/p/portal", destructive: true };
    const { calls } = renderScreen(<Overview />, { mock: { ...overviewMock, "ds.upgrade": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) } });
    await userEvent.click(await screen.findByRole("button", { name: "Upgrade to 0.1.12" }));
    expect(await screen.findByText(/npm install --save-dev/)).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "ds.upgrade" && c.args.confirm).length).toBe(0);
    expect(calls.find((c) => c.cmd === "ds.upgrade")!.args).toEqual({ id: "/p/portal", version: "0.1.12" });
  });

  it("says so when no project is found", async () => {
    renderScreen(<Overview />, { mock: { ...overviewMock, "ds.status": { ...status, projects: [], counts: { projects: 0, adopted: 0, behind: 0, stale: 0 } } } });
    expect(await screen.findByText("No projects found")).toBeInTheDocument();
  });

  it("says what is missing when the design system checkout is not on this Mac", async () => {
    const missing = { available: false, reason: "The design system checkout was not found", fix: "Clone klappe-pm/design-system into a projects folder." };
    renderScreen(<Overview />, {
      mock: {
        "ds.status": { ...status, ...missing, system: null, latest: null, projects: [plain], counts: { projects: 1, adopted: 0, behind: 0, stale: 0 } },
        "ds.parts": { ...missing, parts: [] },
        "ds.releases": { ...missing, releases: [], commitsByDay: [] },
        "ds.componentControl": { ...noControl, checkout: null, project: null },
      },
    });
    expect((await screen.findAllByText("The design system checkout was not found")).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Clone klappe-pm/design-system into a projects folder.").length).toBeGreaterThan(0);
    expect(await screen.findByRole("link", { name: "cli" })).toBeInTheDocument();
  });

  it("shows the error and a retry when the core fails", async () => {
    renderScreen(<Overview />, {
      mock: (cmd) => {
        if (cmd === "ds.status") throw new Error("could not read ~/projects");
        return overviewMock[cmd as keyof typeof overviewMock] ?? {};
      },
    });
    expect(await screen.findByText("could not read ~/projects")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("design system project", () => {
  const mock = { "ds.get": detail };
  const at = (tail = "") => ({ mock, path: projectPath("/p/watch", tail), route: `/components/projects/:id${tail}` });

  it("shows state, source files and actions on the summary", async () => {
    const { calls } = renderScreen(<ProjectSummary />, at());
    expect(await screen.findByRole("heading", { name: "watch" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "ds.get")!.args).toEqual({ id: "/p/watch" });
    expect(screen.getByRole("link", { name: "Design system" })).toHaveAttribute("href", "/components");
    expect(screen.getByText("~/p/watch/web/package.json (devDependencies)")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Sync" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Check" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Open DESIGN.md" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Upgrade" })).toBeDisabled();
    expect(screen.getByText("warning: var(--x) was resolved from src/app.css")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Tokens/ })).toHaveAttribute("href", projectPath("/p/watch", "/tokens"));
  });

  it("opens DESIGN.md as a launch, so it asks for a context first", async () => {
    const { calls } = renderScreen(<ProjectSummary />, at());
    await userEvent.click((await screen.findAllByRole("button", { name: "Open DESIGN.md" }))[0]);
    expect(await screen.findByText("Which context should this run in?")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "ds.openDesign")).toBe(false);
  });

  it("draws real swatches, the type scale in its own size, spacing and radius", async () => {
    renderScreen(<ProjectTokens />, at("/tokens"));
    const swatch = await screen.findByRole("img", { name: "blue: #1456f0" });
    expect(swatch.style.background).toBe("rgb(20, 86, 240)");
    expect(screen.getByRole("img", { name: "primary dark: #6f9bff" })).toBeInTheDocument();
    const colours = screen.getByRole("table", { name: "Colours" });
    expect(within(colours).getByText("surface, on-primary")).toBeInTheDocument();
    const type = screen.getByRole("table", { name: "Type scale" });
    const sample = within(type).getAllByText("Watch 0123")[0];
    expect(sample.style.fontSize).toBe("1.0625rem");
    expect(sample.style.fontWeight).toBe("800");
    expect(within(screen.getByRole("table", { name: "Spacing" })).getByText("8px")).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "Radius" })).getByText("6px")).toBeInTheDocument();
  });

  it("links components and parts used to the shared part", async () => {
    renderScreen(<ProjectComponents />, at("/components"));
    expect(await screen.findByText("button-primary")).toBeInTheDocument();
    const links = screen.getAllByRole("link", { name: "button" });
    expect(links.length).toBe(2);
    for (const link of links) expect(link).toHaveAttribute("href", "/components/parts/button");
    expect(screen.getByText("Material UI only")).toBeInTheDocument();
  });

  it("lists lint findings with the file, the line and what was found", async () => {
    renderScreen(<ProjectLint />, at("/lint"));
    const css = (await screen.findByText("#7a5af8")).closest("tr")!;
    expect(within(css).getByText("src/app.css")).toBeInTheDocument();
    expect(within(css).getByText("7")).toBeInTheDocument();
    expect(within(css).getByText("Colour")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Open file" }).length).toBe(2);
  });

  it("says when ds lint could not run", async () => {
    const off = { ...detail, lint: null, lintResult: { available: false, reason: "The design system is not installed in this project, so ds cannot run", fix: "Install the project's packages." } };
    renderScreen(<ProjectLint />, { ...at("/lint"), mock: { "ds.get": off } });
    expect(await screen.findByText("The design system is not installed in this project, so ds cannot run")).toBeInTheDocument();
  });

  it("shows how to adopt when the project does not use the design system", async () => {
    const not: ProjectDetail = {
      ...plain, available: true, worktree: false, path: "~/p/cli", system, configFile: null, designFile: null, designModified: null, otherRoots: [], tool: null,
      references: [], vendor: [], adopt: { command: "mkdir -p vendor && cp /p/design-system/releases/klappe-design-system-0.1.12.tgz vendor/ && npm install --save-dev ./vendor/klappe-design-system-0.1.12.tgz && npx ds init", cwd: "~/p/cli" },
    };
    renderScreen(<ProjectSummary />, { mock: { "ds.get": not }, path: projectPath("/p/cli"), route: "/components/projects/:id" });
    expect(await screen.findByText("This project does not use the design system yet.")).toBeInTheDocument();
    expect(screen.getByText(/npx ds init/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sync" })).not.toBeInTheDocument();
  });

  it("shows the error when the project is not known", async () => {
    renderScreen(<ProjectSummary />, {
      mock: () => {
        throw new Error("/p/nope is not one of your projects");
      },
      path: projectPath("/p/nope"),
      route: "/components/projects/:id",
    });
    expect(await screen.findByText("/p/nope is not one of your projects")).toBeInTheDocument();
  });
});

describe("design system part", () => {
  const part: PartDetail = {
    available: true, id: "button", file: "src/parts/button.tsx", path: "~/p/design-system/src/parts/button.tsx", repo: "/p/design-system", kind: "renderer",
    summary: "Part renderer for Button", materials: ["Button"], exports: ["button", "ButtonPart"], reads: ["props", "label", "variant"], variants: ["contained", "outlined", "text"],
    imports: ["@mui/material/Button", "./core.js"], entry: "@klappe/design-system/parts/button", source: "export const button = {}\n", size: 714, modified: "2026-12-01T19:15:00Z",
    usage: [{ project: "/p/shop", projectName: "shop", version: "0.1.12", declared: 9, named: 1, mui: 4, imports: 0, uses: 5 }],
    commits: [{ hash: "76db299", date: "2026-11-18T08:16:26-08:00", subject: "feat(design): adopt intent as the shared visual preset" }],
    history: [{ day: "2026-11-18", commits: 1 }],
  };

  it("shows what the part renders, who uses it and its source", async () => {
    const { calls } = renderScreen(<PartScreen />, { mock: { "ds.part": part }, path: "/components/parts/button", route: "/components/parts/:id" });
    expect(await screen.findByText("contained, outlined, text")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "ds.part")!.args).toEqual({ id: "button" });
    expect(screen.getByText("@klappe/design-system/parts/button")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "shop" })).toHaveAttribute("href", projectPath("/p/shop"));
    expect(screen.getByText(/feat\(design\): adopt intent/)).toBeInTheDocument();
  });

  it("says when no project uses it", async () => {
    renderScreen(<PartScreen />, { mock: { "ds.part": { ...part, usage: [] } }, path: "/components/parts/button", route: "/components/parts/:id" });
    expect(await screen.findByText("No project uses this part")).toBeInTheDocument();
  });
});

describe("design system releases", () => {
  it("lists releases and leads to each one", async () => {
    renderScreen(<ReleasesScreen />, { mock: { "ds.releases": releases }, path: "/components/releases", route: "/components/releases" });
    const latest = (await screen.findByRole("link", { name: "0.1.12" })).closest("tr")!;
    expect(within(latest).getByText("Latest")).toBeInTheDocument();
    expect(within(latest).getByText("414 KB")).toBeInTheDocument();
    const older = screen.getByRole("link", { name: "0.1.11" }).closest("tr")!;
    expect(within(older).getByText("Breaking")).toBeInTheDocument();
    await userEvent.click(within(older).getByText("Fixed, Added, Breaking"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("shows the empty and the unavailable state", async () => {
    const { unmount } = renderScreen(<ReleasesScreen />, { mock: { "ds.releases": { ...releases, releases: [], commitsByDay: [] } } });
    expect(await screen.findByText("No releases yet")).toBeInTheDocument();
    unmount();
    renderScreen(<ReleasesScreen />, { mock: { "ds.releases": { available: false, reason: "The design system checkout was not found", fix: "Clone it.", releases: [], commitsByDay: [] } } });
    expect(await screen.findByText("The design system checkout was not found")).toBeInTheDocument();
  });

  it("shows one release with the projects on it and the ones that can upgrade to it", async () => {
    renderScreen(<ReleaseScreen />, { mock: { "ds.releases": releases, "ds.status": status }, path: "/components/releases/0.1.12", route: "/components/releases/:version" });
    expect(await screen.findByRole("heading", { name: "Release 0.1.12" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "shop" })).toBeInTheDocument();
    const portal = screen.getByRole("link", { name: "portal" }).closest("tr")!;
    expect(within(portal).getByRole("button", { name: "Upgrade to 0.1.12" })).toBeInTheDocument();
  });

  it("says when a version does not exist", async () => {
    renderScreen(<ReleaseScreen />, { mock: { "ds.releases": releases, "ds.status": status }, path: "/components/releases/9.9.9", route: "/components/releases/:version" });
    expect(await screen.findByText("There is no release 9.9.9")).toBeInTheDocument();
  });
});
