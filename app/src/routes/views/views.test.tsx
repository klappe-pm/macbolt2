// The registry first: it imports this domain, and this domain reads the registry's datasets.
import { DATASETS } from "@/routes/registry";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocation, useRoutes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The saves wait out a real 500 ms pause, and this machine can be busy.
vi.setConfig({ testTimeout: 40_000 });
import { inspectMatches, useUi } from "@/lib/store";
import { readCallLog, type Args } from "@/lib/api";
import { renderScreen } from "@/test/render";
import { mdCell, panelMarkdown, showValue, viewMarkdown } from "./export";
import { datasets, routes } from "./index";
import { fits } from "./rows";
import { addPanel, copyOf, drawnAs, lastDays, measureOf, movePanel, narrowed, panelRows, placePanel, resolveDataset, shareGroups, withoutPicks, type View } from "./types";

function Views() {
  return useRoutes(routes);
}

/** Where the screen is now. */
function At() {
  return <div data-testid="at">{useLocation().pathname}</div>;
}

const today = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
})();

const server = {
  id: "503", pid: 503, kind: "server", name: "node vite.js", project: "/p/web", projectName: "web", port: 5173, reach: "Your network",
  started: new Date().toISOString(), upSeconds: 575, cpu: 1.3, memoryBytes: 240746496,
};
const runningList = { servers: [server], agents: [], counts: { servers: 1, agents: 0, exposed: 1 }, readAt: new Date().toISOString(), sources: {}, problems: [] };

const view = (over: Partial<View> = {}): View => ({
  id: "v-mine", name: "Mine", about: "My servers.", created: "2026-12-20T10:00:00Z", updated: "2026-12-24T10:00:00Z",
  rows: [{ id: "row-1", layout: {}, panels: [{ id: "servers", dataset: "running.servers", show: "table" }] }],
  ...over,
});
const starter = (id: string, name: string): View => ({ ...view({ id, name, about: `${name} starter.` }), builtIn: true, created: "", updated: "" });

/** A mock core: views.get answers the given view, views.save answers what a real save would. */
function core(v: View, extra: Record<string, unknown> = {}) {
  return (cmd: string, args: Args) => {
    if (cmd === "views.get") return v;
    if (cmd === "views.list") return { views: [v], path: "~/Library/Application Support/MacBolt/ui/views.json" };
    if (cmd === "views.save") {
      const sent = args.view as View;
      const id = sent.id || "v-running";
      return { done: true, ok: true, id, view: { ...sent, id, builtIn: false }, message: "Saved." };
    }
    if (cmd === "running.list") return runningList;
    if (cmd === "projects.list") return { projects: [{ id: "/p/web", name: "web" }] };
    if (cmd === "spaces.list") return { spaces: [] };
    if (cmd in extra) return typeof extra[cmd] === "function" ? (extra[cmd] as (a: Args) => unknown)(args) : extra[cmd];
    return {};
  };
}

const saves = (calls: { cmd: string; args: Args }[]) => calls.filter((c) => c.cmd === "views.save").map((c) => c.args.view as View);

beforeEach(() => {
  useUi.setState({ context: null, filterToContext: true, dirty: false, splits: {}, tables: {} });
  // Charts measure their box; jsdom gives none.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(220);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 640, height: 220, top: 0, left: 0, right: 640, bottom: 220, x: 0, y: 0, toJSON: () => ({}) });
});
afterEach(() => vi.restoreAllMocks());

describe("the views list", () => {
  it("shows the saved views and reads the starters by id once something is saved", async () => {
    const { calls } = renderScreen(<Views />, {
      path: "/views",
      mock: (cmd, args) => {
        if (cmd === "views.list") return { views: [view()], path: "~/x/views.json" };
        if (cmd === "views.get") return starter(String(args.id), { "default-agents": "Agents at a glance", "default-costs": "Costs", "default-drift": "Drift and health", "default-running": "Running" }[String(args.id)]!);
        return {};
      },
    });
    expect(await screen.findByRole("link", { name: "Mine" })).toHaveAttribute("href", "/views/v-mine");
    expect(screen.getByRole("button", { name: "Open Mine" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Drift and health" })).toHaveAttribute("href", "/views/default-drift");
    expect(screen.getAllByRole("button", { name: /^Save a copy/ })).toHaveLength(4);
    expect(calls.filter((c) => c.cmd === "views.get").map((c) => c.args.id).sort()).toEqual(["default-agents", "default-costs", "default-drift", "default-running"]);
  });

  it("says what a view is and offers a starter when nothing is saved", async () => {
    renderScreen(<Views />, { path: "/views", mock: { "views.list": { views: [starter("default-running", "Running")] } } });
    expect(await screen.findByText("No saved views yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open the Running starter" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Running" })).toBeInTheDocument();
  });

  it("shows only the broken file, with its path, when views.json cannot be read", async () => {
    const { calls } = renderScreen(<Views />, {
      path: "/views",
      mock: { "views.list": { views: [], available: false, reason: "views.json is not valid JSON.", path: "~/x/ui/views.json" } },
    });
    expect(await screen.findByText("The views file could not be read")).toBeInTheDocument();
    expect(screen.getByText(/is not valid JSON/)).toBeInTheDocument();
    expect(screen.queryByText("No saved views yet")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open the Running starter" })).not.toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "views.get")).toBe(false);
  });
});

describe("a view", () => {
  it("draws a table panel from its dataset, with the row count in the note", async () => {
    renderScreen(<Views />, { path: "/views/v-mine", mock: core(view()) });
    expect(await screen.findByRole("heading", { level: 1, name: /Mine/ })).toBeInTheDocument();
    const panel = await screen.findByRole("region", { name: "Local servers" });
    expect(await within(panel).findByRole("link", { name: "node vite.js" })).toHaveAttribute("href", "/running/503");
    expect(within(panel).getByText(/1 row · read/)).toBeInTheDocument();
  });

  it("counts, shows and exports the same rows when the header has a context", async () => {
    const shop = { kind: "project" as const, id: "/p/shop", name: "shop", projects: ["/p/shop"] };
    const many = { ...runningList, servers: [server, { ...server, id: "9", pid: 9, name: "shop dev", project: "/p/shop", projectName: "shop", port: 3000 }] };
    useUi.setState({ context: shop, filterToContext: true });
    const base = core(view(), { "views.export": { done: true, ok: true, message: "Written." } });
    const { calls } = renderScreen(<Views />, { path: "/views/v-mine", mock: (cmd, args) => (cmd === "running.list" ? many : cmd === "projects.list" ? { projects: [{ id: "/p/shop", name: "shop" }, { id: "/p/web", name: "web" }] } : base(cmd, args)) });
    const panel = await screen.findByRole("region", { name: "Local servers" });
    expect(await within(panel).findByRole("link", { name: "shop dev" })).toBeInTheDocument();
    // The note counts what the table shows: one row of two, and says why.
    expect(within(panel).getByText(/^1 row of 2 · in shop only/)).toBeInTheDocument();
    expect(within(panel).queryByRole("link", { name: "node vite.js" })).toBeNull();
    expect(within(panel).getAllByRole("row")).toHaveLength(2);
    // The table does not narrow a second time, so it has no context line of its own.
    expect(within(panel).queryByText(/Showing shop only/)).toBeNull();
    // The export writes the same rows.
    await userEvent.click(screen.getByRole("button", { name: /Export/ }));
    await userEvent.click(await screen.findByRole("option", { name: /shop/ }));
    await userEvent.click(screen.getByRole("button", { name: "Write report" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "views.export")).toBe(true));
    const markdown = String(calls.find((c) => c.cmd === "views.export")!.args.markdown);
    expect(markdown).toContain("| shop dev |");
    expect(markdown).not.toContain("node vite.js");
    // "show all" is the header's switch: the panel then counts and shows both.
    // The dialog hides the rest of the screen from the accessibility tree until it has closed.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(await within(panel).findByRole("button", { name: "show all" }));
    expect(useUi.getState().filterToContext).toBe(false);
    expect(await within(panel).findByRole("link", { name: "node vite.js" })).toBeInTheDocument();
    expect(within(panel).getByText(/^2 rows ·/)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Show shop only" })).toBeInTheDocument();
  });

  it("says why a panel is empty when the context hides every row, and offers show all only where it helps", async () => {
    const shop = { kind: "project" as const, id: "/p/shop", name: "shop", projects: ["/p/shop"] };
    useUi.setState({ context: shop, filterToContext: true });
    renderScreen(<Views />, { path: "/views/v-mine", mock: core(view()) });
    const panel = await screen.findByRole("region", { name: "Local servers" });
    expect(await within(panel).findByText("No local servers in shop")).toBeInTheDocument();
    expect(within(panel).getByText(/^0 rows of 1 · in shop only/)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "show all" })).toBeInTheDocument();
  });

  it("does not offer the header's show all when the panel keeps to the context itself", async () => {
    const shop = { kind: "project" as const, id: "/p/shop", name: "shop", projects: ["/p/shop"] };
    useUi.setState({ context: shop, filterToContext: true });
    const own = view({ rows: [{ id: "row-1", layout: {}, panels: [{ id: "servers", dataset: "running.servers", show: "table", filter: { contextOnly: true } }] }] });
    renderScreen(<Views />, { path: "/views/v-mine", mock: core(own) });
    const panel = await screen.findByRole("region", { name: "Local servers" });
    expect(await within(panel).findByText(/This panel keeps to shop/)).toBeInTheDocument();
    expect(within(panel).getByText(/in shop only/)).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "show all" })).toBeNull();
  });

  it("a count opens the dataset's list screen", async () => {
    renderScreen(<Views />, { path: "/views/v-mine", mock: core(view({ rows: [{ id: "row-1", layout: {}, panels: [{ id: "n", dataset: "running.servers", show: "count" }] }] })) });
    const row = await screen.findByRole("row", { name: /Local servers: 1, read/ }, { timeout: 5000 });
    expect(within(row).getByRole("link", { name: "Open Running" })).toHaveAttribute("href", "/running");
    // Nothing narrows it, so the list screen holds exactly the rows counted: no in-panel switch.
    expect(within(row).queryByRole("button", { name: "Show these rows" })).toBeNull();
  });

  it("a filtered count shows the rows it counted in the panel, saves that, and goes back", async () => {
    const two = { ...runningList, servers: [server, { ...server, id: "9", name: "postgres", port: 5432 }] };
    const base = core(view({ rows: [{ id: "row-1", layout: {}, panels: [{ id: "n", dataset: "running.servers", show: "count", filter: { text: "postgres" } }] }] }));
    const { calls } = renderScreen(<Views />, { path: "/views/v-mine", mock: (cmd, args) => (cmd === "running.list" ? two : base(cmd, args)) });
    const row = await screen.findByRole("row", { name: /Local servers: 1, containing "postgres"/ }, { timeout: 5000 });
    expect(within(row).getByRole("link", { name: "Open Running" })).toHaveAttribute("href", "/running");
    await userEvent.click(within(row).getByRole("button", { name: "Show these rows" }));
    expect(await screen.findByRole("link", { name: "postgres" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "node vite.js" })).toBeNull();
    await waitFor(() => expect(saves(calls).at(-1)?.rows[0].panels[0]).toMatchObject({ show: "count", filter: { text: "postgres", rows: true } }), { timeout: 5000 });
    await userEvent.click(screen.getByRole("button", { name: "Back to the count" }));
    expect(await screen.findByRole("row", { name: /Local servers: 1, containing "postgres"/ })).toBeInTheDocument();
  });

  it("the share chart's All others slice shows the rows outside the top five", async () => {
    const many = { ...runningList, servers: Array.from({ length: 8 }, (_, i) => ({ ...server, id: `s${i}`, name: `srv-${i}`, projectName: `p${i}`, project: `/p/p${i}` })) };
    // p0 has three servers and p1 two, so they rank first; p2..p7 have one each, and two of those fall into "All others".
    many.servers.push({ ...server, id: "x1", name: "srv-x1", projectName: "p0", project: "/p/p0" }, { ...server, id: "x2", name: "srv-x2", projectName: "p0", project: "/p/p0" }, { ...server, id: "x3", name: "srv-x3", projectName: "p1", project: "/p/p1" });
    const base = core(view({ rows: [{ id: "row-1", layout: {}, panels: [{ id: "s", dataset: "running.servers", show: "share", groupBy: "projectName" }] }] }));
    const { calls } = renderScreen(<Views />, { path: "/views/v-mine", mock: (cmd, args) => (cmd === "running.list" ? many : base(cmd, args)) });
    const chart = await screen.findByRole("group", { name: /^Rows by / }, { timeout: 5000 });
    within(chart).getByRole("button", { name: /^All others: / }).focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(saves(calls).at(-1)?.rows[0].panels[0].filter).toEqual({ others: true }), { timeout: 5000 });
    const region = screen.getByRole("region", { name: "Local servers" });
    expect(await within(region).findByText(/all others, outside the top five/)).toBeInTheDocument();
    // Ranked p0, p1, then p2..p7 by first seen: p2, p3, p4 make the top five, so p5, p6 and p7 are the others.
    expect(within(region).getByText(/^3 rows of 11/)).toBeInTheDocument();
  });

  it("Inspect this panel asks for the Inspector on the panel's command and arguments", async () => {
    useUi.setState({ inspect: null });
    renderScreen(<Views />, { path: "/views/v-mine", mock: core(view()) });
    await screen.findByRole("link", { name: "node vite.js" }, { timeout: 5000 });
    await userEvent.click(screen.getByRole("button", { name: "Panel options" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Inspect this panel" }));
    expect(useUi.getState().inspect).toMatchObject({ cmd: "running.list", args: {}, label: "the Local servers panel" });
    expect(useUi.getState().dirty).toBe(false);
    // The request names the call the panel really made, so the Inspector can find it in the log.
    expect(readCallLog().some((r) => inspectMatches(r, useUi.getState().inspect!))).toBe(true);
  });

  it("a picked day filters the panel to that day's rows and is saved", async () => {
    const { calls } = renderScreen(<Views />, { path: "/views/v-mine", mock: core(view({ rows: [{ id: "row-1", layout: {}, panels: [{ id: "d", dataset: "running.servers", show: "byDay" }] }] })) });
    const chart = await screen.findByRole("group", { name: /Rows by day, last 30 days/ }, { timeout: 5000 });
    const bars = within(chart).getAllByRole("button");
    bars[bars.length - 1].focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(saves(calls).at(-1)?.rows[0].panels[0].filter).toEqual({ day: today }), { timeout: 5000 });
    expect(saves(calls).at(-1)?.rows[0].panels[0].show).toBe("byDay");
    expect(await screen.findByRole("link", { name: "node vite.js" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear day" }));
    expect(await screen.findByRole("group", { name: /by day, last 30 days/ })).toBeInTheDocument();
  });

  it("Add panel adds a table panel and saves", async () => {
    const { calls } = renderScreen(<Views />, { path: "/views/v-mine", mock: core(view()) });
    await userEvent.click(await screen.findByRole("button", { name: "Add panel" }));
    await userEvent.type(await screen.findByPlaceholderText(/Search data/), "imag");
    await userEvent.click(await screen.findByRole("option", { name: /Container images/ }));
    await waitFor(() => expect(saves(calls).at(-1)?.rows[0].panels.map((p) => p.dataset)).toEqual(["running.servers", "running.images"]), { timeout: 5000 });
    expect(saves(calls).at(-1)?.rows[0].panels[1].show).toBe("table");
  });

  it("Add panel leaves out the tables that need one record, and says how many", async () => {
    renderScreen(<Views />, { path: "/views/v-mine", mock: core(view()) });
    await userEvent.click(await screen.findByRole("button", { name: "Add panel" }));
    const left = DATASETS.filter((d) => d.needs?.length).length;
    expect(left).toBeGreaterThan(0);
    expect(await screen.findByText(new RegExp(`^${left} more tables need one record`))).toBeInTheDocument();
    await userEvent.type(await screen.findByPlaceholderText(/Search data/), "sessions.sessionPrompts");
    expect(screen.queryByRole("option", { name: /Prompts typed in a session/ })).not.toBeInTheDocument();
  });

  it("Remove takes the panel off and saves", async () => {
    const { calls } = renderScreen(<Views />, { path: "/views/v-mine", mock: core(view()) });
    await userEvent.click(await screen.findByRole("button", { name: "Panel options" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(saves(calls).at(-1)?.rows).toEqual([]), { timeout: 5000 });
    expect(await screen.findByText("This view has no panels yet")).toBeInTheDocument();
  });

  it("the first change to a starter saves a copy and moves to it", async () => {
    const running = starter("default-running", "Running");
    const { calls } = renderScreen(<><Views /><At /></>, { path: "/views/default-running", mock: core(running) });
    expect(await screen.findByText(/A starter view/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Panel options" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(saves(calls)).toHaveLength(1), { timeout: 5000 });
    const sent = saves(calls)[0];
    expect(sent.id).toBe("");
    expect(sent).not.toHaveProperty("builtIn");
    expect(sent.name).toBe("Running");
    await waitFor(() => expect(screen.getByTestId("at")).toHaveTextContent("/views/v-running"), { timeout: 5000 });
    expect(screen.getByText("Saved")).toBeInTheDocument();
    // The copy was handed over, so the new screen does not read it again.
    expect(calls.some((c) => c.cmd === "views.get" && c.args.id === "v-running")).toBe(false);
  });

  it("a change made while a starter's copy is being saved is saved onto the copy", async () => {
    const two = { ...starter("default-running", "Running"), rows: [{ id: "row-1", layout: {}, panels: [{ id: "a", dataset: "running.servers", show: "table" as const }, { id: "b", dataset: "running.servers", show: "count" as const }] }] };
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const base = core(two);
    const { calls } = renderScreen(<><Views /><At /></>, {
      path: "/views/default-running",
      mock: (cmd, args) => (cmd === "views.save" && !(args.view as View).id ? held.then(() => base(cmd, args)) : base(cmd, args)),
    });
    expect(await screen.findByText(/A starter view/)).toBeInTheDocument();
    // Both panels drawn with their data, so the menus are the ones that stay.
    await screen.findByRole("row", { name: /Local servers: 1, read/ }, { timeout: 5000 });
    await screen.findByRole("link", { name: "node vite.js" }, { timeout: 5000 });
    screen.getAllByRole("button", { name: "Panel options" })[0].focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove" }, { timeout: 5000 }));
    await waitFor(() => expect(saves(calls)).toHaveLength(1), { timeout: 5000 });
    // The copy is still on its way: remove the other panel too.
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Panel options" })).toHaveLength(1), { timeout: 5000 });
    screen.getByRole("button", { name: "Panel options" }).focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove" }, { timeout: 5000 }));
    release();
    await waitFor(() => expect(saves(calls)).toHaveLength(2), { timeout: 5000 });
    expect(saves(calls)[1]).toMatchObject({ id: "v-running", rows: [] });
    await waitFor(() => expect(screen.getByTestId("at")).toHaveTextContent("/views/v-running"), { timeout: 5000 });
    expect(await screen.findByText("This view has no panels yet")).toBeInTheDocument();
  });

  it("a share panel groups the rows and a list panel offers each row's record", async () => {
    const two = view({ rows: [{ id: "row-1", layout: {}, panels: [{ id: "s", dataset: "running.servers", show: "share", groupBy: "projectName" }, { id: "l", dataset: "running.servers", show: "list" }] }] });
    renderScreen(<Views />, { path: "/views/v-mine", mock: core(two) });
    const [share, list] = await screen.findAllByRole("region", { name: "Local servers" });
    expect(await within(share).findByRole("group", { name: /^Rows by / })).toBeInTheDocument();
    const web = await within(share).findByRole("row", { name: /web/ });
    expect(within(web).getByText("100%")).toBeInTheDocument();
    expect(await within(list).findByRole("button", { name: "Open node vite.js" })).toBeInTheDocument();
  });

  it("a new view keeps its screen while panels are added", async () => {
    const { calls } = renderScreen(<Views />, { path: "/views/new", mock: core(view()) });
    await userEvent.type(await screen.findByRole("textbox", { name: "Name" }), "Shop");
    await userEvent.click(screen.getByRole("button", { name: "Create view" }));
    expect(await screen.findByRole("heading", { level: 1, name: /Shop/ })).toBeInTheDocument();
    // The page's action and the empty view's both add a panel.
    await userEvent.click((await screen.findAllByRole("button", { name: "Add panel" }))[0]);
    await userEvent.click(await screen.findByRole("option", { name: /Container images/ }));
    await waitFor(() => expect(saves(calls).at(-1)?.rows[0]?.panels[0]?.dataset).toBe("running.images"), { timeout: 5000 });
    expect(screen.queryByText(/Reading this view/)).not.toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "views.get")).toBe(false);
  });

  it("a panel whose dataset is gone says so and can be removed", async () => {
    const { calls } = renderScreen(<Views />, { path: "/views/v-mine", mock: core(view({ rows: [{ id: "row-1", layout: {}, panels: [{ id: "x", dataset: "gone.away", show: "table" }] }] })) });
    expect(await screen.findByText("This panel's data source (gone.away) is not available any more")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(saves(calls).at(-1)?.rows).toEqual([]), { timeout: 5000 });
  });

  it("exports the view as Markdown into the chosen project", async () => {
    const exported: Args[] = [];
    const { calls } = renderScreen(<Views />, {
      path: "/views/v-mine?export=1",
      mock: core(view(), {
        "views.export": (args: Args) => {
          exported.push(args);
          return args.confirm ? { done: true, ok: true, message: "Saved docs/reports/x.md." } : { preview: { effect: "Writes a report.", command: "boltctl views.export", destructive: false } };
        },
      }),
    });
    await userEvent.click(await screen.findByRole("option", { name: /web/ }));
    await userEvent.click(screen.getByRole("button", { name: "Write report" }));
    await waitFor(() => expect(exported.some((a) => a.confirm)).toBe(true));
    const sent = calls.find((c) => c.cmd === "views.export")!.args;
    expect(sent.project).toBe("/p/web");
    expect(sent.id).toBe("v-mine");
    expect(String(sent.markdown)).toContain("## Local servers");
    expect(String(sent.markdown)).toMatch(/\| node vite\.js \|/);
  });

  it("a row with a stale saved size draws without breaking", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((q: string) => ({ matches: q.includes("min-width"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
    useUi.setState({ splits: { "view:v-mine:row-1": { gone: 100 } } });
    const two = view({ rows: [{ id: "row-1", layout: {}, panels: [{ id: "a", dataset: "running.servers", show: "count" }, { id: "b", dataset: "running.servers", show: "table" }] }] });
    renderScreen(<Views />, { path: "/views/v-mine", mock: core(two) });
    expect(await screen.findByRole("row", { name: /Local servers: 1/ }, { timeout: 5000 })).toBeInTheDocument();
    await act(async () => {});
    expect(fits(useUi.getState().splits["view:v-mine:row-1"], ["a", "b"]) || useUi.getState().splits["view:v-mine:row-1"] === undefined).toBe(true);
  });
});

describe("the pure parts", () => {
  const ds = resolveDataset("running.servers", DATASETS)!;

  it("writes a port or a pid as it is, not as an amount, and never adds ports up", () => {
    const port = ds.fields.find((f) => f.key === "port")!;
    const pid = ds.fields.find((f) => f.key === "pid")!;
    expect(showValue({ port: 52839 }, port)).toBe("52839");
    expect(showValue({ pid: 42528 }, pid)).toBe("42528");
    expect(showValue({ cpu: 1234.5 }, ds.fields.find((f) => f.key === "cpu")!)).toBe((1234.5).toLocaleString());
    expect(measureOf(ds, { id: "p", dataset: ds.id, show: "byDay", fields: ["port"] })).toBeUndefined();
  });

  it("writes a pull request's number as it is, not as an amount, and never adds numbers up", () => {
    const pulls = resolveDataset("changes.pulls.yours", DATASETS)!;
    const number = pulls.fields.find((f) => f.key === "number")!;
    expect(number.kind).toBe("id");
    expect(showValue({ number: 1234 }, number)).toBe("1234");
    expect(measureOf(pulls, { id: "p", dataset: pulls.id, show: "byDay", fields: ["number"] })).toBeUndefined();
  });

  it("narrows to the header context as every table does, so the count, the rows and the export agree", () => {
    const shop = { kind: "project" as const, id: "/p/shop", name: "shop", projects: ["/p/shop"] };
    const rows = [server, { ...server, id: "9", name: "shop dev", project: "/p/shop/app", projectName: "shop" }];
    const table = { id: "p", dataset: ds.id, show: "table" as const };
    // The header's switch on: only the context's rows.
    expect(panelRows(ds, table, rows, shop, true).map((r) => (r as { name: string }).name)).toEqual(["shop dev"]);
    // Off: every row, unless the panel keeps to the context itself.
    expect(panelRows(ds, table, rows, shop, false)).toHaveLength(2);
    expect(panelRows(ds, { ...table, filter: { contextOnly: true } }, rows, shop, false)).toHaveLength(1);
    // No context: nothing narrows.
    expect(panelRows(ds, table, rows, null, true)).toHaveLength(2);
    const md = panelMarkdown({ panel: table, dataset: ds, answer: { ...runningList, servers: rows } }, shop, new Date(), true);
    expect(md).toContain("| shop dev |");
    expect(md).not.toContain("node vite.js");
    expect(md).toContain("only shop");
  });

  it("finds the starters' datasets through the alias table", () => {
    expect(resolveDataset("agents.live", DATASETS)).toBeDefined();
    expect(resolveDataset("agents.live", DATASETS.filter((d) => !d.id.startsWith("agents.")))?.id).toBe("running.agents");
    expect(resolveDataset("agents.events", DATASETS.filter((d) => !d.id.startsWith("agents.")))).toBeUndefined();
  });

  it("a starter's copy maps or drops its panels and takes a free name", () => {
    const s = { ...starter("default-agents", "Agents at a glance"), rows: [{ id: "row-1", layout: {}, panels: [{ id: "live", dataset: "agents.live", show: "table" as const }] }, { id: "row-2", layout: {}, panels: [{ id: "ev", dataset: "agents.events", show: "byDay" as const }] }] };
    const copy = copyOf(s, [view({ name: "Agents at a glance" })], (id) => (id === "agents.live" ? "running.agents" : undefined));
    expect(copy.id).toBe("");
    expect(copy.name).toBe("Agents at a glance copy");
    expect(copy.rows.map((r) => r.panels.map((p) => p.dataset))).toEqual([["running.agents"]]);
  });

  it("moves, places and adds panels with even sizes for the rows that changed", () => {
    const v = view({ rows: [{ id: "row-1", layout: { a: 70, b: 30 }, panels: [{ id: "a", dataset: "x", show: "table" }, { id: "b", dataset: "x", show: "table" }] }] });
    const split = movePanel(v, "b", "newRow");
    expect(split.rows.map((r) => r.panels.map((p) => p.id))).toEqual([["a"], ["b"]]);
    expect(split.rows[0].layout).toEqual({ a: 100 });
    const back = placePanel(split, "b", "row-1", 0);
    expect(back.rows.map((r) => r.panels.map((p) => p.id))).toEqual([["b", "a"]]);
    expect(movePanel(back, "a", "left").rows[0].panels.map((p) => p.id)).toEqual(["a", "b"]);
    const added = addPanel(addPanel(back, "y").view, "z").view;
    expect(added.rows.map((r) => r.panels.length)).toEqual([3, 1]);
  });

  it("filters rows by text, day and picked value, and counts the last 30 days", () => {
    const rows = [server, { ...server, id: "9", name: "postgres", started: "2020-01-01T10:00:00Z" }];
    expect(panelRows(ds, { id: "p", dataset: ds.id, show: "table", filter: { text: "postgres" } }, rows, null)).toHaveLength(1);
    expect(panelRows(ds, { id: "p", dataset: ds.id, show: "byDay", filter: { day: today } }, rows, null)).toHaveLength(1);
    expect(lastDays(rows, "started").at(-1)).toEqual({ day: today, count: 1, amount: 1 });
  });

  it("All others keeps the rows outside the top five groups, ranked over the filtered rows", () => {
    const rows = ["a", "a", "a", "b", "b", "c", "d", "e", "f", "g"].map((p, i) => ({ ...server, id: String(i), name: `n${i}`, projectName: p }));
    const share = { id: "p", dataset: ds.id, show: "share" as const, groupBy: "projectName", filter: { others: true } };
    expect(shareGroups(ds, share, rows).own).toBe(5);
    expect(panelRows(ds, share, rows, null).map((r) => (r as { projectName: string }).projectName)).toEqual(["f", "g"]);
    // Six groups or fewer all get a slice: there is nothing in "All others".
    expect(panelRows(ds, share, rows.slice(0, 8), null)).toEqual([]);
    expect(drawnAs(share)).toBe("table");
    expect(drawnAs({ id: "c", dataset: ds.id, show: "count", filter: { text: "x", rows: true } })).toBe("table");
    expect(narrowed({ rows: true })).toBe(false);
    expect(narrowed({ contextOnly: true })).toBe(true);
    expect(withoutPicks({ text: "x", day: today, value: "a", others: true, rows: true })).toEqual({ text: "x" });
    const md = panelMarkdown({ panel: share, dataset: ds, answer: { ...runningList, servers: rows } }, null);
    expect(md).toContain("outside the top five");
    expect(md).toContain("n8");
    expect(md).not.toContain("n0");
  });

  it("an Inspector request matches the same command and arguments in any key order", () => {
    const req = { label: "x", cmd: "running.list", args: { a: 1, b: { c: 2, d: 3 } }, at: 0 };
    expect(inspectMatches({ cmd: "running.list", args: { b: { d: 3, c: 2 }, a: 1 } }, req)).toBe(true);
    expect(inspectMatches({ cmd: "running.list", args: { a: 2 } }, req)).toBe(false);
    expect(inspectMatches({ cmd: "running.get", args: req.args }, req)).toBe(false);
  });

  it("adds up the cost, not the rows, for spend by day and by provider", () => {
    const byDayDs = resolveDataset("usage.byDay", DATASETS)!;
    const byModelDs = resolveDataset("usage.byModel", DATASETS)!;
    const byDayPanel = { id: "d", dataset: byDayDs.id, show: "byDay" as const };
    expect(measureOf(byDayDs, byDayPanel)?.key).toBe("cost");
    const first = new Date().toISOString();
    const days = lastDays([{ day: today, first, cost: 2.5, requests: 3 }], "first", 30, new Date(), measureOf(byDayDs, byDayPanel));
    expect(days.at(-1)).toEqual({ day: today, count: 1, amount: 2.5 });
    // A chosen number field wins over the default money field.
    expect(measureOf(byDayDs, { ...byDayPanel, fields: ["tokens"] })?.key).toBe("tokens");
    // A dataset with no money field counts rows.
    expect(measureOf(ds, { id: "p", dataset: ds.id, show: "byDay" })).toBeUndefined();
    const models = { byModel: [
      { id: "a", name: "A", provider: "Anthropic", cost: 10, requests: 1 },
      { id: "b", name: "B", provider: "Anthropic", cost: 5, requests: 1 },
      { id: "c", name: "C", provider: "OpenAI", cost: 1, requests: 1 },
    ] };
    const md = viewMarkdown(view(), [{ panel: { id: "m", dataset: byModelDs.id, show: "share", groupBy: "provider" }, dataset: byModelDs, answer: models }], null);
    expect(md).toContain("Est. cost by Provider");
    expect(md).toMatch(/\| Anthropic \| \$15(\.00)? \| 94% \|/);
  });

  it("writes Markdown with escaped cells", () => {
    expect(mdCell("a|b\nc")).toBe("a\\|b c");
    const md = viewMarkdown(view(), [{ panel: view().rows[0].panels[0], dataset: ds, answer: runningList }, { panel: { id: "q", dataset: "gone", show: "table" } }], null);
    expect(md).toContain("# Mine");
    expect(md).toContain("| node vite.js |");
    expect(md).toContain("not available any more");
  });

  it("describes the saved views as a dataset", () => {
    expect(datasets.map((d) => d.id)).toEqual(["views.list", "views.workspaces"]);
    expect(datasets[0].detailTo?.({ id: "v a" })).toBe("/views/v%20a");
  });

  it("describes the saved workspaces as a dataset, each leading to the screen it opens on", () => {
    const ws = datasets.find((d) => d.id === "views.workspaces")!;
    expect(ws.cmd).toBe("workspaces.list");
    const answer = {
      version: 1,
      last: "w1",
      workspaces: [
        { id: "w1", name: "Review", layout: { screen: "/pulls/review", context: null }, created: "2026-12-24T10:00:00Z", updated: "2026-12-24T11:00:00Z" },
        { id: "w2", name: "Shop", layout: { context: { kind: "project", id: "/p/shop", name: "shop", projects: ["/p/shop"] } }, created: "2026-12-24T10:00:00Z", updated: "2026-12-24T10:00:00Z" },
        { id: "w3", name: "Errands", layout: { context: { kind: "space", id: "errands", name: "Errands", projects: [] } }, created: "x", updated: "x" },
        { id: "w4", name: "Bare", layout: {}, created: "x", updated: "x" },
      ],
    };
    const rows = ws.rows(answer);
    expect(rows.map((r) => ws.detailTo!(r))).toEqual(["/pulls/review", "/projects/%2Fp%2Fshop", "/spaces/errands", undefined]);
    expect(ws.rows({ workspaces: [] })).toEqual([]);
  });
});
