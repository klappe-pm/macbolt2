import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { UsageDay, UsageModel, UsageProject, UsageSessions } from "./details";
import { routes } from "./index";
import { UsageSummary } from "./summary";
import type { DayReport, DayRow, IndexInfo, Ledger, ModelReport, ModelRow, Prices, ProjectReport, ProjectRow, SessionRow, SessionsReport, Sum, Summary, Totals } from "./types";

// Mock JSON shaped exactly like the Rust output of `usage.*`.

const sum = (over: Partial<Sum> = {}): Sum => ({
  input: 1_000, output: 2_000, cacheWrite: 3_000, cacheRead: 94_000, tokens: 100_000, requests: 12, sessions: 2,
  cost: 1.5, pricedShare: 1, unpricedTokens: 0, share: 0.5, activeSeconds: 1_800, agentTokens: 25_000,
  first: "2026-03-01T09:00:00Z", last: "2026-03-02T17:30:00Z",
  topModel: "model-a", topProject: "/w/app", topProjectName: "app", topProjectKnown: true,
  ...over,
});

const totals = (over: Partial<Totals> = {}): Totals => ({
  ...sum({ tokens: 200_000, cost: 1.5, pricedShare: 0.5, unpricedTokens: 100_000, share: 1, sessions: 3, requests: 24 }),
  activeDays: 2, models: 2, projects: 2, firstDay: "2026-03-01", lastDay: "2026-03-02", busiestHour: "09",
  ...over,
});

const prices: Prices = {
  available: true, reason: null, fix: null, source: "~/agent-runtime-config/models", files: ["acme.json"],
  cacheWriteRule: "Cache writes are costed at the plain input price, because the price files have no cache-write price. The real charge for them may be higher.",
  basis: "API-equivalent estimate. Sessions on a subscription plan are not billed per token.",
  rows: [{ model: "model-a", name: "Model A", provider: "acme", input: 4, output: 20, cacheRead: 0.2, cacheReadAssumed: false, free: false, file: "acme.json", source: "~/agent-runtime-config/models/acme.json", verified: "2026-01-02" }],
};

const index: IndexInfo = {
  path: "~/Library/Application Support/MacBolt/cache/usage-index.json", bytes: 20_480, builtAt: "2026-03-02T18:00:00Z",
  files: 4, requests: 24, duplicates: 1, readNow: 0, removedNow: 0, tookMs: 3,
  sources: [
    { runtime: "claude", label: "Claude Code", path: "~/.claude/projects", exists: true, files: 3 },
    { runtime: "codex", label: "Codex", path: "~/.codex/sessions", exists: true, files: 1 },
  ],
};

const ledger: Ledger = {
  available: false, reason: "The Workbench has not recorded any cost receipts on this Mac.",
  fix: "Receipts appear in ~/agent-runtime-config/local/cost-attribution once the Workbench records a dispatch.",
  path: "~/agent-runtime-config/local/cost-attribution", dispatches: 0, events: 0, allocations: 0, duplicates: 0, unrecorded: 0, invalid: 0, rows: [],
};

const price = { priceInput: 4, priceOutput: 20, priceCacheRead: 0.2, priceModel: "model-a", priceFile: "acme.json", priceVerified: "2026-01-02" };
const noPrice = { priceInput: null, priceOutput: null, priceCacheRead: null, priceModel: null, priceFile: null, priceVerified: null };

const modelA: ModelRow = { ...sum(), id: "model-a", name: "Model A", provider: "acme", runtime: "Claude Code", priced: true, ...price };
const modelB: ModelRow = { ...sum({ cost: null, pricedShare: 0, unpricedTokens: 100_000, topModel: "gpt-x" }), id: "gpt-x", name: "gpt-x", provider: null, runtime: "Codex", priced: false, ...noPrice };
const app: ProjectRow = { ...sum({ tokens: 150_000, share: 0.75 }), project: "/w/app", projectName: "app", known: true };
const tool: ProjectRow = { ...sum({ tokens: 50_000, share: 0.25, topProject: "/tmp/tool", topProjectName: "tool", topProjectKnown: false }), project: "/tmp/tool", projectName: "tool", known: false };
const day = (d: string, weekday: string, over: Partial<Sum> = {}): DayRow & Record<string, unknown> => ({ ...sum(over), day: d, weekday, m0: 60_000, m1: 40_000 });
const days = [day("2026-03-01", "Sun"), day("2026-03-02", "Mon", { cost: null, pricedShare: 0 })];
const s1: SessionRow = { ...sum({ tokens: 120_000 }), id: "aaaaaaaa-1111", runtime: "claude", runtimeLabel: "Claude Code", project: "/w/app", projectName: "app", known: true, models: 1 };
const s2: SessionRow = { ...sum({ tokens: 80_000, cost: null, pricedShare: 0, topModel: "gpt-x" }), id: "bbbbbbbb-2222", runtime: "codex", runtimeLabel: "Codex", project: "/tmp/tool", projectName: "tool", known: false, models: 1 };
const hours = Array.from({ length: 24 }, (_, h) => ({ hour: String(h).padStart(2, "0"), tokens: h === 9 ? 200_000 : 0, requests: h === 9 ? 24 : 0, sessions: h === 9 ? 3 : 0, cost: h === 9 ? 1.5 : 0, m0: 0, m1: 0 }));
const series = [
  { key: "m0", id: "model-a", label: "Model A" },
  { key: "m1", id: "gpt-x", label: "gpt-x" },
];
const shared = { available: true, reason: null, fix: null, today: "2026-03-02", prices, index, series, byHour: hours };

const summary: Summary = {
  ...shared,
  scope: { kind: "range", days: 30, from: "2026-02-01", to: "2026-03-02" },
  totals: totals(),
  byDay: days,
  byModel: [modelA, modelB],
  byProject: [app, tool],
  byRuntime: [
    { ...sum(), runtime: "claude", label: "Claude Code" },
    { ...sum({ cost: null, pricedShare: 0 }), runtime: "codex", label: "Codex" },
  ],
  sessions: [s1, s2],
  sessionCount: 3,
  now: {
    today: { ...sum({ tokens: 42_000, cost: 0.42 }), from: "2026-03-02", to: "2026-03-02" },
    yesterday: { ...sum({ tokens: 0, cost: 0, requests: 0 }), from: "2026-03-01", to: "2026-03-01" },
    week: { ...sum(), from: "2026-03-02", to: "2026-03-02" },
    month: { ...sum(), from: "2026-03-01", to: "2026-03-02" },
  },
  ledger,
};

const nothing: Summary = {
  ...summary,
  totals: totals({ ...sum({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, tokens: 0, requests: 0, sessions: 0, cost: 0, unpricedTokens: 0, activeSeconds: 0, agentTokens: 0, first: null, last: null, topModel: null, topProject: null, topProjectName: null }), activeDays: 0, models: 0, projects: 0, firstDay: null, lastDay: null, busiestHour: null }),
  byDay: [], byModel: [], byProject: [], byRuntime: [], sessions: [], sessionCount: 0, series: [],
};

const dayReport: DayReport = {
  ...shared,
  scope: { kind: "day", day: "2026-03-02", weekday: "Mon", previous: "2026-03-01", next: null, isToday: true },
  totals: totals(), byDay: [days[1]], byModel: [modelA, modelB], byProject: [app, tool], byRuntime: [], sessions: [s1, s2], sessionCount: 2,
};

const modelReport: ModelReport = {
  ...shared,
  scope: { kind: "model", seen: true, id: "gpt-x", name: "gpt-x", provider: null, priced: false, ...noPrice },
  totals: totals({ cost: null, pricedShare: 0 }), byDay: days, byModel: [modelB], byProject: [tool], byRuntime: [], sessions: [s2], sessionCount: 1,
};

const projectReport: ProjectReport = {
  ...shared,
  scope: { kind: "project", project: "/w/app", projectName: "app", known: true, seen: true },
  totals: totals(), byDay: days, byModel: [modelA], byProject: [app], byRuntime: [], sessions: [s1], sessionCount: 1,
};

const sessionsReport: SessionsReport = {
  available: true, reason: null, fix: null, today: "2026-03-02", prices, index,
  scope: { kind: "range", days: 30, from: "2026-02-01", to: "2026-03-02" }, totals: totals(), sessions: [s1, s2], sessionCount: 2,
};

const unavailable = { ...nothing, available: false, reason: "No Claude Code or Codex transcripts were found on this Mac.", fix: "Run a Claude Code or Codex session, then open this screen again." };

const table = (title: string) => screen.getByRole("heading", { name: title }).closest("section")!;

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("usage routes", () => {
  it("covers the sidebar path and every detail path", () => {
    expect(routes.map((r) => r.path)).toEqual(["/usage", "/usage/sessions", "/usage/days/:day", "/usage/models/:id", "/usage/projects/:id"]);
  });
});

describe("Usage and costs", () => {
  it("shows the facts and a row per model, project, day and session", async () => {
    const { calls } = renderScreen(<UsageSummary />, { mock: { "usage.summary": summary }, path: "/usage", route: "/usage" });
    expect(await screen.findByText("Last 30 days")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "usage.summary")!.args).toEqual({ days: 30 });
    expect(screen.getAllByText("covers 50% of tokens").length).toBeGreaterThan(0);

    const models = within(table("By model"));
    expect(models.getByText("Model A")).toBeInTheDocument();
    expect(models.getAllByText("No price").length).toBeGreaterThan(0);
    expect(models.getByRole("button", { name: "Add price" })).toBeInTheDocument();

    const projects = within(table("By project"));
    expect(projects.getByText("tool")).toBeInTheDocument();
    expect(projects.getByRole("button", { name: "Open project" })).toBeInTheDocument();

    expect(within(table("By day")).getAllByRole("button", { name: "Open day" })).toHaveLength(2);
    const sessions = within(table("Top sessions"));
    expect(sessions.getByText("Session aaaaaaaa")).toBeInTheDocument();
    expect(sessions.getByRole("link", { name: "app" })).toHaveAttribute("href", "/usage/projects/%2Fw%2Fapp");
    expect(sessions.getAllByRole("link", { name: "model-a" })[0]).toHaveAttribute("href", "/usage/models/model-a");

    // Where the numbers come from is on the page, with the price source named.
    expect(within(table("How this is counted")).getByText("The Workbench has not recorded any cost receipts on this Mac.")).toBeInTheDocument();
    expect(screen.getAllByText(/agent-runtime-config\/models/).length).toBeGreaterThan(0);
  });

  it("opens a model from its row", async () => {
    renderScreen(<UsageSummary />, { mock: { "usage.summary": summary }, path: "/usage", route: "/usage" });
    await userEvent.click(within(await waitFor(() => table("By model"))).getByText("Model A"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("opens a day from its Suggested button", async () => {
    renderScreen(<UsageSummary />, { mock: { "usage.summary": summary }, path: "/usage", route: "/usage" });
    await userEvent.click(within(await waitFor(() => table("By day"))).getAllByRole("button", { name: "Open day" })[0]);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("switches the range and asks for that many days", async () => {
    const { calls } = renderScreen(<UsageSummary />, { mock: { "usage.summary": summary }, path: "/usage", route: "/usage" });
    await userEvent.click(await screen.findByRole("button", { name: "7 days" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "usage.summary" && c.args.days === 7)).toBe(true));
    await userEvent.click(screen.getByRole("button", { name: "All time" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "usage.summary" && c.args.days === 0)).toBe(true));
  });

  it("offers to add a price for a model without one, through the preview step", async () => {
    useUi.setState({ context: { kind: "project", id: "/p/a", name: "a", projects: ["/p/a"] } });
    const preview = { effect: "Opens ~/agent-runtime-config/models/acme.json so you can add or correct a price.", command: "open /p/acme.json", cwd: null, destructive: false };
    const { calls } = renderScreen(<UsageSummary />, {
      mock: { "usage.summary": summary, "usage.open_prices": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Opened" } : { preview }) },
      path: "/usage",
      route: "/usage",
    });
    await userEvent.click(within(await waitFor(() => table("By model"))).getByRole("button", { name: "Add price" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "usage.open_prices").length).toBe(2));
    expect(calls.find((c) => c.cmd === "usage.open_prices")!.args.file).toBe("acme.json");
  });

  it("rebuilds the index as a previewed change", async () => {
    const preview = { effect: "Reads every transcript again.", command: "rewrite usage-index.json", cwd: null, destructive: false };
    const { calls } = renderScreen(<UsageSummary />, {
      mock: { "usage.summary": summary, "usage.rebuild": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Read 4 transcripts" } : { preview }) },
      path: "/usage",
      route: "/usage",
    });
    await userEvent.click((await screen.findAllByRole("button", { name: "Rebuild index" }))[0]);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "usage.rebuild" && c.args.confirm).length).toBe(1));
  });

  it("says so when the range holds no usage and offers all time", async () => {
    renderScreen(<UsageSummary />, { mock: { "usage.summary": nothing }, path: "/usage", route: "/usage" });
    expect(await screen.findByText("No usage in the last 30 days")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show all time" })).toBeInTheDocument();
  });

  it("says why when no transcripts exist", async () => {
    renderScreen(<UsageSummary />, { mock: { "usage.summary": unavailable }, path: "/usage", route: "/usage" });
    expect(await screen.findByText("No Claude Code or Codex transcripts were found on this Mac.")).toBeInTheDocument();
    expect(screen.getByText("Run a Claude Code or Codex session, then open this screen again.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "By model" })).not.toBeInTheDocument();
  });

  it("shows the error and a retry when reading fails", async () => {
    renderScreen(<UsageSummary />, {
      mock: (cmd) => {
        if (cmd === "usage.summary") throw new Error("could not read the index");
        return {};
      },
      path: "/usage",
      route: "/usage",
    });
    expect(await screen.findByText("could not read the index")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("usage detail screens", () => {
  it("shows a day with its sessions and opens a session from its row", async () => {
    const { calls } = renderScreen(<UsageDay />, { mock: { "usage.day": dayReport }, path: "/usage/days/2026-03-02", route: "/usage/days/:day" });
    const sessions = within(await waitFor(() => table("Sessions")));
    expect(calls.find((c) => c.cmd === "usage.day")!.args).toEqual({ day: "2026-03-02" });
    expect(screen.getByRole("link", { name: "Usage and costs" })).toHaveAttribute("href", "/usage");
    expect(screen.getByRole("button", { name: "Previous day" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Next day" })).toBeDisabled();
    expect(screen.getByText("Estimated cost")).toBeInTheDocument();
    await userEvent.click(sessions.getByText("Session bbbbbbbb"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("says so for a day without usage", async () => {
    const empty: DayReport = { ...dayReport, totals: nothing.totals, sessions: [], sessionCount: 0, byModel: [], byProject: [] };
    renderScreen(<UsageDay />, { mock: { "usage.day": empty }, path: "/usage/days/2026-03-02", route: "/usage/days/:day" });
    expect(await screen.findByText(/^No usage on /)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open the last day with usage" })).toBeInTheDocument();
  });

  it("shows a model without a price as needing one", async () => {
    const { calls } = renderScreen(<UsageModel />, { mock: { "usage.model": modelReport }, path: "/usage/models/gpt-x", route: "/usage/models/:id" });
    expect(await screen.findByText(/No price file lists a model with the id gpt-x/)).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "usage.model")!.args).toEqual({ id: "gpt-x" });
    expect(screen.getAllByRole("button", { name: "Add price" }).length).toBeGreaterThan(0);
    expect(within(table("By project")).getByText("tool")).toBeInTheDocument();
    expect(within(table("Sessions")).getByText("Session bbbbbbbb")).toBeInTheDocument();
  });

  it("shows a project and links to the project itself when MacBolt knows it", async () => {
    const { calls } = renderScreen(<UsageProject />, { mock: { "usage.project": projectReport }, path: "/usage/projects/%2Fw%2Fapp", route: "/usage/projects/:id" });
    expect(await screen.findByText("/w/app")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "usage.project")!.args).toEqual({ id: "/w/app" });
    expect(screen.getAllByRole("button", { name: "Open project" }).length).toBeGreaterThan(0);
    expect(within(table("Sessions")).getByText("Session aaaaaaaa")).toBeInTheDocument();
    expect(within(table("By day")).getAllByRole("button", { name: "Open day" })).toHaveLength(2);
  });

  it("says so for a folder no session ran in", async () => {
    const none: ProjectReport = { ...projectReport, scope: { kind: "project", project: "/w/none", projectName: "none", known: false, seen: false }, totals: nothing.totals };
    renderScreen(<UsageProject />, { mock: { "usage.project": none }, path: "/usage/projects/%2Fw%2Fnone", route: "/usage/projects/:id" });
    expect(await screen.findByText("No session ran in none")).toBeInTheDocument();
  });

  it("lists every session in the range", async () => {
    renderScreen(<UsageSessions />, { mock: { "usage.sessions": sessionsReport }, path: "/usage/sessions", route: "/usage/sessions" });
    expect(await screen.findByText("Session aaaaaaaa")).toBeInTheDocument();
    expect(screen.getByText("Session bbbbbbbb")).toBeInTheDocument();
  });

  it("keeps only one runtime when the address asks for it", async () => {
    renderScreen(<UsageSessions />, { mock: { "usage.sessions": sessionsReport }, path: "/usage/sessions?runtime=codex", route: "/usage/sessions" });
    expect(await screen.findByText("Session bbbbbbbb")).toBeInTheDocument();
    expect(screen.queryByText("Session aaaaaaaa")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Show every runtime" })).toHaveAttribute("href", "/usage/sessions");
  });

  it("hides sessions of other projects when a context is set", async () => {
    useUi.setState({ context: { kind: "project", id: "/w/app", name: "app", projects: ["/w/app"] }, filterToContext: true });
    renderScreen(<UsageSessions />, { mock: { "usage.sessions": sessionsReport }, path: "/usage/sessions", route: "/usage/sessions" });
    expect(await screen.findByText("Session aaaaaaaa")).toBeInTheDocument();
    expect(screen.queryByText("Session bbbbbbbb")).not.toBeInTheDocument();
  });

  it("says so when no session is in range", async () => {
    renderScreen(<UsageSessions />, { mock: { "usage.sessions": { ...sessionsReport, sessions: [], sessionCount: 0 } }, path: "/usage/sessions", route: "/usage/sessions" });
    expect(await screen.findByText("No session in the last 30 days")).toBeInTheDocument();
  });
});
