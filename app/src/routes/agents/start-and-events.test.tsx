/// <reference types="node" />
import { readFileSync } from "node:fs";
import path from "node:path";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRoutes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import type { SetupList, SetupRow } from "../sessions/types";
import { routes } from "./index";
import { orderSetups, preselect, startSetup } from "./start";
import type { AgentDetail, AgentRow, AgentsList, EventAnswer, EventRow, LoadedFiles } from "./types";

// CodeMirror measures text with ranges; jsdom has none of this.
const noRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }) as DOMRect;

function Agents() {
  return useRoutes(routes);
}

const SHOP = "/Users/me/projects/shop";
const S1 = "aaaaaaaa-0000-4000-8000-000000000001";

const setup = (over: Partial<SetupRow>): SetupRow => ({
  id: "x", name: "X", runtime: "claude", model: "", effort: "", permissionMode: "default", project: "", addDirs: [], prompt: "", notes: "",
  created: "2026-12-01T00:00:00Z", updated: "2026-12-01T00:00:00Z", used: 0, lastUsed: null, runtimeLabel: "Claude Code", command: "claude",
  problems: [], projectPath: null, projectName: "", projectKnown: false, ...over,
});

const setups: SetupList = {
  file: "~/Library/Application Support/MacBolt/setups.json",
  options: { runtimes: [], models: {}, efforts: [], permissionModes: {} },
  setups: [
    setup({ id: "blog", name: "Blog edits", project: "~/projects/blog", projectPath: "/Users/me/projects/blog", projectName: "blog", projectKnown: true, used: 9 }),
    setup({ id: "anywhere", name: "Quick question", used: 3 }),
    setup({ id: "shop-deep", name: "Shop deep work", project: "~/projects/shop", projectPath: SHOP, projectName: "shop", projectKnown: true, model: "claude-opus-5-6", used: 1 }),
    setup({ id: "broken", name: "Broken", projectPath: SHOP, projectName: "shop", problems: ["The folder ~/projects/gone does not exist."] }),
  ],
};

const emptyList: AgentsList = {
  available: true, rows: [], counts: { running: 0, waiting: 0, idle: 0, finished: 0, subagents: 0 },
  hooks: {
    available: true, scriptInstalled: true, scriptCurrent: true, scriptPath: "", settingsPath: "", settingsExists: true, settingsProblem: null,
    registeredEvents: [], missingEvents: [], otherForwarders: [], eventsDir: "", lastEventAt: null, eventsToday: 0, unreadableLinesToday: 0,
    codex: { path: "", exists: false, registered: false, note: "" }, note: "",
  },
  notes: [], readAt: new Date().toISOString(),
};

beforeEach(() => {
  useUi.setState({ context: { kind: "project", id: SHOP, name: "shop", projects: [SHOP] }, filterToContext: true });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(220);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 640, height: 220, top: 0, left: 0, right: 640, bottom: 220, x: 0, y: 0, toJSON: () => ({}) });
});
afterEach(() => vi.restoreAllMocks());

// ── Start an agent ─────────────────────────────────────────────────────────

describe("Start an agent", () => {
  it("runs the same launch as Session setups, argument for argument", () => {
    const source = readFileSync(path.join(process.cwd(), "src/routes/sessions/setups.tsx"), "utf8");
    const theirs = /function startAction\([^)]*\)[^{]*\{\s*return (\{[^\n]*\});/.exec(source)?.[1];
    expect(theirs, "startAction in sessions/setups.tsx").toBeTruthy();
    expect(theirs).toContain('kind: "launch"');
    expect(theirs).toContain('cmd: "sessions.new"');
    expect(theirs).toContain("args: { setup: s.id }");
    expect(theirs).toContain("project: s.projectPath ?? undefined");
    const ours = startSetup(setups.setups[2]);
    expect(ours).toMatchObject({ kind: "launch", cmd: "sessions.new", args: { setup: "shop-deep" }, project: SHOP, tone: "primary" });
    expect(ours.refresh).toEqual(expect.arrayContaining(["sessions", "setups"]));
    expect(startSetup(setups.setups[1]).project).toBeUndefined();
    expect(startSetup(setups.setups[3])).toMatchObject({ disabled: true, reason: "The folder ~/projects/gone does not exist." });
  });

  it("orders the context's setups first and picks the first that can start", () => {
    const ctx = useUi.getState().context;
    const ordered = orderSetups(setups.setups, ctx);
    expect(ordered.map((s) => s.id)).toEqual(["shop-deep", "broken", "anywhere", "blog"]);
    expect(preselect(ordered)?.id).toBe("shop-deep");
    expect(orderSetups(setups.setups, null).map((s) => s.id)).toEqual(["anywhere", "blog", "shop-deep", "broken"]);
  });

  it("opens from the header, preselects the context's setup and starts it in its folder", async () => {
    const { calls } = renderScreen(<Agents />, {
      path: "/agents",
      mock: { "agents.list": emptyList, "setups.list": setups, "sessions.new": { done: true, ok: true, message: "Started Shop deep work" } },
    });
    await userEvent.click((await screen.findAllByRole("button", { name: "Start an agent" }))[0]);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Start an agent" })).toBeInTheDocument();
    const picked = await within(dialog).findByRole("option", { selected: true });
    expect(picked).toHaveTextContent("Shop deep work");
    expect(picked).toHaveTextContent("this context");
    expect(within(dialog).getByRole("option", { name: /Quick question/ })).toHaveTextContent("Starts in shop");
    await userEvent.click(within(dialog).getByRole("button", { name: "Start Shop deep work" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.new")).toBe(true));
    const sent = calls.find((c) => c.cmd === "sessions.new")!;
    expect(sent.args.setup).toBe("shop-deep");
    expect((sent.args.context as { id: string }).id).toBe(SHOP);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("asks for a context when nothing is picked and the setup has no folder, one dialog at a time", async () => {
    useUi.setState({ context: null });
    const { calls } = renderScreen(<Agents />, { path: "/agents?start=1", mock: { "agents.list": emptyList, "setups.list": setups, "sessions.new": { done: true, ok: true } } });
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/No context is picked/)).toBeInTheDocument();
    expect(await within(dialog).findByRole("option", { selected: true })).toHaveTextContent("Quick question");
    expect(within(dialog).getByRole("option", { selected: true })).toHaveTextContent("Asks for a context");
    await userEvent.click(within(dialog).getByRole("button", { name: "Start Quick question" }));
    expect(await screen.findByText("Which context should this run in?")).toBeInTheDocument();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(calls.some((c) => c.cmd === "sessions.new")).toBe(false);
  });

  it("keeps the tab and its filters when it opens and closes", async () => {
    renderScreen(<Agents />, {
      path: "/agents?view=timeline&event=Stop",
      mock: { "agents.list": emptyList, "hooks.status": emptyList.hooks, "agents.timeline": { available: true, day: "2026-12-24", file: "", fileExists: true, session: null, rows: [], total: 0, truncated: false, unreadableLines: 0, bytes: 0, partial: false, note: "", byDay: [], byEvent: [], days: [] }, "setups.list": setups },
    });
    const open = await screen.findByRole("button", { name: "Start an agent" });
    await userEvent.click(open);
    const dialog = await screen.findByRole("dialog");
    // Behind the dialog (hidden from the accessibility tree while it is open) the Timeline tab is still current.
    expect(screen.getByRole("link", { name: "Timeline", hidden: true })).toHaveAttribute("aria-current", "page");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Timeline" })).toHaveAttribute("aria-current", "page");
  });

  it("will not start a setup with a problem, and says why", async () => {
    renderScreen(<Agents />, { path: "/agents?start=1", mock: { "agents.list": emptyList, "setups.list": setups } });
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await within(dialog).findByRole("option", { name: /Broken/ }));
    expect(within(dialog).getByRole("button", { name: "Start Broken" })).toBeDisabled();
    expect(within(dialog).getByRole("option", { name: /Broken/ })).toHaveTextContent("The folder ~/projects/gone does not exist.");
  });

  it("offers a new setup when there is none", async () => {
    renderScreen(<Agents />, { path: "/agents?start=1", mock: { "agents.list": emptyList, "setups.list": { ...setups, setups: [] } } });
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("No setups yet")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "New setup" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Start" })).toBeDisabled();
  });
});

// ── One event, and the loaded configuration ────────────────────────────────

const ev = (n: number, over: Partial<EventRow>): EventRow => ({
  id: `2026-12-24:${n}`, receivedAt: `2026-12-24T10:00:${String(n).padStart(2, "0")}Z`, day: "2026-12-24", event: "PreToolUse",
  sessionId: S1, agent: S1, cwd: SHOP, project: SHOP, projectName: "shop", projectKnown: true,
  tool: null, detail: "", agentId: null, agentType: null, notificationType: null, ok: true, durationMs: null, ...over,
});

const row = { id: S1, kind: "session", title: "Checkout form", state: "waiting", tone: "act", hooked: true, runtime: "Claude Code", cwd: SHOP, project: SHOP, projectName: "shop", projectKnown: true, failures: 0, subagents: 0, toolCalls: 1, suggested: { label: "Answer", kind: "launch", cmd: "sessions.show", args: { id: S1 } }, stop: null } as unknown as AgentRow;

const files: LoadedFiles = {
  available: true, runtime: "Claude Code", folder: "~/projects/shop", root: null,
  note: "The files Claude Code reads at start for this folder, and which of them exist now. Not what this session actually loaded.",
  files: [
    { scope: "folder", file: "CLAUDE.md", path: "~/projects/shop/CLAUDE.md", exists: true, opens: true, about: "Project instructions" },
    { scope: "folder", file: ".mcp.json", path: "~/projects/shop/.mcp.json", exists: false, opens: false, about: "Project MCP servers" },
    { scope: "user", file: "settings.json", path: "~/.claude/settings.json", exists: true, opens: true, about: "Your settings" },
  ],
};

const detail: AgentDetail = {
  row, events: [ev(1, { event: "SessionStart" }), ev(3, { tool: "Read", agent: `${S1}/agent-7`, agentId: "agent-7", agentType: "Explore", detail: "/p/notes.md" })],
  eventsTruncated: false, eventsTotal: 2, tree: { nodes: [{ id: S1, label: "Checkout form" }], edges: [] }, transcript: null, session: null,
  configuration: { available: true, sourceRoot: "~/agent-runtime-config", kinds: [{ kind: "skills", label: "Skill", total: 87, unmanaged: 0, pending: 0 }] },
  files, notes: [],
};

const answer: EventAnswer = {
  available: true, id: "2026-12-24:4",
  row: ev(4, { event: "PostToolUse", tool: "Bash", detail: "pnpm test", durationMs: 812 }),
  raw: '{\n  "receivedAt": "2026-12-24T10:00:04Z",\n  "event": {\n    "tool_response": "[left out: 120 characters]"\n  }\n}',
  leftOut: ["tool_response"], cut: [], file: "~/Library/Application Support/MacBolt/events/2026-12-24.jsonl", line: 5, partial: false,
};

describe("Agent detail: events and configuration", () => {
  it("opens every trail row's event, and still links a subagent's events to it", async () => {
    renderScreen(<Agents />, { path: `/agents/${S1}`, mock: { "agents.get": detail } });
    await screen.findByRole("heading", { name: "Checkout form" });
    const start = screen.getAllByRole("row").find((r) => r.textContent?.includes("SessionStart"))!;
    expect(within(start).getByRole("link")).toHaveAttribute("href", `/agents/${S1}/events/2026-12-24%3A1`);
    const read = screen.getAllByRole("row").find((r) => r.textContent?.includes("/p/notes.md"))!;
    expect(within(read).getByRole("link", { name: "Explore" })).toHaveAttribute("href", `/agents/${encodeURIComponent(`${S1}/agent-7`)}`);
  });

  it("lists the files Claude Code reads for the session's folder, marks which exist, and keeps the Mac-wide summary", async () => {
    renderScreen(<Agents />, { path: `/agents/${S1}`, mock: { "agents.get": detail } });
    await screen.findByRole("heading", { name: "Checkout form" });
    expect(screen.getByText(/Not what this session actually loaded/)).toBeInTheDocument();
    expect(screen.getByText(/The session's folder/)).toBeInTheDocument();
    const claude = screen.getByRole("rowheader", { name: "CLAUDE.md" }).closest("tr")!;
    expect(within(claude).getByText("There")).toBeInTheDocument();
    expect(within(claude).getByRole("button", { name: "~/projects/shop/CLAUDE.md" })).toBeInTheDocument();
    const mcp = screen.getByRole("rowheader", { name: ".mcp.json" }).closest("tr")!;
    expect(within(mcp).getByText("Not there")).toBeInTheDocument();
    expect(within(mcp).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("Yours, for every project")).toBeInTheDocument();
    expect(screen.getByText("Runtime configuration on this Mac")).toBeInTheDocument();
    expect(screen.getByText("Skills")).toBeInTheDocument();
  });

  it("shows one event as fields and its scrubbed JSON, read-only", async () => {
    const { calls } = renderScreen(<Agents />, { path: `/agents/${S1}/events/2026-12-24%3A4`, mock: { "agents.event": answer, "agents.list": { ...emptyList, rows: [row] } } });
    expect(await screen.findByRole("heading", { name: "PostToolUse · Bash" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "agents.event")?.args).toEqual({ id: "2026-12-24:4", agent: S1 });
    for (const field of ["Time", "Event", "Tool", "Result", "Took"]) expect(screen.getByRole("rowheader", { name: field })).toBeInTheDocument();
    expect(screen.getByText("812 ms")).toBeInTheDocument();
    expect(screen.getByText("OK")).toBeInTheDocument();
    expect(screen.getByText(/tool_response left out/)).toBeInTheDocument();
    const editor = screen.getByRole("textbox", { name: "The event as JSON, read-only" });
    expect(editor).toHaveAttribute("contenteditable", "false");
    expect(editor.textContent).toContain("[left out: 120 characters]");
    expect(screen.getAllByRole("button", { name: `${answer.file}:5` }).length).toBeGreaterThan(0);
    // The way back names the agent once the list has it.
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(await within(crumbs).findByRole("link", { name: "Checkout form" })).toHaveAttribute("href", `/agents/${S1}`);
  });

  it("names the event field behind the result, the agent and the project", async () => {
    renderScreen(<Agents />, { path: `/agents/${S1}/events/2026-12-24%3A4`, mock: { "agents.event": answer, "agents.list": { ...emptyList, rows: [row] } } });
    await screen.findByRole("heading", { name: "PostToolUse · Bash" });
    const source = (field: string) => screen.getByRole("rowheader", { name: field }).closest("tr")!.querySelectorAll("td")[1]!;
    expect(source("Result")).toHaveTextContent("hook_event_name");
    expect(source("Agent")).toHaveTextContent("session_id");
    expect(source("Project")).toHaveTextContent("cwd");
  });

  it("says plainly when the event is gone", async () => {
    renderScreen(<Agents />, {
      path: `/agents/${S1}/events/2026-12-20%3A9`,
      mock: { "agents.event": { available: false, id: "2026-12-20:9", reason: "No hook events were recorded on 2026-12-20." }, "agents.list": emptyList },
    });
    expect(await screen.findByText("This event could not be found")).toBeInTheDocument();
    expect(screen.getByText(/No hook events were recorded on 2026-12-20/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "timeline" })).toHaveAttribute("href", `/agents?view=timeline&session=${S1}&day=2026-12-20`);
    expect(screen.getByRole("button", { name: "Back to the agent" })).toBeInTheDocument();
  });
});
