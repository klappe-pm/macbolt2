/// <reference types="node" />
import { readFileSync } from "node:fs";
import path from "node:path";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRoutes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fieldValue } from "@/lib/datasets";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { datasets, routes } from "./index";
import { HOOK_EVENTS } from "./shared";
import type { AgentDetail, AgentRow, AgentsList, EventRow, HooksStatus, Timeline } from "./types";

function Agents() {
  return useRoutes(routes);
}

const S1 = "aaaaaaaa-0000-4000-8000-000000000001";
const S2 = "bbbbbbbb-0000-4000-8000-000000000002";
const S3 = "cccccccc-0000-4000-8000-000000000003";
const SUB = `${S2}/agent-7`;

// ── Mock answers, shaped exactly like the Rust output ──────────────────────

const EVENTS = HOOK_EVENTS.map((e) => e.event);

const hooksOff: HooksStatus = {
  available: true, scriptInstalled: false, scriptCurrent: false,
  scriptPath: "~/Library/Application Support/MacBolt/hooks/macbolt-hook.sh", settingsPath: "~/.claude/settings.json", settingsExists: true, settingsProblem: null,
  registeredEvents: [], missingEvents: EVENTS, otherForwarders: ["agent-flow"], eventsDir: "~/Library/Application Support/MacBolt/events",
  lastEventAt: null, eventsToday: 0, unreadableLinesToday: 0,
  codex: { path: "~/.codex/hooks.json", exists: true, registered: false, note: "Codex has a hooks file. MacBolt does not write it yet, so Codex sessions are shown from their processes alone." },
  note: "Status is guessed from each process until MacBolt's hook is installed and registered.",
};
const hooksOn: HooksStatus = {
  ...hooksOff, scriptInstalled: true, scriptCurrent: true, registeredEvents: EVENTS, missingEvents: [],
  lastEventAt: new Date(Date.now() - 120_000).toISOString(), eventsToday: 42, note: "",
};

const action = (label: string, cmd: string, id: string, tone: string, project: string | null, subject: string) =>
  ({ label, kind: "launch" as const, cmd, args: { id }, tone: tone as "primary", project, subject }) as AgentRow["suggested"];

const base: Omit<AgentRow, "id" | "title" | "state" | "tone" | "suggested"> = {
  kind: "session", runtime: "Claude Code", parent: null, agentType: null,
  project: "/Users/me/projects/shop", projectName: "shop", projectKnown: true, cwd: "/Users/me/projects/shop",
  model: "claude-opus-5-6", permissionMode: "default", since: "2026-12-24T10:00:00Z", lastEventAt: "2026-12-24T10:00:30Z", lastEvent: "Notification",
  lastTool: "Bash", toolCalls: 4, failures: 0, subagents: 0, costToday: 1.25, setup: null, pid: 600, entrypoint: "cli", hooked: true,
  transcript: `~/.claude/projects/-Users-me-projects-shop/${S1}.jsonl`, to: `/agents/${S1}`, needsAnswer: false, stop: null,
};

const waiting: AgentRow = {
  ...base, id: S1, title: "Checkout form", state: "waiting", tone: "act", needsAnswer: true, setup: "deep-work",
  suggested: action("Answer", "sessions.show", S1, "primary", "/Users/me/projects/shop", "Checkout form"),
  stop: { label: "Stop", kind: "change", cmd: "agents.stop", args: { pid: 600 }, tone: "stop", subject: "Checkout form" },
};
const running: AgentRow = {
  ...base, id: S2, title: "Refactor the cart", state: "running", tone: "go", pid: 700, subagents: 1, failures: 2, costToday: null, lastEvent: "PreToolUse",
  to: `/agents/${S2}`, suggested: action("Show", "sessions.show", S2, "go", "/Users/me/projects/shop", "Refactor the cart"),
  stop: { label: "Stop", kind: "change", cmd: "agents.stop", args: { pid: 700 }, tone: "stop", subject: "Refactor the cart" },
};
const sub: AgentRow = {
  ...base, id: SUB, kind: "subagent", parent: S2, agentType: "Explore", title: "Explore", state: "running", tone: "go", pid: null, costToday: null,
  to: `/agents/${encodeURIComponent(SUB)}`, suggested: action("Show", "sessions.show", S2, "go", "/Users/me/projects/shop", "Explore"),
};
const idle: AgentRow = {
  ...base, id: S3, title: "Notes", state: "idle", tone: "none", hooked: false, project: "/Users/me/projects", projectName: "projects", projectKnown: false,
  lastEvent: null, lastTool: null, toolCalls: 0, pid: 800, costToday: null,
  suggested: action("Resume", "sessions.resume", S3, "plain", "/Users/me/projects", "Notes"),
};

const list = (hooks: HooksStatus, rows: AgentRow[] = [waiting, running, sub, idle]): AgentsList => ({
  available: true,
  rows,
  counts: { running: 1, waiting: 1, idle: 1, finished: 0, subagents: 1 },
  hooks,
  notes: hooks.scriptInstalled ? [] : ["Status is guessed from each process until MacBolt's hook is installed. Sessions it has heard from are marked hooked."],
  readAt: new Date().toISOString(),
});

const ev = (n: number, over: Partial<EventRow>): EventRow => ({
  id: `2026-12-24:${n}`, receivedAt: `2026-12-24T10:00:${String(n).padStart(2, "0")}Z`, day: "2026-12-24", event: "PreToolUse",
  sessionId: S1, agent: S1, cwd: "/Users/me/projects/shop", project: "/Users/me/projects/shop", projectName: "shop", projectKnown: true,
  tool: null, detail: "", agentId: null, agentType: null, notificationType: null, ok: true, durationMs: null, ...over,
});
const trail: EventRow[] = [
  ev(1, { event: "SessionStart" }),
  ev(2, { event: "UserPromptSubmit", detail: "Fix the checkout form" }),
  ev(3, { event: "PreToolUse", tool: "Bash", detail: "pnpm test <b>not html</b>" }),
  ev(4, { event: "PostToolUseFailure", tool: "Bash", detail: "pnpm test", ok: false, durationMs: 4000 }),
];

const timeline = (day = "2026-12-24", rows: EventRow[] = [...trail].reverse()): Timeline => ({
  available: true, day, file: `~/Library/Application Support/MacBolt/events/${day}.jsonl`, fileExists: true, session: null,
  rows, total: rows.length, truncated: false, unreadableLines: 0, bytes: 1200, partial: false, note: "",
  byDay: [{ day: "2026-12-23", count: 7 }, { day: "2026-12-24", count: 4 }],
  byEvent: [{ event: "PreToolUse", count: 1 }, { event: "PostToolUseFailure", count: 1 }, { event: "SessionStart", count: 1 }, { event: "UserPromptSubmit", count: 1 }],
  days: ["2026-12-24", "2026-12-23"],
});

const detail: AgentDetail = {
  row: waiting,
  events: trail,
  eventsTruncated: false,
  eventsTotal: trail.length,
  tree: {
    nodes: [
      { id: S1, label: "Checkout form", detail: "Claude Code · waiting", tone: "act", col: 0, row: 0 },
      { id: `${S1}/agent-1`, label: "Explore", detail: "finished · Read", tone: "none", col: 1, row: 0 },
    ],
    edges: [{ from: S1, to: `${S1}/agent-1` }],
  },
  transcript: waiting.transcript,
  session: null,
  configuration: {
    available: true, sourceRoot: "~/agent-runtime-config", matrixFile: "~/agent-runtime-config/projects/roots/control-plane.md",
    kinds: [{ kind: "skills", label: "Skill", total: 87, unmanaged: 2, pending: 62 }, { kind: "hooks", label: "Hook", total: 14, unmanaged: 1, pending: 14 }],
    pending: 76, branch: "main",
  },
  notes: [],
};

beforeEach(() => {
  useUi.setState({ context: null, filterToContext: true });
  // jsdom measures nothing, so charts and React Flow are given a size to draw in.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(220);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 640, height: 220, top: 0, left: 0, right: 640, bottom: 220, x: 0, y: 0, toJSON: () => ({}) });
});
afterEach(() => vi.restoreAllMocks());

// ── Agents tab ─────────────────────────────────────────────────────────────

describe("Agents", () => {
  it("lists sessions and subagents with their state, next action and project", async () => {
    renderScreen(<Agents />, { path: "/agents", mock: { "agents.list": list(hooksOn) } });
    const row = (await screen.findByRole("link", { name: "Checkout form" })).closest("tr")!;
    expect(within(row).getByText("Waiting on you")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Answer Checkout form" })).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "shop" })).toHaveAttribute("href", "/projects/%2FUsers%2Fme%2Fprojects%2Fshop");
    expect(within(row).getByRole("link", { name: "deep-work" })).toHaveAttribute("href", "/setups/deep-work");
    expect(within(row).getByText("$1.25")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Checkout form" })).toHaveAttribute("href", `/agents/${S1}`);

    const busy = screen.getByRole("link", { name: "Refactor the cart" }).closest("tr")!;
    expect(within(busy).getByText("Running")).toBeInTheDocument();
    expect(within(busy).getByText("2 failed")).toBeInTheDocument();
    // A missing price is a dash that says why, not a zero.
    expect(within(busy).getByTitle("No price")).toHaveTextContent("–");

    // A subagent is named by its type, and its parent is in a column of its own.
    const child = screen.getByRole("link", { name: "Explore" }).closest("tr")!;
    expect(within(child).getByRole("link", { name: "↳ Refactor the cart" })).toHaveAttribute("href", `/agents/${S2}`);
    expect(screen.getByRole("link", { name: "Explore" })).toHaveAttribute("href", `/agents/${encodeURIComponent(SUB)}`);

    // A folder that is not a project is plain text.
    const notes = screen.getByRole("link", { name: "Notes" }).closest("tr")!;
    expect(within(notes).getByText("projects").tagName).not.toBe("A");

    for (const header of ["Agent", "Suggested", "State", "Parent", "Project", "Since", "Last event", "Last tool", "Tool calls", "Failures", "Subagents", "Cost today", "Runtime", "Model", "Setup"]) {
      expect(screen.getByRole("columnheader", { name: header })).toBeInTheDocument();
    }
    expect(screen.getByText(/Hook events: last at 2m ago/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "42 today" })).toBeInTheDocument();
  });

  it("says status is guessed while the hook is not installed, with the way to the Hooks tab", async () => {
    renderScreen(<Agents />, { path: "/agents", mock: { "agents.list": list(hooksOff) } });
    expect(await screen.findByText("Status is guessed from processes until MacBolt's hook is installed.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Install the hook" })).toHaveAttribute("href", "/agents?view=hooks");
    // The core's note that says the same is not repeated.
    expect(screen.queryByText(/Sessions it has heard from are marked hooked/)).not.toBeInTheDocument();
  });

  it("filters by state from the chips, the one place the counts are shown", async () => {
    renderScreen(<Agents />, { path: "/agents", mock: { "agents.list": list(hooksOn) } });
    await screen.findByRole("link", { name: "Checkout form" });
    expect(screen.queryByLabelText("Sessions by state")).not.toBeInTheDocument();
    const chips = screen.getByRole("group", { name: "Show" });
    await userEvent.click(within(chips).getByRole("button", { name: /Waiting on you/ }));
    expect(screen.getByRole("link", { name: "Checkout form" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Refactor the cart" })).not.toBeInTheDocument();
    await userEvent.click(within(chips).getByRole("button", { name: /Subagents/ }));
    expect(screen.getByRole("link", { name: "Explore" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Checkout form" })).not.toBeInTheDocument();
    await userEvent.click(within(chips).getByRole("button", { name: /Finished/ }));
    expect(screen.getByText("No agent is finished")).toBeInTheDocument();
  });

  it("says nothing is running and offers to start one from a setup", async () => {
    renderScreen(<Agents />, { path: "/agents", mock: { "agents.list": { ...list(hooksOn, []), counts: { running: 0, waiting: 0, idle: 0, finished: 0, subagents: 0 } } } });
    expect(await screen.findByText("No agent is running. Start one from a setup.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Start an agent" }).length).toBeGreaterThan(0);
  });

  it("asks before stopping and sends the pid", async () => {
    const preview = { effect: "Stops the agent process 700 (Refactor the cart).", command: "kill -TERM 700", cwd: null, destructive: true };
    const { calls } = renderScreen(<Agents />, {
      path: "/agents",
      mock: { "agents.list": list(hooksOn), "agents.stop": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Stopped" } : { preview }) },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Stop Refactor the cart" }));
    expect(await screen.findByText("kill -TERM 700")).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "agents.stop" && c.args.confirm === true && c.args.pid === 700)).toBe(true));
  });
});

// ── Timeline ───────────────────────────────────────────────────────────────

describe("Timeline", () => {
  it("walks the day's events newest first, as text, and a bar picks the day", async () => {
    const { calls } = renderScreen(<Agents />, {
      path: "/agents?view=timeline",
      mock: { "agents.list": list(hooksOn), "hooks.status": hooksOn, "agents.timeline": (a: { day?: string }) => timeline(a.day ?? "2026-12-24", a.day === "2026-12-23" ? [ev(9, { event: "Stop", day: "2026-12-23" })] : undefined) },
    });
    const failed = (await screen.findByRole("cell", { name: "PostToolUseFailure" })).closest("tr")!;
    expect(within(failed).getByText("Failed")).toBeInTheDocument();
    expect(within(failed).getByRole("link", { name: "Checkout form" })).toHaveAttribute("href", `/agents/${S1}`);
    // Detail is text, never HTML.
    expect(screen.getByText("pnpm test <b>not html</b>")).toBeInTheDocument();
    const order = screen.getAllByRole("row").map((r) => r.textContent ?? "");
    expect(order.findIndex((t) => t.includes("PostToolUseFailure"))).toBeLessThan(order.findIndex((t) => t.includes("SessionStart")));

    const bars = within(screen.getByRole("group", { name: "Bar chart of Events" })).getAllByRole("button");
    bars[0].focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(calls.some((c) => c.cmd === "agents.timeline" && c.args.day === "2026-12-23")).toBe(true));
    expect(await screen.findByRole("cell", { name: "Stop" })).toBeInTheDocument();
    expect(screen.queryByRole("cell", { name: "PostToolUseFailure" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to today" })).toBeInTheDocument();
  });

  it("hides the chart when no hook event was recorded, and points to the Hooks tab", async () => {
    const empty: Timeline = { ...timeline("2026-12-24", []), byDay: Array.from({ length: 14 }, (_, i) => ({ day: `2026-12-${String(11 + i).padStart(2, "0")}`, count: 0 })), byEvent: [], days: [] };
    renderScreen(<Agents />, { path: "/agents?view=timeline", mock: { "agents.list": list(hooksOff), "hooks.status": hooksOff, "agents.timeline": empty } });
    expect(await screen.findByText("No hook events were recorded in the last 14 days")).toBeInTheDocument();
    expect(screen.queryByText("Events by day")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Bar chart of Events" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Day" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open the Hooks tab" })).toBeInTheDocument();
  });

  it("filters by event kind and by session", async () => {
    const { calls } = renderScreen(<Agents />, {
      path: `/agents?view=timeline&session=${S1}`,
      mock: { "agents.list": list(hooksOn), "hooks.status": hooksOn, "agents.timeline": timeline() },
    });
    await screen.findByRole("cell", { name: "PostToolUseFailure" });
    expect(calls.find((c) => c.cmd === "agents.timeline")?.args.session).toBe(S1);
    expect(within(screen.getByRole("group", { name: "Session" })).getByRole("button")).toHaveTextContent("Checkout form");
    await userEvent.click(within(screen.getByRole("group", { name: "Event" })).getByRole("button", { name: /SessionStart/ }));
    expect(screen.queryByRole("cell", { name: "PostToolUseFailure" })).not.toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "SessionStart" })).toBeInTheDocument();
  });
});

// ── Hooks ──────────────────────────────────────────────────────────────────

describe("Hooks", () => {
  it("says what installing does, then installs through a confirmed change", async () => {
    const preview = { effect: "Adds MacBolt's hook to ~/.claude/settings.json for 21 events, after saving a copy of the file.", command: "write … (no shell is run)", cwd: null, destructive: true };
    const { calls } = renderScreen(<Agents />, {
      path: "/agents?view=hooks",
      mock: { "hooks.status": hooksOff, "hooks.install": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Registered MacBolt's hook for 21 events." } : { preview }) },
    });
    expect(await screen.findByText("Adds one hook per event to ~/.claude/settings.json, after saving a backup of it.")).toBeInTheDocument();
    expect(screen.getByText(/Nothing of yours is removed/)).toBeInTheDocument();
    // The primary button sits by the "Not installed" state, above the status table.
    const install = screen.getByRole("button", { name: "Install the hook" });
    const state = screen.getAllByText("Not installed")[0];
    expect(state.compareDocumentPosition(screen.getByText("Hook script")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(install.compareDocumentPosition(screen.getByText("Hook script")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(state.closest("div")!.parentElement).toContainElement(install);
    expect(screen.queryByRole("button", { name: "Remove the hook" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Install the hook" }));
    expect(await screen.findByText(preview.effect)).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Install the hook" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "hooks.install" && c.args.confirm === true)).toBe(true));
  });

  it("offers removal once installed and lists every event it records", async () => {
    renderScreen(<Agents />, { path: "/agents?view=hooks", mock: { "hooks.status": hooksOn } });
    expect(await screen.findByRole("button", { name: "Remove the hook" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Install the hook" })).not.toBeInTheDocument();
    expect(screen.getByText("21 of 21")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "PermissionRequest" })).toHaveAttribute("href", "/agents?view=timeline&event=PermissionRequest");
  });

  it("names the same events the core registers", () => {
    const rust = readFileSync(path.join(process.cwd(), "crates/bolt-core/src/domains/agents/hooks.rs"), "utf8");
    const block = /pub const EVENTS: \[&str; \d+\] = \[([\s\S]*?)\];/.exec(rust)![1];
    expect(EVENTS).toEqual([...block.matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]));
  });
});

// ── Detail ─────────────────────────────────────────────────────────────────

describe("Agent detail", () => {
  it("shows the trail oldest first, the agents it started and where each value comes from", async () => {
    const { calls } = renderScreen(<Agents />, { path: `/agents/${S1}`, mock: { "agents.get": detail } });
    expect(await screen.findByRole("heading", { name: "Checkout form" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "agents.get")?.args.id).toBe(S1);
    const order = screen.getAllByRole("row").map((r) => r.textContent ?? "");
    expect(order.findIndex((t) => t.includes("SessionStart"))).toBeLessThan(order.findIndex((t) => t.includes("PostToolUseFailure")));
    expect(screen.getByText("4,000")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Flowchart" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Explore" })[0]).toHaveAttribute("href", `/agents/${encodeURIComponent(`${S1}/agent-1`)}`);
    expect(screen.getByText("hook events")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "deep-work" })).toHaveAttribute("href", "/setups/deep-work");
    expect(screen.getByText("Skills")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Newest first" })).toBeInTheDocument();
  });

  it("names the event, process or transcript every session field was read from", async () => {
    const user = userEvent.setup();
    const transcript = waiting.transcript!;
    const row: AgentRow = {
      ...waiting,
      agentType: "Explore",
      sources: { project: "hook event 2026-12-24:4", cwd: "hook event 2026-12-24:4", model: "hook event 2026-12-24:4", permissionMode: transcript, since: "process 600", agentType: "hook event 2026-12-24:3" },
    };
    const { calls } = renderScreen(<Agents />, { path: `/agents/${S1}`, mock: { "agents.get": { ...detail, row }, "inspect.open": { done: true, ok: true } } });
    const facts = (await screen.findByRole("rowheader", { name: "Permission mode" })).closest("table")!;
    const source = (field: string) => within(facts).getByRole("rowheader", { name: field }).closest("tr")!.querySelectorAll("td")[1]!;
    for (const th of within(facts).getAllByRole("rowheader")) expect(source(th.textContent!).textContent, th.textContent!).not.toBe("");
    expect(source("Project")).toHaveTextContent("hook event 2026-12-24:4");
    expect(source("Model")).toHaveTextContent("hook event 2026-12-24:4");
    expect(source("Agent type")).toHaveTextContent("hook event 2026-12-24:3");
    expect(source("Started")).toHaveTextContent("process 600");
    // The last event is named as a hook event, not as a bare event name.
    expect(source("Last event")).toHaveTextContent("Notification hook event");
    // A transcript path opens in the editor.
    await user.click(within(source("Permission mode")).getByRole("button", { name: transcript }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.open")?.args).toEqual({ path: transcript }));
  });

  it("falls back to the command when an older core sends no sources", async () => {
    renderScreen(<Agents />, { path: `/agents/${S1}`, mock: { "agents.get": detail } });
    const facts = (await screen.findByRole("rowheader", { name: "Model" })).closest("table")!;
    expect(within(facts).getByRole("rowheader", { name: "Model" }).closest("tr")!.querySelectorAll("td")[1]).toHaveTextContent("agents.get");
  });

  it("lists every agent it started, the ones the graph folds into its more box included", async () => {
    const drawn = Array.from({ length: 23 }, (_, i) => ({ id: `${S2}/worker-${i}`, label: `Worker ${i}`, detail: i === 0 ? "running · Grep" : "finished", tone: "none" as const }));
    const more: AgentDetail = {
      ...detail,
      row: { ...running, subagents: 25 },
      tree: {
        nodes: [{ id: S2, label: "Refactor the cart", detail: "Claude Code · running", tone: "go" }, ...drawn, { id: "more", label: "2 more", detail: "Listed in the table", tone: "none" }],
        edges: [...drawn.map((n) => ({ from: S2, to: n.id })), { from: S2, to: "more" }],
      },
    };
    renderScreen(<Agents />, { path: `/agents/${S2}`, mock: { "agents.get": more, "agents.list": list(hooksOn) } });
    expect(await screen.findByRole("link", { name: "Explore" })).toHaveAttribute("href", `/agents/${encodeURIComponent(SUB)}`);
    expect(screen.queryByText("Listed in the table")).not.toBeInTheDocument();
    expect(screen.getByText("Pick to see them on the timeline")).toBeInTheDocument();
    expect(screen.getByText(/2 more are not drawn/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "its timeline" }).getAttribute("href")).toContain(`session=${encodeURIComponent(S2)}`);
    // State and last tool are two cells, not one "running · Grep".
    const row = screen.getAllByRole("row").find((r) => r.textContent?.includes("Worker 0"))!;
    expect(within(row).getByRole("cell", { name: "Grep" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Worker 22" })).toBeInTheDocument();
  });

  it("stops the agent by its pid after the confirm step", async () => {
    const preview = { effect: "Stops the agent process 600 (Checkout form).", command: "kill -TERM 600", cwd: null, destructive: true };
    const { calls } = renderScreen(<Agents />, {
      path: `/agents/${S1}`,
      mock: { "agents.get": detail, "agents.stop": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Stopped Checkout form" } : { preview }) },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Stop Checkout form" }));
    expect(await screen.findByText("kill -TERM 600")).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "agents.stop" && c.args.pid === 600 && c.args.confirm === true)).toBe(true));
  });

  it("says an ended agent is no longer running, with the way back and its session", async () => {
    renderScreen(<Agents />, {
      path: `/agents/${S3}`,
      mock: { "agents.get": { available: false, id: S3, reason: `No agent with the id ${S3} is live or was heard from today.`, sessionTo: `/sessions/${S3}` } },
    });
    expect(await screen.findByText("This agent is no longer running")).toBeInTheDocument();
    expect(screen.queryByText("This agent could not be read")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to Agents" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "its session in Sessions" })).toHaveAttribute("href", `/sessions/${S3}`);
    expect(screen.getByRole("link", { name: "timeline" })).toHaveAttribute("href", `/agents?view=timeline&session=${S3}`);
  });

  it("offers no session link for a stale id the sessions index does not have", async () => {
    renderScreen(<Agents />, {
      path: "/agents/nope",
      mock: { "agents.get": { available: false, id: "nope", reason: "No agent with the id nope is live or was heard from today.", sessionTo: null } },
    });
    expect(await screen.findByText("This agent is no longer running")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "its session in Sessions" })).not.toBeInTheDocument();
  });

  it("keeps a real failure as a problem", async () => {
    renderScreen(<Agents />, {
      path: `/agents/${S1}`,
      mock: (cmd: string) => {
        if (cmd === "agents.get") throw new Error("the events folder could not be read");
        return {};
      },
    });
    expect(await screen.findByText("This agent could not be read")).toBeInTheDocument();
  });
});

// ── Datasets ───────────────────────────────────────────────────────────────

describe("datasets", () => {
  it("pull rows out of the answers and lead each to its record", () => {
    const live = datasets.find((d) => d.id === "agents.live")!;
    const rows = live.rows(list(hooksOn));
    expect(rows).toHaveLength(4);
    expect(live.detailTo?.(rows[2])).toBe(`/agents/${encodeURIComponent(SUB)}`);
    expect(fieldValue(rows[0], live.fields.find((f) => f.key === "state")!)).toBe("waiting");
    const events = datasets.find((d) => d.id === "agents.events")!;
    expect(events.dateField).toBe("receivedAt");
    expect(events.rows(timeline())).toHaveLength(4);
    expect(events.tone?.(trail[3] as unknown as Record<string, unknown>)).toBe("stop");
  });
});
