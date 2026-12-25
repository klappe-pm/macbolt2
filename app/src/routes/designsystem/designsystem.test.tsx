// ds-lint-ignore-file: the colour values and words below are test data shaped like the core's JSON.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { fmt } from "@/components/bolt";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { builtTone } from "./control";
import { detail, noControl, parts, part, plain, releases, status, system } from "./fixtures";
import { Overview } from "./overview";
import { PartScreen } from "./part";
import { ProjectComponents, ProjectLint, ProjectSummary, ProjectTokens, cappedSize } from "./project";
import { ReleaseScreen, ReleasesScreen } from "./releases";
import type { Commits, ProjectDetail } from "./types";

// CodeMirror measures text with ranges; jsdom has none of this. Give it empty measurements so the diff
// editor on the project summary lays itself out quietly (the same shim the config tests use).
const noRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }) as DOMRect;

const overviewMock = { "ds.status": status, "ds.parts": parts, "ds.releases": releases, "ds.componentControl": noControl };

const projectPath = (p: string, tail = "") => `/components/projects/${fmt.enc(p)}${tail}`;

const watchContext = { kind: "project" as const, id: "/Users/me/p/watch", name: "watch", projects: ["/Users/me/p/watch"] };

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("design system overview", () => {
  it("lists every project with its next action, and tones the ones that drifted", async () => {
    renderScreen(<Overview />, { mock: overviewMock });
    const portal = (await screen.findByRole("link", { name: "portal" })).closest("tr")!;
    expect(within(portal).getByRole("button", { name: "Upgrade to 0.1.12" })).toBeInTheDocument();
    expect(within(portal).getByRole("link", { name: "0.1.10" })).toHaveAttribute("href", "/components/releases/0.1.10");
    expect(within(portal.closest("table")!).queryByRole("link", { name: "cli" })).not.toBeInTheDocument();
    expect(portal.className).toContain("bg-warn-soft");
    const watch = screen.getByRole("link", { name: "watch" }).closest("tr")!;
    expect(within(watch).getByRole("button", { name: "Sync" })).toBeInTheDocument();
    expect(within(watch).getByText("Stale")).toBeInTheDocument();
    expect(watch.className).toContain("bg-warn-soft");
    const shop = screen.getByRole("link", { name: "shop" }).closest("tr")!;
    expect(shop.className).not.toContain("bg-warn-soft");
    const cli = screen.getByRole("link", { name: "cli" }).closest("tr")!;
    expect(within(cli).getByRole("button", { name: "Adopt in a terminal" })).toBeInTheDocument();
  });

  it("makes every count a link to the rows behind it", async () => {
    renderScreen(<Overview />, { mock: overviewMock });
    expect(await screen.findByRole("link", { name: "1 behind" })).toHaveAttribute("href", "/components?show=behind");
    expect(screen.getByRole("link", { name: "1 with stale files" })).toHaveAttribute("href", "/components?show=stale");
    expect(screen.getByRole("link", { name: "2 worktrees" })).toHaveAttribute("href", "/projects?state=worktrees");
    const portal = screen.getByRole("link", { name: "portal" }).closest("tr")!;
    // Behind: the releases between 0.1.10 and the latest. Lint: that project's findings. Parts: its components.
    const hrefs = within(portal).getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href")]);
    expect(hrefs).toContainEqual(["2", `/components/releases?after=${fmt.enc("0.1.10")}`]);
    expect(hrefs).toContainEqual(["3", projectPath("/Users/me/p/portal", "/lint")]);
    expect(hrefs.some(([, href]) => href === projectPath("/Users/me/p/portal", "/components"))).toBe(true);
  });

  it("filters the projects with chips kept in the address", async () => {
    renderScreen(<Overview />, { mock: overviewMock, path: "/components?show=stale", route: "/components" });
    expect(await screen.findByRole("link", { name: "watch" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "portal" })).not.toBeInTheDocument();
    const show = within(screen.getByRole("group", { name: "Show" }));
    expect(show.getByRole("button", { name: /Stale files/ })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(show.getByRole("button", { name: /^Behind/ }));
    expect(await screen.findByRole("link", { name: "portal" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "watch" })).not.toBeInTheDocument();
    await userEvent.click(show.getByRole("button", { name: /Lint findings/ }));
    expect(await screen.findByRole("link", { name: "portal" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "shop" })).not.toBeInTheDocument();
  });

  it("shows the shared parts, the releases with their own Latest column, and the honest state of component-control", async () => {
    renderScreen(<Overview />, { mock: overviewMock });
    expect(await screen.findByRole("link", { name: "button" })).toHaveAttribute("href", "/components/parts/button");
    const older = (await screen.findByRole("link", { name: "0.1.11" })).closest("tr")!;
    expect(older).not.toHaveTextContent("Latest");
    const latest = older.parentElement!.querySelector("tr")!;
    expect(within(latest).getByRole("link", { name: "0.1.12" })).toHaveAttribute("href", "/components/releases/0.1.12");
    expect(within(latest).getByText("Latest")).toBeInTheDocument();
    expect(await screen.findByText("component-control is not installed yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open shared-components" })).toBeInTheDocument();
  });

  it("offers the projects without it as two chips", async () => {
    const more = { ...status, projects: [...status.projects, { ...plain, project: "/Users/me/p/notes", projectName: "notes", candidate: false, suggested: null, rank: 3 }] };
    renderScreen(<Overview />, { mock: { ...overviewMock, "ds.status": more }, path: "/components", route: "/components" });
    expect(await screen.findByRole("link", { name: "cli" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "notes" })).not.toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("group", { name: "Which projects" })).getByRole("button", { name: /^All/ }));
    expect(await screen.findByRole("link", { name: "notes" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Projects without it" })).toBeInTheDocument();
  });

  it("opens a project's detail from its row", async () => {
    renderScreen(<Overview />, { mock: overviewMock, path: "/components", route: "/components" });
    expect(await screen.findByRole("link", { name: "portal" })).toHaveAttribute("href", projectPath("/Users/me/p/portal"));
    await userEvent.click(screen.getAllByText("intent", { selector: "td" })[0]);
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
    expect(sent[0].args).toEqual({ id: "/Users/me/p/watch" });
    expect(sent[1].args).toEqual({ id: "/Users/me/p/watch", confirm: true });
  });

  it("asks before an upgrade and shows each exact step", async () => {
    const preview = { effect: "Upgrades portal from 0.1.10 to 0.1.12.", command: "cp -n /p/design-system/releases/klappe-design-system-0.1.12.tgz ./vendor/\nnpm install --save-dev ./vendor/klappe-design-system-0.1.12.tgz", cwd: "~/p/portal", destructive: true };
    const { calls } = renderScreen(<Overview />, { mock: { ...overviewMock, "ds.upgrade": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) } });
    await userEvent.click(await screen.findByRole("button", { name: "Upgrade to 0.1.12" }));
    expect(await screen.findByText(/npm install --save-dev/)).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "ds.upgrade" && c.args.confirm).length).toBe(0);
    expect(calls.find((c) => c.cmd === "ds.upgrade")!.args).toEqual({ id: "/Users/me/p/portal", version: "0.1.12" });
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
  const at = (tail = "") => ({ mock, path: projectPath("/Users/me/p/watch", tail), route: `/components/projects/:id${tail}` });

  it("shows state, source files and actions on the summary", async () => {
    const { calls } = renderScreen(<ProjectSummary />, at());
    expect(await screen.findByRole("heading", { name: "watch" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "ds.get")!.args).toEqual({ id: "/Users/me/p/watch" });
    expect(screen.getByRole("link", { name: "Design system" })).toHaveAttribute("href", "/components");
    const sourceOf = (field: string) => screen.getByRole("rowheader", { name: field }).closest("tr")!.querySelectorAll("td")[1]!;
    expect(sourceOf("Suggested")).toHaveTextContent("ds.get");
    expect(sourceOf("Runs in")).toHaveTextContent("ds.get");
    expect(screen.getAllByRole("button", { name: "Sync" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Check" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Open DESIGN.md" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Upgrade" })).toBeDisabled();
    expect(screen.getByText("warning: var(--x) was resolved from src/app.css")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Tokens/ })).toHaveAttribute("href", projectPath("/Users/me/p/watch", "/tokens"));
  });

  it("opens a source file through inspect.open after the core previews it", async () => {
    useUi.setState({ context: watchContext });
    const { calls } = renderScreen(<ProjectSummary />, { ...at(), mock: { ...mock, "inspect.open": { done: true, ok: true, message: "Opened" } } });
    const source = await screen.findByRole("button", { name: "~/p/watch/web/package.json" });
    await userEvent.click(source);
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.open")?.args).toMatchObject({ path: "~/p/watch/web/package.json" }));
    // A command is a source too, but not one that opens.
    expect(screen.getAllByText("node_modules/.bin/ds check").length).toBeGreaterThan(0);
    expect(screen.queryAllByRole("button", { name: "node_modules/.bin/ds check" })).toHaveLength(0);
  });

  it("shows what Sync would change when the generated files are stale", async () => {
    renderScreen(<ProjectSummary />, at());
    expect(await screen.findByText(/What Sync would change in design\/ds.css/)).toBeInTheDocument();
    expect(screen.getByText("node_modules/.bin/ds diff")).toBeInTheDocument();
  });

  it("splits the lint counts into rows that lead to the findings of that kind", async () => {
    renderScreen(<ProjectSummary />, at());
    const colours = (await screen.findByText("Hardcoded colours")).closest("tr")!;
    expect(within(colours).getByRole("link", { name: "1" })).toHaveAttribute("href", projectPath("/Users/me/p/watch", "/lint?kind=color"));
    const copy = screen.getByText("Hardcoded copy").closest("tr")!;
    expect(within(copy).getByRole("link", { name: "1" })).toHaveAttribute("href", projectPath("/Users/me/p/watch", "/lint?kind=copy"));
    // The suggested row carries the core's suggestion as its value and the same action beside it.
    const suggested = screen.getAllByText("Suggested", { selector: "th, td" })[0].closest("tr")!;
    expect(within(suggested).getByRole("button", { name: "Sync" })).toBeInTheDocument();
  });

  it("lists every package.json that references the design system", async () => {
    renderScreen(<ProjectSummary />, at());
    const row = (await screen.findByText("file:vendor/klappe-design-system-0.1.12.tgz")).closest("tr")!;
    expect(within(row).getByText("devDependencies")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Open file" })).toBeInTheDocument();
  });

  it("links a behind count to the releases after the version in use", async () => {
    const behindDetail: ProjectDetail = { ...detail, behind: 2, version: "0.1.10", upgradeTo: "0.1.12" };
    renderScreen(<ProjectSummary />, { ...at(), mock: { "ds.get": behindDetail } });
    expect(await screen.findByRole("link", { name: "2 releases" })).toHaveAttribute("href", `/components/releases?after=${fmt.enc("0.1.10")}`);
  });

  it("lists the commits of one day when a day is in the address", async () => {
    const commits: Commits = { available: true, day: "2026-12-01", in: "watch", cwd: "~/p/watch/web", commits: [{ hash: "abc1234", date: "2026-12-01T10:00:00Z", day: "2026-12-01", subject: "design: new blue" }] };
    const { calls } = renderScreen(<ProjectSummary />, { ...at(), mock: { ...mock, "ds.commits": commits }, path: projectPath("/Users/me/p/watch", "?day=2026-12-01") });
    expect(await screen.findByText("design: new blue")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "ds.commits")?.args).toEqual({ day: "2026-12-01", id: "/Users/me/p/watch" });
    expect(screen.getByRole("button", { name: "Every day" })).toBeInTheDocument();
  });

  it("opens DESIGN.md as a launch in the project's own context, without asking", async () => {
    const { calls } = renderScreen(<ProjectSummary />, { ...at(), mock: { ...mock, "ds.openDesign": { done: true, ok: true, message: "Opened" } } });
    await userEvent.click((await screen.findAllByRole("button", { name: "Open DESIGN.md" }))[0]);
    await waitFor(() => expect(calls.find((c) => c.cmd === "ds.openDesign")?.args).toMatchObject({ id: "/Users/me/p/watch", context: { kind: "project", id: "/Users/me/p/watch" } }));
    expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument();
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
    expect(sample).toHaveAttribute("aria-hidden");
    const spacing = screen.getByRole("table", { name: "Spacing" });
    expect(within(spacing).getByText("8px")).toBeInTheDocument();
    expect(spacing.querySelector(".bg-act")).toBeNull();
    expect(within(screen.getByRole("table", { name: "Radius" })).getByText("6px")).toBeInTheDocument();
  });

  it("caps a display-size sample so one row does not tower over the rest", () => {
    expect(cappedSize("1.0625rem")).toBe("1.0625rem");
    expect(cappedSize("4rem")).toBe("40px");
    expect(cappedSize("64px")).toBe("40px");
    expect(cappedSize("2.5em")).toBe("2.5em");
    expect(cappedSize("clamp(1rem, 2vw, 3rem)")).toBe("clamp(1rem, 2vw, 3rem)");
    expect(cappedSize(null)).toBeUndefined();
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

  it("filters the findings by kind and by file from the address", async () => {
    renderScreen(<ProjectLint />, { ...at("/lint"), path: projectPath("/Users/me/p/watch", "/lint?kind=copy") });
    expect(await screen.findByText("Close")).toBeInTheDocument();
    expect(screen.queryByText("#7a5af8")).not.toBeInTheDocument();
    const kind = within(screen.getByRole("group", { name: "Kind" }));
    expect(kind.getByRole("button", { name: /^Copy/ })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(kind.getByRole("button", { name: /^Colours/ }));
    expect(await screen.findByText("#7a5af8")).toBeInTheDocument();
    expect(screen.queryByText("Close")).not.toBeInTheDocument();
  });

  it("shows one file's findings when a bar is picked, with the way back", async () => {
    renderScreen(<ProjectLint />, { ...at("/lint"), path: projectPath("/Users/me/p/watch", "/lint?file=src/page.tsx") });
    expect(await screen.findByRole("heading", { name: "Lint findings in src/page.tsx" })).toBeInTheDocument();
    expect(screen.getByText("Close")).toBeInTheDocument();
    expect(screen.queryByText("#7a5af8")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All files" })).toBeInTheDocument();
  });

  it("says when ds lint could not run", async () => {
    const off = { ...detail, lint: null, lintResult: { available: false, reason: "The design system is not installed in this project, so ds cannot run", fix: "Install the project's packages." } };
    renderScreen(<ProjectLint />, { ...at("/lint"), mock: { "ds.get": off } });
    expect(await screen.findByText("The design system is not installed in this project, so ds cannot run")).toBeInTheDocument();
  });

  it("shows how to adopt, with a button that runs it in a terminal, when the project does not use the design system", async () => {
    const not: ProjectDetail = {
      ...plain, available: true, worktree: false, path: "~/p/cli", system, configFile: null, designFile: null, designModified: null, otherRoots: [], tool: null,
      references: [], vendor: [], adopt: { command: "mkdir -p vendor && cp /p/design-system/releases/klappe-design-system-0.1.12.tgz vendor/ && npm install --save-dev ./vendor/klappe-design-system-0.1.12.tgz && npx ds init", cwd: "~/p/cli" },
    };
    const preview = { effect: "Opens Terminal in ~/p/cli and adopts @klappe/design-system 0.1.12.", command: "cd /p/cli && mkdir -p vendor && npx ds init", cwd: "~/p/cli", destructive: true };
    useUi.setState({ context: { kind: "project", id: "/Users/me/p/cli", name: "cli", projects: ["/Users/me/p/cli"] } });
    const { calls } = renderScreen(<ProjectSummary />, { mock: { "ds.get": not, "ds.adopt": { preview } }, path: projectPath("/Users/me/p/cli"), route: "/components/projects/:id" });
    expect(await screen.findByText("This project does not use the design system yet.")).toBeInTheDocument();
    expect(screen.getByLabelText("The adoption command")).toHaveTextContent(/npx ds init/);
    expect(screen.queryByRole("button", { name: "Sync" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Adopt in a terminal" }));
    expect(await screen.findByText(/cd \/p\/cli && mkdir -p vendor/)).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "ds.adopt" && c.args.confirm).length).toBe(0);
  });

  it("shows nothing to do, and no button, when the core suggests only opening DESIGN.md", async () => {
    const fine: ProjectDetail = { ...detail, check: "current", stale: false, staleFiles: [], suggested: { kind: "open", label: "Open" }, readAt: "2026-12-24T09:59:00Z", cached: true };
    renderScreen(<ProjectSummary />, { ...at(), mock: { "ds.get": fine } });
    const suggested = (await screen.findByText("Nothing to do")).closest("tr")!;
    expect(within(suggested).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText(/remembered for five minutes/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Read again" })).toBeInTheDocument();
  });

  it("treats a project that is not on this Mac as a state with a way back", async () => {
    renderScreen(<ProjectSummary />, {
      mock: { "ds.get": { available: false, id: "/Users/me/p/nope", reason: "/Users/me/p/nope is not one of your projects", fix: "Pick a project from the design system list." } },
      path: projectPath("/Users/me/p/nope"),
      route: "/components/projects/:id",
    });
    expect(await screen.findByText("/Users/me/p/nope is not one of your projects")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All projects" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the error when the project cannot be read", async () => {
    renderScreen(<ProjectSummary />, {
      mock: () => {
        throw new Error("/Users/me/p/nope is not one of your projects");
      },
      path: projectPath("/Users/me/p/nope"),
      route: "/components/projects/:id",
    });
    expect(await screen.findByText("/Users/me/p/nope is not one of your projects")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("design system part", () => {
  const at = { path: "/components/parts/button", route: "/components/parts/:id" };

  it("shows what the part renders, who uses it, its commits and its source", async () => {
    const { calls } = renderScreen(<PartScreen />, { mock: { "ds.part": part }, ...at });
    expect(await screen.findByText("contained, outlined, text")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "ds.part")!.args).toEqual({ id: "button" });
    expect(screen.getByText("@klappe/design-system/parts/button")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "shop" })).toHaveAttribute("href", projectPath("/Users/me/p/shop"));
    expect(screen.getByRole("button", { name: "See its components" })).toBeInTheDocument();
    // The last change is one row, when it was is another, and every commit is in the table.
    expect(screen.getAllByText("feat(design): adopt intent as the shared visual preset").length).toBe(2);
    expect(screen.getByText("fix(button): keep the outline on focus")).toBeInTheDocument();
    expect(screen.getByText("git show 76db299")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "~/p/design-system/src/parts/button.tsx" }).length).toBeGreaterThan(0);
  });

  it("lists one day's commits to the part when a day is in the address", async () => {
    const commits: Commits = { available: true, day: "2026-11-15", in: "the part button", cwd: "~/p/design-system", commits: [part.commits[1]] };
    const { calls } = renderScreen(<PartScreen />, { mock: { "ds.part": part, "ds.commits": commits }, ...at, path: "/components/parts/button?day=2026-11-15" });
    expect(await screen.findByRole("heading", { name: /Commits on/ })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "ds.commits")?.args).toEqual({ day: "2026-11-15", part: "button" });
    expect(await screen.findByText("fix(button): keep the outline on focus")).toBeInTheDocument();
    // The day's table replaces the full list; the Last change row still names the newest commit.
    expect(screen.queryByRole("heading", { name: "Commits" })).not.toBeInTheDocument();
    expect(screen.getAllByText("feat(design): adopt intent as the shared visual preset")).toHaveLength(1);
  });

  it("says when no project uses it", async () => {
    renderScreen(<PartScreen />, { mock: { "ds.part": { ...part, usage: [] } }, ...at });
    expect(await screen.findByText("No project uses this part")).toBeInTheDocument();
  });

  it("treats an unknown part as a state with a way back, not a failure", async () => {
    renderScreen(<PartScreen />, { mock: { "ds.part": { available: false, id: "nope", reason: "nope is not a part of the design system", fix: "Pick a part from the list of shared parts." } }, path: "/components/parts/nope", route: "/components/parts/:id" });
    expect(await screen.findByText("nope is not a part of the design system")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All parts" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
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

  it("shows only the releases after a version, and the commits of one day", async () => {
    const { unmount } = renderScreen(<ReleasesScreen />, { mock: { "ds.releases": releases }, path: "/components/releases?after=0.1.11", route: "/components/releases" });
    expect(await screen.findByRole("heading", { name: "Releases after 0.1.11" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "0.1.12" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "0.1.11" })).not.toBeInTheDocument();
    unmount();
    const commits: Commits = { available: true, day: "2026-11-18", in: "the design system", cwd: "~/p/design-system", commits: [{ hash: "76db299", date: "2026-11-18T08:16:26-08:00", day: "2026-11-18", subject: "release 0.1.12" }] };
    const { calls } = renderScreen(<ReleasesScreen />, { mock: { "ds.releases": releases, "ds.commits": commits }, path: "/components/releases?day=2026-11-18", route: "/components/releases" });
    expect(await screen.findByText("release 0.1.12")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "ds.commits")?.args).toEqual({ day: "2026-11-18" });
    expect(screen.getByRole("button", { name: "Every day" })).toBeInTheDocument();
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
    // The field is "Latest" and its value is the Latest tag: two in one row.
    const latestRow = screen.getAllByText("Latest").map((e) => e.closest("tr")!).find((tr) => within(tr).getAllByText("Latest").length === 2);
    expect(latestRow).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "~/p/design-system/CHANGELOG.md" }).length).toBeGreaterThan(0);
  });

  it("shows the error in both project tables when the status cannot be read", async () => {
    renderScreen(<ReleaseScreen />, {
      mock: (cmd) => {
        if (cmd === "ds.status") throw new Error("could not read ~/projects");
        return cmd === "ds.releases" ? releases : {};
      },
      path: "/components/releases/0.1.12",
      route: "/components/releases/:version",
    });
    expect((await screen.findAllByText("could not read ~/projects")).length).toBe(2);
    expect(screen.queryByText("No project is on an older version")).not.toBeInTheDocument();
  });

  it("says when a version does not exist", async () => {
    renderScreen(<ReleaseScreen />, { mock: { "ds.releases": releases, "ds.status": status }, path: "/components/releases/9.9.9", route: "/components/releases/:version" });
    expect(await screen.findByText("There is no release 9.9.9")).toBeInTheDocument();
  });
});

describe("component status tones", () => {
  it("colour a status only when it knows what the word means", () => {
    expect(builtTone("planned")).toBe("warn");
    expect(builtTone("started")).toBe("act");
    expect(builtTone("built")).toBe("go");
    expect(builtTone("")).toBe("none");
    expect(builtTone("archived")).toBe("none");
  });
});
