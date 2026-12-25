import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { matchRoutes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { datasets } from "./datasets";
import { UsageDay, UsageFiles, UsageModel, UsageProject, UsageRequests, UsageSessions } from "./details";
import { routes } from "./index";
import { UsageSummary } from "./summary";
import type { DayReport, DayRow, FilesReport, IndexInfo, Ledger, ModelReport, ModelRow, Prices, ProjectReport, ProjectRow, RequestsReport, SessionRow, SessionsReport, Sum, Summary, Totals } from "./types";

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
  available: true, reason: null, fix: null, source: "~/agent-runtime-config/models", dirExists: true, files: ["acme.json"],
  cacheWriteRule: "Cache writes are costed at the plain input price, because the price files have no cache-write price. The real charge for them may be higher.",
  basis: "API-equivalent estimate. Sessions on a subscription plan are not billed per token.",
  rows: [
    { model: "model-a", name: "Model A", provider: "acme", input: 4, output: 20, cacheRead: 0.2, cacheReadAssumed: false, free: false, file: "acme.json", source: "~/agent-runtime-config/models/acme.json", verified: "2026-01-02" },
    { model: "model-p", name: "Model P", provider: "acme", input: 1, output: 5, cacheRead: 0.1, cacheReadAssumed: true, free: false, file: "https://acme.example/pricing", published: true, source: "https://acme.example/pricing", verified: "2026-01-02" },
  ],
};

const index: IndexInfo = {
  path: "~/Library/Application Support/MacBolt/cache/usage-index.json", bytes: 20_480, builtAt: "2026-03-02T18:00:00Z",
  files: 4, requests: 24, duplicates: 1, readNow: 0, readLast: 2, removedNow: 0, tookMs: 3,
  sources: [
    { runtime: "claude", label: "Claude Code", path: "~/.claude/projects", exists: true, files: 3 },
    { runtime: "codex", label: "Codex", path: "~/.codex/sessions", exists: true, files: 1 },
  ],
};

const ledger: Ledger = {
  available: false, reason: "The Workbench has not recorded any cost receipts on this Mac.",
  fix: "Receipts appear in ~/agent-runtime-config/local/cost-attribution once the Workbench records a dispatch.",
  path: "~/agent-runtime-config/local/cost-attribution", dispatches: 0, events: 0, recorded: 0, allocations: 0, duplicates: 0, unrecorded: 0, invalid: 0, rows: [],
};

const price = { priceInput: 4, priceOutput: 20, priceCacheRead: 0.2, priceModel: "model-a", priceFile: "acme.json", priceVerified: "2026-01-02" };
const noPrice = { priceInput: null, priceOutput: null, priceCacheRead: null, priceModel: null, priceFile: null, priceVerified: null };

const modelA: ModelRow = { ...sum(), id: "model-a", name: "Model A", provider: "acme", runtime: "Claude Code", runtimes: ["claude"], priced: true, ...price };
const modelB: ModelRow = { ...sum({ cost: null, pricedShare: 0, unpricedTokens: 100_000, topModel: "gpt-x" }), id: "gpt-x", name: "gpt-x", provider: null, runtime: "Codex", runtimes: ["codex"], priced: false, ...noPrice };
const app: ProjectRow = { ...sum({ tokens: 150_000, share: 0.75 }), project: "/w/app", projectName: "app", known: true };
const tool: ProjectRow = { ...sum({ tokens: 50_000, share: 0.25, topProject: "/tmp/tool", topProjectName: "tool", topProjectKnown: false }), project: "/tmp/tool", projectName: "tool", known: false };
const nowhere: ProjectRow = { ...sum({ tokens: 500, share: 0.01, requests: 1, sessions: 1, topProject: "", topProjectName: "No folder recorded", topProjectKnown: false }), project: "", projectName: "No folder recorded", known: false };
const day = (d: string, weekday: string, over: Partial<Sum> = {}): DayRow & Record<string, unknown> => ({ ...sum(over), day: d, weekday, m0: 60_000, m1: 40_000 });
const days = [day("2026-03-01", "Sun"), day("2026-03-02", "Mon", { cost: null, pricedShare: 0 })];
const s1: SessionRow = { ...sum({ tokens: 120_000 }), id: "aaaaaaaa-1111", name: "Session aaaaaaaa", runtime: "claude", runtimeLabel: "Claude Code", project: "/w/app", projectName: "app", known: true, models: 1 };
const s2: SessionRow = { ...sum({ tokens: 80_000, cost: null, pricedShare: 0, topModel: "gpt-x" }), id: "bbbbbbbb-2222", name: "Session bbbbbbbb", runtime: "codex", runtimeLabel: "Codex", project: "/tmp/tool", projectName: "tool", known: false, models: 1 };
const hours = Array.from({ length: 24 }, (_, h) => ({ hour: String(h).padStart(2, "0"), tokens: h === 9 ? 200_000 : 0, requests: h === 9 ? 24 : 0, sessions: h === 9 ? 3 : 0, cost: h === 9 ? 1.5 : 0, m0: 0, m1: 0 }));
const series = [
  { key: "m0", id: "model-a", label: "Model A" },
  { key: "m1", id: "gpt-x", label: "gpt-x" },
];
const shared = { available: true, reason: null, fix: null, today: "2026-03-02", prices, index, series, byHour: hours };
const range = { kind: "range" as const, days: 30, from: "2026-02-01", to: "2026-03-02" };

const summary: Summary = {
  ...shared,
  scope: range,
  totals: totals(),
  byDay: days,
  byModel: [modelA, modelB],
  byProject: [app, tool, nowhere],
  byRuntime: [
    { ...sum(), runtime: "claude", label: "Claude Code" },
    { ...sum({ cost: null, pricedShare: 0, topModel: "gpt-x" }), runtime: "codex", label: "Codex" },
  ],
  sessions: [s1, s2],
  sessionCount: 3,
  now: {
    today: { ...sum({ tokens: 42_000, cost: 0.42 }), from: "2026-03-02", to: "2026-03-02" },
    yesterday: { ...sum({ tokens: 0, cost: 0, requests: 0 }), from: "2026-03-01", to: "2026-03-01" },
    week: { ...sum(), from: "2026-03-02", to: "2026-03-02" },
    month: { ...sum(), from: "2026-03-01", to: "2026-03-02" },
  },
  budget: null,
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

const noFilter = { runtime: null, hour: null, model: null, project: null, session: null, agent: null };
const sessionsReport: SessionsReport = {
  available: true, reason: null, fix: null, today: "2026-03-02", prices, index,
  scope: range, filter: noFilter, totals: totals(), sessions: [s1, s2], sessionCount: 2,
};

const requestsReport: RequestsReport = {
  available: true, reason: null, fix: null, today: "2026-03-02", prices, index, scope: range, filter: noFilter, totals: totals(),
  requests: [
    { key: "aaaaaaaa-1111:1:0", time: "2026-03-02T09:05:00Z", day: "2026-03-02", hour: "09", model: "model-a", modelName: "Model A", priced: true, project: "/w/app", projectName: "app", known: true, session: "aaaaaaaa-1111", runtime: "claude", runtimeLabel: "Claude Code", agent: false, input: 100, output: 50, cacheWrite: 0, cacheRead: 0, tokens: 150, cost: 0.0014 },
    { key: "bbbbbbbb-2222:2:1", time: "2026-03-02T09:00:00Z", day: "2026-03-02", hour: "09", model: "gpt-x", modelName: "gpt-x", priced: false, project: "/tmp/tool", projectName: "tool", known: false, session: "bbbbbbbb-2222", runtime: "codex", runtimeLabel: "Codex", agent: true, input: 10, output: 20, cacheWrite: 0, cacheRead: 30, tokens: 60, cost: null },
  ],
  requestCount: 2,
};

const filesReport: FilesReport = {
  available: true, reason: null, fix: null, today: "2026-03-02", prices, index,
  filter: { runtime: null, session: null, changed: false, duplicates: false },
  files: [
    { path: "~/.claude/projects/-w-app/aaaaaaaa-1111.jsonl", fullPath: "/Users/me/.claude/projects/-w-app/aaaaaaaa-1111.jsonl", name: "aaaaaaaa-1111.jsonl", runtime: "claude", runtimeLabel: "Claude Code", session: "aaaaaaaa-1111", agent: false, size: 4096, modified: "2026-03-02T17:30:00Z", requests: 12, counted: 12, duplicates: 0, models: 1, folder: "/w/app", project: "/w/app", projectName: "app", known: true, readAt: "2026-03-02T18:00:00Z", readLast: true },
    { path: "~/.codex/sessions/rollout.jsonl", fullPath: "/Users/me/.codex/sessions/rollout.jsonl", name: "rollout.jsonl", runtime: "codex", runtimeLabel: "Codex", session: "bbbbbbbb-2222", agent: false, size: 2048, modified: "2026-03-02T12:00:00Z", requests: 13, counted: 12, duplicates: 1, models: 1, folder: "/tmp/tool", project: "/tmp/tool", projectName: "tool", known: false, readAt: "2026-03-01T08:00:00Z", readLast: false },
  ],
  fileCount: 2,
};

const unavailable = { ...nothing, available: false, reason: "No Claude Code or Codex transcripts were found on this Mac.", fix: "Run a Claude Code or Codex session, then open this screen again." };

/** The section with this title (a level-2 heading; the screen title is level 1). */
const table = (title: string) => screen.getByRole("heading", { name: title, level: 2 }).closest("section")!;
const summaryAt = (path: string, mock: Record<string, unknown> = { "usage.summary": summary }) => renderScreen(<UsageSummary />, { mock, path, route: "/usage" });

/** Where the router is now, so a test can say where a click led rather than only that it led away. */
function At() {
  const l = useLocation();
  return <div data-testid="at">{l.pathname + l.search}</div>;
}
const at = () => screen.getByTestId("at").textContent;
/** The summary with the probe beside it, on a route that keeps both mounted wherever a drill under /usage lands. */
const summaryProbed = (path: string) => renderScreen(<><UsageSummary /><At /></>, { mock: { "usage.summary": summary }, path, route: "/usage/*" });

/** jsdom measures nothing, so the responsive charts and the flow are given a size to draw in. */
function measured() {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(220);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 640, height: 220, top: 0, left: 0, right: 640, bottom: 220, x: 0, y: 0, toJSON: () => ({}) });
  });
  afterEach(() => vi.restoreAllMocks());
}

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("usage routes", () => {
  it("covers the sidebar path, the lists and every detail path", () => {
    expect(routes.map((r) => r.path)).toEqual(["/usage", "/usage/sessions", "/usage/requests", "/usage/files", "/usage/days/:day", "/usage/models/:id", "/usage/projects/:id"]);
  });
});

describe("usage datasets", () => {
  it("have unique ids in the domain, a name field among their fields, and a list screen that exists", () => {
    const ids = datasets.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of datasets) {
      expect(d.id.startsWith("usage.")).toBe(true);
      expect(d.domain).toBe("usage");
      expect(d.fields.map((f) => f.key)).toContain(d.nameField);
      if (d.dateField) expect(d.fields.map((f) => f.key)).toContain(d.dateField);
      expect(matchRoutes(routes, d.listTo.split("?")[0])).not.toBeNull();
    }
  });

  it("pull their rows out of answers shaped like the Rust and lead each row to its record", () => {
    const by = (id: string) => datasets.find((d) => d.id === id)!;
    const byDay = by("usage.byDay").rows(summary);
    expect(byDay.map((r) => r.day)).toEqual(["2026-03-01", "2026-03-02"]);
    expect(by("usage.byDay").detailTo!(byDay[0])).toBe("/usage/days/2026-03-01");
    const byModel = by("usage.byModel").rows(summary);
    expect(byModel).toHaveLength(2);
    expect(by("usage.byModel").detailTo!(byModel[0])).toBe("/usage/models/model-a");
    expect(by("usage.byModel").tone!(byModel[1])).toBe("warn");
    const byProject = by("usage.byProject").rows(summary);
    expect(by("usage.byProject").detailTo!(byProject[0])).toBe("/usage/projects/%2Fw%2Fapp");
    expect(by("usage.byProject").detailTo!(byProject[2])).toBe("/usage/sessions?project=none");
    expect(by("usage.byHour").rows(summary).map((r) => r.hour)).toEqual(["09"]);
    expect(by("usage.byHour").detailTo!({ hour: "09" })).toBe("/usage/sessions?hour=09");
    expect(by("usage.byRuntime").detailTo!({ runtime: "codex" })).toBe("/usage/sessions?runtime=codex");
    const sessions = by("usage.sessions").rows(sessionsReport);
    expect(sessions.map((s) => s.name)).toEqual(["Session aaaaaaaa", "Session bbbbbbbb"]);
    expect(by("usage.sessions").detailTo!(sessions[0])).toBe("/sessions/aaaaaaaa-1111");
    expect(by("usage.requests").rows(requestsReport)).toHaveLength(2);
    expect(by("usage.files").rows(filesReport).map((f) => f.name)).toEqual(["aaaaaaaa-1111.jsonl", "rollout.jsonl"]);
    expect(by("usage.prices").rows(prices).map((p) => p.model)).toEqual(["model-a", "model-p"]);
    expect(by("usage.prices").detailTo!(by("usage.prices").rows(prices)[0])).toBe("/usage?tab=prices&model=model-a");
    expect(by("usage.ledger").rows(ledger)).toEqual([]);
    // The breakdowns share one call, so a view with three panels reads the summary once.
    expect(new Set(["usage.byDay", "usage.byModel", "usage.byProject"].map((id) => `${by(id).cmd} ${JSON.stringify(by(id).args)}`)).size).toBe(1);
  });

  it("say so where a count over their rows is not the whole number", () => {
    const by = (id: string) => datasets.find((d) => d.id === id)!;
    // The core caps these lists; until a dataset can name a total, a panel over them counts the rows it got.
    expect(by("usage.requests").about).toMatch(/newest 2,000.*requestCount is the true number/);
    expect(by("usage.requests").args).toEqual({ days: 2 });
    expect(by("usage.sessions").about).toMatch(/1,000 largest.*sessionCount is the true number/);
    // A bare date is not a date field: the shared grouping would read it as midnight UTC.
    expect(by("usage.prices").dateField).toBeUndefined();
  });

  it("never give a bare YYYY-MM-DD the date kind, which would show it a day early west of Greenwich", () => {
    const kind = (id: string, key: string) => datasets.find((d) => d.id === id)!.fields.find((f) => f.key === key)!.kind;
    expect(kind("usage.byDay", "day")).not.toBe("date");
    expect(kind("usage.byModel", "priceVerified")).not.toBe("date");
    expect(kind("usage.prices", "verified")).not.toBe("date");
    // Real times keep it.
    expect(kind("usage.byDay", "first")).toBe("date");
  });
});

describe("Usage and costs", () => {
  it("shows the overview: periods, the runtimes, the busiest hours and the top sessions, with tabs that carry the range", async () => {
    const { calls } = summaryAt("/usage");
    expect(await screen.findByText("Last 30 days")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "usage.summary")!.args).toEqual({ days: 30 });
    expect(screen.getByText(/Covers 50% of tokens/)).toBeInTheDocument();

    const tabs = within(screen.getByRole("navigation", { name: "Views" }));
    expect(tabs.getByRole("link", { name: "Models" })).toHaveAttribute("href", "/usage?tab=models");
    expect(tabs.getByRole("link", { name: "Sessions" })).toHaveAttribute("href", "/usage/sessions");
    expect(tabs.getByRole("link", { name: "Requests" })).toHaveAttribute("href", "/usage/requests");
    expect(tabs.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");

    // Each period leads to exactly the days it describes, not to a 7- or 30-day range.
    const periods = within(screen.getByText("This week").closest("tr")!);
    expect(periods.getByRole("button", { name: "See sessions" })).toBeInTheDocument();
    expect(periods.getByRole("link", { name: "2 sessions this week" })).toHaveAttribute("href", "/usage/sessions?from=2026-03-02&to=2026-03-02");
    expect(periods.getByRole("link", { name: "12 requests this week" })).toHaveAttribute("href", "/usage/requests?from=2026-03-02&to=2026-03-02");
    expect(within(screen.getByText("Today").closest("tr")!).getByRole("button", { name: "Open day" })).toBeInTheDocument();
    expect(within(screen.getByText("Yesterday").closest("tr")!).queryByRole("button")).toBeNull();

    const runtimes = within(table("By runtime"));
    expect(runtimes.getAllByRole("button", { name: "See sessions" })).toHaveLength(2);
    expect(runtimes.getByRole("link", { name: "gpt-x" })).toHaveAttribute("href", "/usage/models/gpt-x");
    expect(runtimes.getByRole("link", { name: "2 sessions for Codex" })).toHaveAttribute("href", "/usage/sessions?runtime=codex");

    const hoursTable = within(table("Busiest hours"));
    expect(hoursTable.getByText("09:00", { selector: "td *, td" })).toBeInTheDocument();
    expect(hoursTable.getByRole("button", { name: "See sessions" })).toBeInTheDocument();
    expect(hoursTable.getByRole("link", { name: "3 sessions at 09:00" })).toHaveAttribute("href", "/usage/sessions?hour=09");
    expect(hoursTable.queryByRole("link", { name: "No price" })).toBeNull();

    const sessions = within(table("Top sessions"));
    expect(sessions.getByText("Session aaaaaaaa")).toBeInTheDocument();
    expect(sessions.getByRole("link", { name: "app" })).toHaveAttribute("href", "/usage/projects/%2Fw%2Fapp");
    expect(sessions.getAllByRole("link", { name: "model-a" })[0]).toHaveAttribute("href", "/usage/models/model-a");
    // The share of tokens by sub-agents leads to those requests; a count's accessible name says what it counts.
    expect(sessions.getByRole("link", { name: "21% of tokens by sub-agents in Session aaaaaaaa" })).toHaveAttribute("href", "/usage/requests?session=aaaaaaaa-1111&agent=yes");
    expect(sessions.getByRole("link", { name: "12 requests for Session bbbbbbbb" })).toHaveAttribute("href", "/usage/requests?session=bbbbbbbb-2222");
    expect(screen.queryByRole("link", { name: "2" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "By model" })).not.toBeInTheDocument();
  });

  it("lists the models on their tab; a missing price leads to the Prices tab and the runtimes to their sessions", async () => {
    summaryAt("/usage?tab=models");
    const models = within(await waitFor(() => table("By model")));
    expect(models.getByText("Model A")).toBeInTheDocument();
    expect(models.getByRole("button", { name: "Add price" })).toBeInTheDocument();
    expect(models.getByRole("link", { name: "No price" })).toHaveAttribute("href", "/usage?tab=prices&model=gpt-x");
    expect(models.getByRole("link", { name: "1 of 2 models" })).toHaveAttribute("href", "/usage?tab=models&models=unpriced");
    expect(models.getByRole("link", { name: "Codex" })).toHaveAttribute("href", "/usage/sessions?runtime=codex&model=gpt-x");
    expect(models.getByRole("link", { name: "2 sessions for Model A" })).toHaveAttribute("href", "/usage/sessions?model=model-a");
    expect(models.getByRole("link", { name: "12 requests for gpt-x" })).toHaveAttribute("href", "/usage/requests?model=gpt-x");
    expect(screen.getByRole("link", { name: "Overview" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "Models" })).toHaveAttribute("aria-current", "page");
  });

  it("narrows the models table to the unpriced ones from the address", async () => {
    summaryAt("/usage?tab=models&models=unpriced");
    const models = within(await waitFor(() => table("By model")));
    expect(models.getByText("gpt-x", { selector: "div" })).toBeInTheDocument();
    expect(models.queryByText("Model A")).not.toBeInTheDocument();
    expect(models.getByRole("button", { name: "No price (1)" })).toHaveAttribute("aria-pressed", "true");
  });

  it("opens a model from its row", async () => {
    summaryProbed("/usage?tab=models");
    await userEvent.click(within(await waitFor(() => table("By model"))).getByText("Model A"));
    await waitFor(() => expect(at()).toBe("/usage/models/model-a"));
  });

  it("gives the requests with no folder a place: their sessions", async () => {
    summaryProbed("/usage?tab=projects");
    const projects = within(await waitFor(() => table("By project")));
    expect(projects.getByText("tool")).toBeInTheDocument();
    expect(projects.getByRole("button", { name: "Open project" })).toBeInTheDocument();
    expect(projects.getByRole("button", { name: "See sessions" })).toBeInTheDocument();
    expect(projects.getByRole("link", { name: "2 sessions for app" })).toHaveAttribute("href", "/usage/sessions?project=%2Fw%2Fapp");
    await userEvent.click(projects.getByText("No folder recorded"));
    await waitFor(() => expect(at()).toBe("/usage/sessions?project=none"));
  });

  it("opens a day from its Suggested button on the Days tab", async () => {
    summaryProbed("/usage?tab=days");
    const daysTable = within(await waitFor(() => table("By day")));
    expect(daysTable.getAllByRole("button", { name: "Open day" })).toHaveLength(2);
    // Newest day first; the count names its day in the words the Day column shows.
    expect(daysTable.getAllByRole("link", { name: /^2 sessions for / })[0]).toHaveAttribute("href", "/usage/sessions?day=2026-03-02");
    await userEvent.click(daysTable.getAllByRole("button", { name: "Open day" })[0]);
    await waitFor(() => expect(at()).toBe("/usage/days/2026-03-02"));
  });

  describe("chart drills", () => {
    measured();

    it("opens a day from a bar of Tokens by day, by keyboard", async () => {
      summaryProbed("/usage");
      const chart = within(await waitFor(() => table("Tokens by day")));
      const bars = chart.getAllByRole("button", { name: /Model A 60k$/ });
      expect(bars).toHaveLength(2);
      bars[0].focus();
      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(at()).toBe("/usage/days/2026-03-01"));
    });

    it("opens the sessions of an hour from a bar of Busiest hours", async () => {
      summaryProbed("/usage");
      const chart = within(await waitFor(() => table("Busiest hours")));
      const bar = chart.getAllByRole("button", { name: /^09:00: / })[0];
      bar.focus();
      await userEvent.keyboard(" ");
      await waitFor(() => expect(at()).toBe("/usage/sessions?hour=09"));
    });

    it("opens a model from its slice of the donut, and the grey slice narrows the table", async () => {
      summaryProbed("/usage?tab=models");
      const models = within(await waitFor(() => table("By model")));
      const slice = models.getByRole("button", { name: /^Model A: / });
      slice.focus();
      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(at()).toBe("/usage/models/model-a"));
    });

    it("opens the transcript files from the first step of How counted", async () => {
      summaryProbed("/usage?tab=counting");
      await waitFor(() => table("How this is counted"));
      const step = screen.getByTestId("rf__node-transcripts");
      expect(step).toHaveAttribute("role", "button");
      step.focus();
      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(at()).toBe("/usage/files"));
    });
  });

  it("switches the range, asks for that many days and stays on the tab", async () => {
    const { calls } = summaryAt("/usage?tab=models");
    await waitFor(() => table("By model"));
    await userEvent.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "usage.summary" && c.args.days === 7)).toBe(true));
    expect(screen.getByRole("heading", { name: "By model" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "All time" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "usage.summary" && c.args.days === 0)).toBe(true));
  });

  it("offers to add a price for a model without one, through the preview step, without asking for a context", async () => {
    const preview = { effect: "Opens ~/agent-runtime-config/models/acme.json so you can add or correct a price.", command: "open /p/acme.json", cwd: null, destructive: false };
    const { calls } = summaryAt("/usage?tab=models", {
      "usage.summary": summary,
      "usage.open_prices": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Opened" } : { preview }),
    });
    await userEvent.click(within(await waitFor(() => table("By model"))).getByRole("button", { name: "Add price" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "usage.open_prices").length).toBe(2));
    expect(calls.find((c) => c.cmd === "usage.open_prices")!.args).toEqual({ file: "acme.json" });
    expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument();
  });

  it("holds the price actions, with the reason, until the price folder exists", async () => {
    const missing = { ...summary, prices: { ...prices, dirExists: false, files: [] } };
    summaryAt("/usage?tab=models", { "usage.summary": missing });
    const button = within(await waitFor(() => table("By model"))).getByRole("button", { name: "Add price" });
    expect(button).toBeDisabled();
    await userEvent.hover(button.parentElement!);
    expect((await screen.findAllByText(/does not exist yet/))[0]).toBeInTheDocument();
  });

  it("rebuilds the index as a previewed change", async () => {
    const preview = { effect: "Reads every transcript again.", command: "rewrite usage-index.json", cwd: null, destructive: false };
    const { calls } = summaryAt("/usage", {
      "usage.summary": summary,
      "usage.rebuild": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Read 4 transcripts" } : { preview }),
    });
    await userEvent.click((await screen.findAllByRole("button", { name: "Rebuild index" }))[0]);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "usage.rebuild" && c.args.confirm).length).toBe(1));
  });

  it("shows how much of the monthly budget is spent, when one is set", async () => {
    const budget = { monthlyUsd: 50, spentThisMonthUsd: 40, share: 0.8, month: "2026-03", from: "2026-03-01", to: "2026-03-02", unpricedTokens: 0 };
    renderScreen(<UsageSummary />, { mock: { "usage.summary": { ...summary, budget } }, path: "/usage", route: "/usage" });
    expect(await screen.findByText("$40 of $50 this month (80%)")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Spent of budget" })).toHaveAttribute("aria-valuenow", "80");
    expect(screen.getByRole("link", { name: "Change the budget" })).toHaveAttribute("href", "/settings");
    // The spend leads to the sessions of exactly this month.
    expect(screen.getByRole("link", { name: "$40 of $50 this month (80%)" })).toHaveAttribute("href", "/usage/sessions?from=2026-03-01&to=2026-03-02");
  });

  it("says so once the budget is over, and shows no line without a budget", async () => {
    const budget = { monthlyUsd: 50, spentThisMonthUsd: 62.5, share: 1.25, month: "2026-03", from: "2026-03-01", to: "2026-03-02", unpricedTokens: 500 };
    const { unmount } = renderScreen(<UsageSummary />, { mock: { "usage.summary": { ...summary, budget } }, path: "/usage", route: "/usage" });
    expect(await screen.findByText("$63 of $50 this month (125%)")).toBeInTheDocument();
    expect(screen.getByText(/Over budget\./)).toBeInTheDocument();
    expect(screen.getByText(/500 tokens have no price/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Spent of budget" })).toHaveAttribute("aria-valuenow", "100");
    unmount();
    renderScreen(<UsageSummary />, { mock: { "usage.summary": { ...summary, budget: null } }, path: "/usage", route: "/usage" });
    await screen.findByText("Last 30 days");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("shows the prices with the asked-for model explained when it has none, and each price leading to the models it covers", async () => {
    summaryAt("/usage?tab=prices&model=gpt-x");
    const asked = within(await waitFor(() => table("Asked for")));
    expect(asked.getByText("No price")).toBeInTheDocument();
    expect(asked.getByRole("button", { name: "Add price" })).toBeInTheDocument();
    expect(asked.getByText(/No price file lists a model with the id gpt-x/)).toBeInTheDocument();
    const pricesTable = within(table("Prices"));
    expect(pricesTable.getByRole("link", { name: "Yes" })).toHaveAttribute("href", "/usage/models/model-a");
    expect(pricesTable.getByText("Model P")).toBeInTheDocument();
    expect(pricesTable.getByRole("button", { name: "Use your own price" })).toBeInTheDocument();
    // A published price's source is a web page, which is text, not a file to open.
    expect(pricesTable.getByText("https://acme.example/pricing")).toBeInTheDocument();
  });

  it("marks the price row of a priced model that was asked for", async () => {
    summaryAt("/usage?tab=prices&model=model-a");
    const pricesTable = within(await waitFor(() => table("Prices")));
    expect(screen.queryByRole("heading", { name: "Asked for" })).not.toBeInTheDocument();
    expect(pricesTable.getByText("Model A").closest("tr")).toHaveClass("bg-act-soft/60");
  });

  it("explains how it is counted, one fact per row, with each count leading to its rows and each path to its file", async () => {
    const preview = { effect: "Shows ~/.claude/projects in Finder.", command: "open -R /Users/me/.claude/projects", cwd: null, destructive: false };
    const { calls } = summaryAt("/usage?tab=counting", {
      "usage.summary": summary,
      "inspect.reveal": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Shown" } : { preview }),
    });
    const counting = within(await waitFor(() => table("How this is counted")));
    expect(counting.getByText("The Workbench has not recorded any cost receipts on this Mac.")).toBeInTheDocument();
    expect(counting.getByRole("link", { name: "3 files" })).toHaveAttribute("href", "/usage/files?runtime=claude");
    expect(counting.getByRole("link", { name: "24 requests" })).toHaveAttribute("href", "/usage/requests?range=all");
    // The duplicates lead to the files that hold one, and a count of one reads as one.
    expect(counting.getByRole("link", { name: "1 request" })).toHaveAttribute("href", "/usage/files?duplicates=yes");
    // The files read at the last refresh are listed whichever call read them; this call read none.
    expect(counting.getByRole("link", { name: "2 files" })).toHaveAttribute("href", "/usage/files?changed=yes");
    expect(counting.getByText("Nothing had changed")).toBeInTheDocument();
    // One price file per row, each opening at its source.
    expect(counting.getByRole("button", { name: "acme.json" })).toHaveAttribute("title", "Open this file in your editor");
    expect(counting.getByText("Price file")).toBeInTheDocument();
    // One value per cell: the row's value cell holds the link and nothing else.
    expect(counting.getByRole("link", { name: "1 request" }).parentElement!.textContent).toBe("1 request");
    await userEvent.click(counting.getByRole("button", { name: "~/.claude/projects" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "inspect.reveal").length).toBe(2));
    expect(calls.find((c) => c.cmd === "inspect.reveal")!.args).toEqual({ path: "~/.claude/projects" });
  });

  it("says so when the range holds no usage and offers all time, with the transcripts behind the count", async () => {
    summaryAt("/usage", { "usage.summary": nothing });
    expect(await screen.findByText("No usage in the last 30 days")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show all time" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "4 transcripts" })).toHaveAttribute("href", "/usage/files");
  });

  it("says the models are free, not unpriced, when every priced cost in the range is zero", async () => {
    const free: Summary = { ...summary, totals: totals({ cost: 0, pricedShare: 1, unpricedTokens: 0 }), byDay: days.map((d) => ({ ...d, cost: 0, pricedShare: 1 })) };
    summaryAt("/usage", { "usage.summary": free });
    expect(await screen.findByText("Every priced model used in this range is free")).toBeInTheDocument();
    expect(screen.queryByText("No cost can be estimated for this range")).toBeNull();
  });

  it("names a ledger file that was not read and counts the ledger's events as what they are", async () => {
    const read: Ledger = {
      ...ledger, available: true, reason: undefined, fix: undefined, events: 7, recorded: 3, duplicates: 2, unrecorded: 1, invalid: 1,
      problems: [{ file: "usage-events.jsonl", path: "~/agent-runtime-config/local/cost-attribution/usage-events.jsonl", reason: "is 80.0 MB, over the 64.0 MB MacBolt reads, so it was not counted" }],
    };
    summaryAt("/usage?tab=counting", { "usage.summary": { ...summary, ledger: read } });
    const counting = within(await waitFor(() => table("How this is counted")));
    expect(counting.getByText("7 events in the ledger")).toBeInTheDocument();
    expect(counting.queryByText(/recorded events/)).toBeNull();
    expect(counting.getByText("With an amount")).toBeInTheDocument();
    expect(counting.getByText("Invalid")).toBeInTheDocument();
    expect(counting.getByText("Not read")).toBeInTheDocument();
    expect(counting.getByText(/usage-events.jsonl is 80.0 MB/)).toBeInTheDocument();
  });

  it("says why when no transcripts exist", async () => {
    summaryAt("/usage", { "usage.summary": unavailable });
    expect(await screen.findByText("No Claude Code or Codex transcripts were found on this Mac.")).toBeInTheDocument();
    expect(screen.getByText("Run a Claude Code or Codex session, then open this screen again.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "By runtime" })).not.toBeInTheDocument();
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
  it("shows a day with its sessions, each count leading to its rows, and opens a session from its row", async () => {
    const { calls } = renderScreen(<UsageDay />, { mock: { "usage.day": dayReport }, path: "/usage/days/2026-03-02", route: "/usage/days/:day" });
    const sessions = within(await waitFor(() => table("Sessions")));
    expect(calls.find((c) => c.cmd === "usage.day")!.args).toEqual({ day: "2026-03-02" });
    const sourceOf = (field: string) => screen.getByRole("rowheader", { name: field }).closest("tr")!.querySelectorAll("td")[1]!;
    expect(sourceOf("Top model")).toHaveTextContent("usage.day");
    expect(screen.getByRole("link", { name: "Usage and costs" })).toHaveAttribute("href", "/usage");
    expect(screen.getByRole("button", { name: "Previous day" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Next day" })).toBeDisabled();
    const facts = within(table("This day"));
    expect(facts.getByRole("link", { name: "24" })).toHaveAttribute("href", "/usage/requests?day=2026-03-02");
    expect(facts.getByRole("link", { name: "3" })).toHaveAttribute("href", "/usage/sessions?day=2026-03-02");
    // The cost is one value; how much of the tokens it covers is its own row, leading to the unpriced models.
    expect(facts.getByText("$1.50")).toBeInTheDocument();
    // On one day, the unpriced models are this day's own By model table, not the last 30 days'.
    expect(facts.getByRole("link", { name: "50% of tokens" })).toHaveAttribute("href", "/usage/days/2026-03-02");
    expect(facts.queryByText(/covers 50%/)).toBeNull();
    expect(facts.getByRole("link", { name: "09:00" })).toHaveAttribute("href", "/usage/sessions?day=2026-03-02&hour=09");
    expect(facts.getByRole("link", { name: "13% of tokens" })).toHaveAttribute("href", "/usage/requests?day=2026-03-02&agent=yes");
    expect(facts.getAllByRole("button", { name: "~/Library/Application Support/MacBolt/cache/usage-index.json" }).length).toBeGreaterThan(0);
    expect(within(table("Tokens by hour")).getByRole("button", { name: "See sessions" })).toBeInTheDocument();
    // A session's counts on this screen are for this day, so its request links keep the day.
    expect(sessions.getByRole("link", { name: "12 requests for Session aaaaaaaa" })).toHaveAttribute("href", "/usage/requests?day=2026-03-02&session=aaaaaaaa-1111");
    expect(sessions.getByRole("link", { name: "21% of tokens by sub-agents in Session aaaaaaaa" })).toHaveAttribute("href", "/usage/requests?day=2026-03-02&session=aaaaaaaa-1111&agent=yes");
    await userEvent.click(sessions.getByText("Session bbbbbbbb"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("says so for a day without usage", async () => {
    const empty: DayReport = { ...dayReport, totals: nothing.totals, sessions: [], sessionCount: 0, byModel: [], byProject: [] };
    renderScreen(<UsageDay />, { mock: { "usage.day": empty }, path: "/usage/days/2026-03-02", route: "/usage/days/:day" });
    expect(await screen.findByText(/^No usage on /)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open the last day with usage" })).toBeInTheDocument();
  });

  it("shows a model without a price as needing one, with its requests behind the id", async () => {
    const { calls } = renderScreen(<UsageModel />, { mock: { "usage.model": modelReport }, path: "/usage/models/gpt-x", route: "/usage/models/:id" });
    expect(await screen.findByText(/No price file lists a model with the id gpt-x/)).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "usage.model")!.args).toEqual({ id: "gpt-x" });
    expect(screen.getAllByRole("button", { name: "Add price" }).length).toBeGreaterThan(0);
    expect(within(table("This model")).getAllByRole("link", { name: "No price" })[0]).toHaveAttribute("href", "/usage?tab=prices&model=gpt-x");
    expect(screen.getByRole("link", { name: "message.model in 24 requests" })).toHaveAttribute("href", "/usage/requests?range=all&model=gpt-x");
    expect(within(table("By project")).getByText("tool")).toBeInTheDocument();
    expect(within(table("Sessions")).getByText("Session bbbbbbbb")).toBeInTheDocument();
  });

  it("shows a project and links to the project itself when MacBolt knows it", async () => {
    const { calls } = renderScreen(<UsageProject />, { mock: { "usage.project": projectReport }, path: "/usage/projects/%2Fw%2Fapp", route: "/usage/projects/:id" });
    expect(await screen.findByText("/w/app")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "usage.project")!.args).toEqual({ id: "/w/app" });
    expect(screen.getAllByRole("button", { name: "Open project" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "cwd in 24 requests" })).toHaveAttribute("href", "/usage/requests?range=all&project=%2Fw%2Fapp");
    expect(within(table("Sessions")).getByText("Session aaaaaaaa")).toBeInTheDocument();
    expect(within(table("By day")).getAllByRole("button", { name: "Open day" })).toHaveLength(2);
  });

  it("narrows a project's models table to the ones past the chart's own colours", async () => {
    const many: ProjectReport = { ...projectReport, byModel: [modelA, modelB], series: [series[0]] };
    renderScreen(<UsageProject />, { mock: { "usage.project": many }, path: "/usage/projects/%2Fw%2Fapp?models=other", route: "/usage/projects/:id" });
    const models = within(await waitFor(() => table("By model")));
    expect(models.getByText("gpt-x", { selector: "div" })).toBeInTheDocument();
    expect(models.queryByText("Model A")).not.toBeInTheDocument();
    expect(models.getByRole("button", { name: "Other models" })).toHaveAttribute("aria-pressed", "true");
    expect(models.getByRole("button", { name: "All" })).toBeInTheDocument();
  });

  it("says so for a folder no session ran in", async () => {
    const none: ProjectReport = { ...projectReport, scope: { kind: "project", project: "/w/none", projectName: "none", known: false, seen: false }, totals: nothing.totals };
    renderScreen(<UsageProject />, { mock: { "usage.project": none }, path: "/usage/projects/%2Fw%2Fnone", route: "/usage/projects/:id" });
    expect(await screen.findByText("No session ran in none")).toBeInTheDocument();
  });

  it("lists every session in the range, with the facts above it as a ruled table", async () => {
    const { calls } = renderScreen(<UsageSessions />, { mock: { "usage.sessions": sessionsReport }, path: "/usage/sessions", route: "/usage/sessions" });
    expect(await screen.findByText("Session aaaaaaaa")).toBeInTheDocument();
    expect(screen.getByText("Session bbbbbbbb")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "usage.sessions")!.args).toEqual({ days: 30 });
    expect(screen.getByRole("heading", { name: "Sessions", level: 1 })).toBeInTheDocument();
    expect(screen.getByText("in the last 30 days")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "24" })).toHaveAttribute("href", "/usage/requests");
    // The sessions count names this very list, so it is text, and the range is changed in the header alone.
    expect(screen.queryByRole("link", { name: "3" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change range" })).toBeNull();
    expect(screen.getByRole("button", { name: "30 days" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("definition")).not.toBeInTheDocument();
  });

  it("asks the core for one runtime when the address names it, and offers the way back", async () => {
    const { calls } = renderScreen(<UsageSessions />, {
      mock: { "usage.sessions": (a: { runtime?: string }) => (a.runtime === "codex" ? { ...sessionsReport, filter: { ...noFilter, runtime: "codex" }, sessions: [s2], sessionCount: 1 } : sessionsReport) },
      path: "/usage/sessions?runtime=codex",
      route: "/usage/sessions",
    });
    expect(await screen.findByText("Session bbbbbbbb")).toBeInTheDocument();
    expect(screen.queryByText("Session aaaaaaaa")).not.toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "usage.sessions")!.args).toEqual({ days: 30, runtime: "codex" });
    expect(screen.getByText("Codex only")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Show every session" })[0]).toBeInTheDocument();
  });

  it("passes a day, an hour and the no-folder group through to the core", async () => {
    const { calls } = renderScreen(<UsageSessions />, { mock: { "usage.sessions": sessionsReport }, path: "/usage/sessions?day=2026-03-02&hour=09&project=none", route: "/usage/sessions" });
    await screen.findByText("Session aaaaaaaa");
    expect(calls.find((c) => c.cmd === "usage.sessions")!.args).toEqual({ day: "2026-03-02", hour: "09", project: "" });
    expect(screen.getByText(/at 09:00, no folder recorded/)).toBeInTheDocument();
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

  it("lists the requests behind a count, newest first, each leading to its session", async () => {
    const { calls } = renderScreen(<UsageRequests />, { mock: { "usage.requests": requestsReport }, path: "/usage/requests?model=model-a", route: "/usage/requests" });
    const list = within(await waitFor(() => table("Requests")));
    expect(calls.find((c) => c.cmd === "usage.requests")!.args).toEqual({ days: 30, model: "model-a" });
    expect(list.getAllByRole("button", { name: "Open session" })).toHaveLength(2);
    expect(list.getByRole("link", { name: "Model A" })).toHaveAttribute("href", "/usage/models/model-a");
    expect(list.getByRole("link", { name: "No price" })).toHaveAttribute("href", "/usage?tab=prices&model=gpt-x");
    expect(list.getByRole("link", { name: "Yes" })).toHaveAttribute("href", "/usage/requests?model=model-a&agent=yes");
    // The requests count names this list and is text; the sessions count leads to the sessions with the same filter.
    expect(screen.queryByRole("link", { name: "24" })).toBeNull();
    expect(screen.getByRole("link", { name: "3" })).toHaveAttribute("href", "/usage/sessions?model=model-a");
    await userEvent.click(list.getByText("Model A"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("shows the requests of only some files as a number, never a link to a wider list", async () => {
    renderScreen(<UsageFiles />, { mock: { "usage.files": { ...filesReport, filter: { ...filesReport.filter, changed: true } } }, path: "/usage/files?changed=yes", route: "/usage/files" });
    await waitFor(() => table("Files"));
    expect(screen.getByText("24")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "24" })).toBeNull();
  });

  it("keeps a day or span scope on the Priced link instead of falling back to the last 30 days", async () => {
    renderScreen(<UsageSessions />, { mock: { "usage.sessions": sessionsReport }, path: "/usage/sessions?day=2026-03-02", route: "/usage/sessions" });
    expect(await screen.findByRole("link", { name: "50% of tokens" })).toHaveAttribute("href", "/usage/days/2026-03-02");
  });

  it("gives a span no Priced link, since no models list covers it", async () => {
    renderScreen(<UsageSessions />, { mock: { "usage.sessions": sessionsReport }, path: "/usage/sessions?from=2026-03-01&to=2026-03-02", route: "/usage/sessions" });
    expect(await screen.findByText("50% of tokens")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "50% of tokens" })).toBeNull();
  });

  it("lists the transcript files the index read and opens one through the core's check", async () => {
    const preview = { effect: "Opens the file in your editor.", command: "open /Users/me/.claude/projects/-w-app/aaaaaaaa-1111.jsonl", cwd: null, destructive: false };
    const { calls } = renderScreen(<UsageFiles />, {
      mock: { "usage.files": { ...filesReport, filter: { ...filesReport.filter, runtime: "claude" } }, "inspect.open": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Opened" } : { preview }) },
      path: "/usage/files?runtime=claude",
      route: "/usage/files",
    });
    const files = within(await waitFor(() => table("Files")));
    expect(calls.find((c) => c.cmd === "usage.files")!.args).toEqual({ runtime: "claude" });
    expect(files.getByText("rollout.jsonl")).toBeInTheDocument();
    // When a file was read is a time, not a coloured mark; the files behind the last read are their own list.
    expect(files.getByRole("columnheader", { name: /Read at/ })).toBeInTheDocument();
    expect(files.queryByText("Read")).toBeNull();
    expect(screen.getByRole("link", { name: "2 files" })).toHaveAttribute("href", "/usage/files?changed=yes");
    expect(screen.getByRole("link", { name: "1" })).toHaveAttribute("href", "/usage/files?runtime=claude&duplicates=yes");
    // A file's own count is plain: the requests list can narrow to its session, not to the file.
    expect(files.getByText("13")).toBeInTheDocument();
    expect(files.queryByRole("link", { name: "13" })).toBeNull();
    expect(screen.getByRole("link", { name: "24" })).toHaveAttribute("href", "/usage/requests?range=all&runtime=claude");
    await userEvent.click(files.getAllByRole("button", { name: "Open file" })[0]);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "inspect.open").length).toBe(2));
    expect(calls.find((c) => c.cmd === "inspect.open")!.args).toEqual({ path: "/Users/me/.claude/projects/-w-app/aaaaaaaa-1111.jsonl" });
  });
});

describe("today's usage datasets and the ledger's link", () => {
  const by = (id: string) => datasets.find((d) => d.id === id)!;

  it("read usage.day for today and lead each row to the day's own sessions, not the 30-day records", () => {
    for (const id of ["usage.todayByModel", "usage.todayByProject", "usage.todaySessions", "usage.todayByHour"]) {
      expect(by(id).cmd, id).toBe("usage.day");
      expect(by(id).args, id).toEqual({ day: "today" });
      expect(by(id).listTo, id).toBe("/usage/days/today");
    }
    const models = by("usage.todayByModel").rows(dayReport);
    expect(models.map((m) => m.scopeDay)).toEqual(["2026-03-02", "2026-03-02"]);
    expect(by("usage.todayByModel").detailTo!(models[0])).toBe("/usage/sessions?day=2026-03-02&model=model-a");
    const projects = by("usage.todayByProject").rows(dayReport);
    expect(by("usage.todayByProject").detailTo!(projects[0])).toBe("/usage/sessions?day=2026-03-02&project=%2Fw%2Fapp");
    const sessions = by("usage.todaySessions").rows(dayReport);
    expect(by("usage.todaySessions").detailTo!(sessions[0])).toBe("/sessions/aaaaaaaa-1111");
    const hours = by("usage.todayByHour").rows(dayReport);
    expect(hours.every((h) => (h.requests as number) > 0)).toBe(true);
    expect(by("usage.todayByHour").detailTo!(hours[0])).toBe(`/usage/sessions?day=2026-03-02&hour=${hours[0].hour}`);
  });

  it("sends a ledger line to the How counted tab narrowed to its class and repository", () => {
    expect(by("usage.ledger").detailTo!({ class: "agent", chargedTo: "me/app", basis: "tokens", resource: "opus", unit: "tok", value: 1, events: 1 })).toBe(
      "/usage?tab=counting&class=agent&chargedTo=me%2Fapp",
    );
    expect(by("usage.ledger").detailTo!({ class: "agent", chargedTo: null })).toBe("/usage?tab=counting&class=agent");
  });

  it("narrows the ledger lines from the address and offers every line back", async () => {
    const line = (cls: string, chargedTo: string | null) => ({ class: cls, chargedTo, basis: "tokens", resource: "opus", unit: "tok", value: 10, events: 2 });
    const withLedger: Summary = { ...summary, ledger: { ...ledger, available: true, reason: undefined, fix: undefined, events: 4, recorded: 4, rows: [line("agent", "me/app"), line("review", "me/app"), line("agent", "me/tool")] } };
    summaryAt("/usage?tab=counting&class=agent&chargedTo=me%2Fapp", { "usage.summary": withLedger });
    expect(await screen.findByText(/1 of 3 lines · only class agent, charged to me\/app/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "show every line" })).toHaveAttribute("href", "/usage?tab=counting");
    expect(screen.queryByText("me/tool")).not.toBeInTheDocument();
  });
});
