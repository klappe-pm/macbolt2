import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { AgentScreen } from "./agent";
import { datasets } from "./datasets";
import { SessionScreen } from "./detail";
import { SessionsScreen, narrowSessions } from "./list";
import { PromptScreen, PromptsScreen } from "./prompts";
import { FROM_FORM, SetupScreen, SetupsScreen, setupSource } from "./setups";
import { routes } from "./index";
import { everyDay, localDay } from "./shared";
import { spanOf } from "./timeline";
import type {
  AgentDetail, PromptDetail, PromptList, PromptRow, SessionDetail, SessionList, SessionRow, SetupGet, SetupList, SetupOptions, SetupPreview, SetupRow,
} from "./types";

// Shaped exactly like the Rust output (see `row`, `get`, `prompts::row`, `setup_row` in the sessions domain).
const session = (over: Partial<SessionRow>): SessionRow => ({
  id: "11111111-2222-3333-4444-555555555555",
  runtime: "Claude Code",
  project: "/p/shop",
  projectName: "shop",
  projectKnown: true,
  cwd: "/p/shop",
  title: "Checkout form validation",
  started: "2026-12-23T16:30:00Z",
  lastActive: "2026-12-23T17:42:01Z",
  durationSecs: 4321,
  activeSecs: 900,
  turns: 2,
  replies: 14,
  models: ["claude-opus-5-6"],
  model: "claude-opus-5-6",
  tokensIn: 12345,
  tokensCached: 99000,
  tokensOut: 6789,
  branch: "feat/checkout",
  toolCalls: 9,
  filesTouched: 2,
  subagents: 1,
  pullRequests: 1,
  permissionMode: "plan",
  status: "ended",
  waitingFor: null,
  liveState: null,
  pid: null,
  openedIn: null,
  suggested: "Resume",
  canResume: true,
  resumeNote: "",
  file: "~/.claude/projects/-p-shop/11111111-2222-3333-4444-555555555555.jsonl",
  ...over,
});

const ended = session({});
const running = session({ id: "run-1", title: "Search index rebuild", status: "running", liveState: "busy", pid: 4242, suggested: "Show", openedIn: "cli" });
const waiting = session({ id: "wait-1", title: "Blog theme question", status: "waiting", waitingFor: "question", liveState: "idle", pid: 4300, suggested: "Answer", project: "/p/blog", projectName: "blog" });
const approval = session({ id: "wait-2", title: "Release script", status: "waiting", waitingFor: "permission", liveState: "idle", pid: 4301, suggested: "Answer" });
const yourTurn = session({ id: "turn-1", title: "Docs pass", status: "waiting", waitingFor: "turn-ended", liveState: "idle", pid: 4302, suggested: "Resume", project: "/p/docs", projectName: "docs" });
const orphan = session({ id: "gone-1", title: "Old scratch work", project: "/tmp/scratch", projectName: "scratch", projectKnown: false, canResume: false, resumeNote: "The folder this session ran in is gone." });

const list = (sessions: SessionRow[]): SessionList => ({
  available: true,
  sessions,
  days: 30,
  counts: { running: 1, waiting: 1, needsAnswer: 1, older: 3, helperThreads: 0, all: sessions.length + 3 },
  byDay: [{ day: "2026-12-23", claude: 2, codex: 1 }],
  sources: [
    { runtime: "Claude Code", folder: "~/.claude/projects", exists: true, transcripts: 12, installed: true },
    { runtime: "Codex", folder: "~/.codex/sessions", exists: false, transcripts: 3, installed: false },
  ],
  index: { file: "~/Library/Application Support/MacBolt/cache/sessions-index.json", exists: true, readNow: 0, tooLarge: 0 },
});

const detail: SessionDetail = {
  found: true,
  session: {
    ...ended,
    bytes: 204800,
    firstPrompt: "validate the checkout form",
    lastReply: "Done. The form now checks the postcode.",
    lastReplyTime: "2026-12-23T17:42:00Z",
    version: "2.4.1",
    endedTurn: true,
    resumeCommand: "cd /p/shop && claude --resume 11111111-2222-3333-4444-555555555555",
    like: { project: "/p/shop", runtime: "claude", model: "claude-opus-5-6", permissionMode: "plan" },
  },
  prompts: [
    { n: 1, time: "2026-12-23T16:30:00Z", text: "validate the checkout form", full: "validate the checkout form\nand show errors inline", words: 8, historyId: "c1798043400000" },
    { n: 2, time: "2026-12-23T17:12:00Z", text: "now check the postcode", full: "now check the postcode", words: 4, historyId: null },
  ],
  tools: [
    { name: "Edit", count: 6, last: "2026-12-23T17:40:00Z" },
    { name: "Bash", count: 3, last: "2026-12-23T17:41:00Z" },
  ],
  files: [
    { path: "src/checkout.ts", full: "/p/shop/src/checkout.ts", inProject: true, exists: true, edits: 5, writes: 0, first: "2026-12-23T16:31:00Z", last: "2026-12-23T17:40:00Z" },
    { path: "~/notes/todo.md", full: "/Users/me/notes/todo.md", inProject: false, exists: false, edits: 0, writes: 1, first: "2026-12-23T16:50:00Z", last: "2026-12-23T16:50:00Z" },
  ],
  subagents: [
    { id: "a1", type: "Explore", description: "Find the postcode rules", model: "haiku", finished: true, started: "2026-12-23T16:35:00Z", lastActive: "2026-12-23T16:37:00Z", bytes: 4096, file: "~/.claude/projects/-p-shop/x/subagents/agent-a1.jsonl", startedBy: "This session" },
  ],
  flow: {
    nodes: [
      { id: "session", label: "Checkout form validation", detail: "Claude Code · claude-opus-5-6", tone: "none", col: 0, row: 0 },
      { id: "agent-0", label: "Explore", detail: "Find the postcode rules", tone: "none", col: 1, row: 0 },
    ],
    edges: [{ from: "session", to: "agent-0" }],
  },
  activity: {
    unit: "hour",
    rows: [
      { hour: "16:00", from: "2026-12-23T16:00:00+00:00", prompts: 1, tools: 4, tokensIn: 100, tokensOut: 40 },
      { hour: "17:00", from: "2026-12-23T17:00:00+00:00", prompts: 1, tools: 5, tokensIn: 200, tokensOut: 60 },
    ],
  },
  pullRequests: [{ url: "https://github.com/me/shop/pull/58", number: 58, repository: "me/shop", time: "2026-12-23T17:43:00Z" }],
  timeline: {
    offset: 0,
    limit: 50,
    total: 3,
    all: 3,
    entries: [
      { n: 3, role: "Agent", time: "2026-12-23T17:42:00Z", text: "Done. The form now checks the postcode." },
      { n: 2, role: "Tool", time: "2026-12-23T17:40:00Z", text: "Edit: /p/shop/src/checkout.ts" },
      { n: 1, role: "You", time: "2026-12-23T16:30:00Z", text: "validate the checkout form" },
    ],
  },
};

const prompt = (over: Partial<PromptRow>): PromptRow => ({
  id: "c1798043400000",
  time: "2026-12-23T16:30:00Z",
  text: "validate the checkout form",
  full: "validate the checkout form\nand show errors inline",
  words: 8,
  pastes: 0,
  runtime: "Claude Code",
  sessionId: ended.id,
  project: "/p/shop",
  projectName: "shop",
  projectKnown: true,
  folder: "/p/shop",
  folderExists: true,
  sessionTitle: "Checkout form validation",
  sessionKnown: true,
  ...over,
});

const promptList: PromptList = {
  available: true,
  prompts: [
    prompt({}),
    prompt({ id: "c1798000000000", time: "2026-12-20T09:00:00Z", text: "tidy the blog theme", full: "tidy the blog theme", project: "/p/blog", projectName: "blog", folder: "/p/blog", sessionId: "old", sessionTitle: null, sessionKnown: false }),
    prompt({ id: "x1797000000000", time: "2026-12-10T09:00:00Z", text: "rename the helper", full: "rename the helper", runtime: "Codex", folder: "/gone", folderExists: false, project: "/gone", projectName: "gone", projectKnown: false, sessionId: null, sessionTitle: null, sessionKnown: false }),
  ],
  total: 3,
  byDay: [{ day: "2026-12-23", prompts: 1 }],
  sources: [
    { runtime: "Claude Code", file: "~/.claude/history.jsonl", exists: true, prompts: 2 },
    { runtime: "Codex", file: "~/.codex/history.jsonl", exists: true, prompts: 1 },
  ],
};

const promptDetail: PromptDetail = {
  found: true,
  prompt: { ...prompt({}), fullText: "validate the checkout form\nand show errors inline", source: "~/.claude/history.jsonl" },
  session: ended,
  sameSession: [prompt({}), prompt({ id: "c1798045920000", time: "2026-12-23T17:12:00Z", text: "now check the postcode", full: "now check the postcode", words: 4 })],
};

const options: SetupOptions = {
  runtimes: [
    { id: "claude", label: "Claude Code", installed: true },
    { id: "codex", label: "Codex", installed: false },
  ],
  models: { claude: ["fable", "opus", "sonnet", "claude-opus-5-6"], codex: ["gpt-6-sol"] },
  efforts: ["low", "medium", "high", "xhigh", "max"],
  permissionModes: { claude: ["manual", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"], codex: ["on-request", "never"] },
};

const setup: SetupRow = {
  id: "careful-review",
  name: "Careful review",
  runtime: "claude",
  model: "opus",
  effort: "high",
  permissionMode: "plan",
  project: "/p/shop",
  addDirs: ["/p/blog"],
  prompt: "review the open changes",
  notes: "",
  created: "2026-12-20T10:00:00Z",
  updated: "2026-12-22T10:00:00Z",
  used: 4,
  lastUsed: "2026-12-23T08:00:00Z",
  runtimeLabel: "Claude Code",
  command: "claude --model opus --effort high --permission-mode plan --add-dir /p/blog -- 'review the open changes'",
  problems: [],
  projectPath: "/p/shop",
  projectName: "shop",
  projectKnown: true,
};
const broken: SetupRow = { ...setup, id: "codex-quick", name: "Codex quick", runtime: "codex", runtimeLabel: "Codex", model: "", effort: "", project: "", projectPath: null, projectName: "", projectKnown: false, command: "codex", problems: ["Codex is not installed, so this setup cannot start."] };

const setupList = (setups: SetupRow[]): SetupList => ({ setups, file: "~/Library/Application Support/MacBolt/setups.json", options });

const preview: SetupPreview = {
  valid: true,
  runtime: "Claude Code",
  command: "cd /p/shop && claude --model opus --effort high --permission-mode plan --add-dir /p/blog -- 'review the open changes'",
  run: "claude --model opus --effort high --permission-mode plan --add-dir /p/blog -- 'review the open changes'",
  cwd: "/p/shop",
  terminal: "Ghostty",
  flags: [
    { flag: "--model", value: "opus", meaning: "The model that answers.", set: true },
    { flag: "--effort", value: "high", meaning: "How hard the model thinks before it answers.", set: true },
    { flag: "--permission-mode", value: "plan", meaning: "What the agent may do without asking.", set: true },
    { flag: "--add-dir", value: "/p/blog", meaning: "One more folder the session may read and change.", set: true },
  ],
  loads: [
    { what: "The project's instructions", path: "/p/shop/CLAUDE.md", scope: "Project", exists: true, bytes: 1200, changed: "2026-12-20T10:00:00Z" },
    { what: "The project's MCP servers", path: "/p/shop/.mcp.json", scope: "Project", exists: false, bytes: null, changed: null },
  ],
  problems: [],
  notes: [],
};

const setupGet: SetupGet = { found: true, setup, preview, file: "~/Library/Application Support/MacBolt/setups.json", options };

const shopContext = { kind: "project" as const, id: "/p/shop", name: "shop", projects: ["/p/shop"] };

beforeEach(() => {
  useUi.setState({ context: null, filterToContext: true });
  // DataTable keeps its filter and sort for the window's life; one test's typing must not narrow the next.
  sessionStorage.clear();
});

describe("routes", () => {
  it("uses the sidebar paths and gives every list a detail screen", () => {
    expect(routes.map((r) => r.path)).toEqual(["/sessions", "/sessions/:id", "/sessions/:id/agents/:agent", "/prompts", "/prompts/:id", "/setups", "/setups/:id"]);
  });
});

describe("Sessions", () => {
  it("lists sessions with their one next action and status", async () => {
    renderScreen(<SessionsScreen />, { mock: { "sessions.list": list([waiting, running, ended, orphan]) }, path: "/sessions", route: "/sessions" });
    expect(await screen.findByText("Checkout form validation")).toBeInTheDocument();
    const table = screen.getAllByRole("table")[0];
    expect(within(table).getByText("Needs an answer")).toBeInTheDocument();
    expect(within(table).getByText("Running")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Answer\b/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Show Search index rebuild" })).toBeEnabled();
    const resume = screen.getAllByRole("button", { name: /^Resume\b/ });
    expect(resume).toHaveLength(2);
    expect(resume[1]).toBeDisabled(); // its folder is gone
    expect(screen.getByText(/4 shown/)).toBeInTheDocument();
    // Each source folder can be shown in Finder, unless it is not there; the installed state is its own row.
    const folders = screen.getAllByRole("button", { name: "Show folder" });
    expect(folders).toHaveLength(2);
    expect(folders[0]).toBeEnabled();
    expect(folders[1]).toBeDisabled(); // ~/.codex/sessions is not on this Mac
    expect(screen.getByText("3 transcripts")).toBeInTheDocument();
    expect(screen.getByText("Not installed now")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open index" })).toBeEnabled();
    // The counts are filters, and the older sessions are one click away.
    const status = screen.getByRole("group", { name: "Status" });
    expect(within(status).getByRole("button", { name: /^All/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(status).getByRole("button", { name: /Needs an answer/ })).toHaveTextContent("1");
    expect(within(status).getByRole("button", { name: /^Running/ })).toHaveTextContent("1");
    expect(screen.getByRole("link", { name: "3 older" })).toHaveAttribute("href", "/sessions?days=0");
    expect(screen.getByRole("group", { name: "How far back" })).toBeInTheDocument();
    // A project MacBolt knows is a link; a folder it does not know is plain text.
    expect(screen.getAllByRole("link", { name: "shop" })[0]).toHaveAttribute("href", "/projects/%2Fp%2Fshop");
    expect(screen.queryByRole("link", { name: "scratch" })).not.toBeInTheDocument();
    // The three tabs use the sidebar paths.
    const tabs = within(screen.getByRole("navigation", { name: "Views" }));
    expect(tabs.getByRole("link", { name: "Prompt history" })).toHaveAttribute("href", "/prompts");
    expect(tabs.getByRole("link", { name: "Session setups" })).toHaveAttribute("href", "/setups");
    expect(screen.getByText("12 transcripts")).toBeInTheDocument();
  });

  it("tells a question or an approval apart from your turn, and gives each its action", async () => {
    const rows = list([waiting, approval, yourTurn, running]);
    rows.counts = { running: 1, waiting: 3, needsAnswer: 2, older: 0, helperThreads: 0, all: 4 };
    renderScreen(<SessionsScreen />, { mock: { "sessions.list": rows }, path: "/sessions", route: "/sessions" });
    expect(await screen.findByText("Docs pass")).toBeInTheDocument();
    expect(screen.getAllByText("Needs an answer")).toHaveLength(2);
    expect(screen.getByText("Your turn")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Answer\b/ })).toHaveLength(2);
    expect(screen.getByRole("button", { name: /^Resume\b/ })).toBeEnabled(); // the session is open: nothing to start, its window comes forward
    expect(screen.getByText(/4 shown/)).toBeInTheDocument();
    const status = screen.getByRole("group", { name: "Status" });
    expect(within(status).getByRole("button", { name: /Need an answer/ })).toHaveTextContent("2");
    expect(within(status).getByRole("button", { name: /^Waiting/ })).toHaveTextContent("3");
    // Blue rows for what needs you; the "your turn" row is plain; the working one is green.
    const rowOf = (text: string) => screen.getByText(text).closest("tr")!;
    expect(rowOf("Blog theme question")).toHaveClass("bg-act-soft/60");
    expect(rowOf("Release script")).toHaveClass("bg-act-soft/60");
    expect(rowOf("Docs pass")).not.toHaveClass("bg-act-soft/60");
    expect(rowOf("Docs pass")).not.toHaveClass("bg-go-soft/60");
    expect(rowOf("Search index rebuild")).toHaveClass("bg-go-soft/60");
  });

  it("resumes a 'your turn' session in its own project without asking for a context", async () => {
    const { calls } = renderScreen(<SessionsScreen />, {
      mock: { "sessions.list": list([yourTurn]), "sessions.resume": { done: true, ok: true, message: "Picked the session's tab" } },
      path: "/sessions",
      route: "/sessions",
    });
    await userEvent.click(await screen.findByRole("button", { name: /^Resume\b/ }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.resume")).toBe(true));
    const sent = calls.find((c) => c.cmd === "sessions.resume")!;
    expect(sent.args.id).toBe("turn-1");
    expect((sent.args.context as { kind: string; projects: string[] })).toMatchObject({ kind: "project", projects: ["/p/docs"] });
    expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument();
  });

  it("opens the session when a row is clicked", async () => {
    renderScreen(<SessionsScreen />, { mock: { "sessions.list": list([ended]) }, path: "/sessions", route: "/sessions" });
    await userEvent.click(await screen.findByText("Checkout form validation"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("resumes in the session's context through the launch guard", async () => {
    useUi.setState({ context: shopContext });
    const { calls } = renderScreen(<SessionsScreen />, {
      mock: { "sessions.list": list([ended]), "sessions.resume": { done: true, ok: true, message: "Resumed" } },
      path: "/sessions",
      route: "/sessions",
    });
    await userEvent.click(await screen.findByRole("button", { name: /^Resume\b/ }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.resume")).toBe(true));
    const sent = calls.find((c) => c.cmd === "sessions.resume")!;
    expect(sent.args.id).toBe(ended.id);
    expect((sent.args.context as { id: string }).id).toBe("/p/shop");
    expect(screen.queryByTestId("elsewhere")).not.toBeInTheDocument(); // the button does not also open the row
  });

  it("asks for a context before resuming when none is set and the session has no project", async () => {
    // Its own id: the dialog is left open, so this action stays in flight and must not block another test's Resume.
    const homeless = session({ id: "home-0", project: null, projectName: "", projectKnown: false });
    const { calls } = renderScreen(<SessionsScreen />, { mock: { "sessions.list": list([homeless]) }, path: "/sessions", route: "/sessions" });
    await userEvent.click(await screen.findByRole("button", { name: /^Resume\b/ }));
    expect(await screen.findByText("Which context should this run in?")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "sessions.resume")).toBe(false);
  });

  it("asks for a different range of days", async () => {
    const { calls } = renderScreen(<SessionsScreen />, { mock: { "sessions.list": list([ended]) }, path: "/sessions", route: "/sessions" });
    await screen.findByText("Checkout form validation");
    expect(calls.find((c) => c.cmd === "sessions.list")!.args.days).toBe(30);
    await userEvent.click(screen.getByRole("button", { name: "All" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.list" && c.args.days === 0)).toBe(true));
  });

  it("says what to do when there are no sessions in the range", async () => {
    renderScreen(<SessionsScreen />, { mock: { "sessions.list": list([]) }, path: "/sessions", route: "/sessions" });
    expect(await screen.findByText("No sessions in the last 30 days")).toBeInTheDocument();
    expect(screen.getByText(/3 older sessions are on this Mac/)).toBeInTheDocument();
  });

  it("says so when no runtime has sessions on this Mac", async () => {
    const none: SessionList = { available: false, reason: "No Claude Code or Codex sessions were found on this Mac.", fix: "Install Claude Code or Codex and start a session in a project.", sessions: [], byDay: [] };
    renderScreen(<SessionsScreen />, { mock: { "sessions.list": none }, path: "/sessions", route: "/sessions" });
    expect(await screen.findByText("No Claude Code or Codex sessions were found on this Mac.")).toBeInTheDocument();
    expect(screen.getByText(/Install Claude Code or Codex/)).toBeInTheDocument();
  });

  it("shows the error and a retry when the core fails", async () => {
    renderScreen(<SessionsScreen />, {
      mock: (cmd) => {
        if (cmd === "sessions.list") throw new Error("could not read ~/.claude/projects");
        return {};
      },
      path: "/sessions",
      route: "/sessions",
    });
    expect(await screen.findByText("could not read ~/.claude/projects")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("Session detail", () => {
  const open = (mock: Record<string, unknown> = {}) =>
    renderScreen(<SessionScreen />, { mock: { "sessions.get": detail, ...mock }, path: `/sessions/${ended.id}`, route: "/sessions/:id" });

  it("shows the session in depth with the transcript as its source", async () => {
    const { calls } = open();
    expect(await screen.findByRole("heading", { name: "Checkout form validation" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "sessions.get")!.args.id).toBe(ended.id);
    const sourceOf = (field: string) => screen.getByRole("rowheader", { name: field }).closest("tr")!.querySelectorAll("td")[1]!;
    expect(sourceOf("Transcript")).toHaveTextContent("sessions.get");
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute("href", "/sessions");
    expect(screen.getByText(detail.session.resumeCommand)).toBeInTheDocument();
    // The transcript is the source of most rows; each mention is the shared source link that opens it, and it has a row of its own.
    expect(screen.getAllByRole("button", { name: ended.file }).length).toBeGreaterThan(3);
    expect(screen.getByRole("button", { name: "Open transcript" })).toBeEnabled();
    expect(screen.getByText("200 KB")).toBeInTheDocument();
    expect(screen.getAllByText("Done. The form now checks the postcode.").length).toBeGreaterThan(0);
    // One value per cell: prompts and replies are two rows.
    expect(screen.getByText("Prompts", { selector: "th, td, dt, div, span" }).closest("tr")).toHaveTextContent("2");
    expect(screen.getByText("Replies").closest("tr")).toHaveTextContent("14");
    expect(screen.getByText("src/checkout.ts")).toBeInTheDocument();
    expect(screen.getAllByText("Find the postcode rules").length).toBeGreaterThan(0); // in the table, and on the map when it is drawn
    // The pull request leads to its own screen in Changes, and to GitHub.
    expect(screen.getByRole("link", { name: "#58" })).toHaveAttribute("href", "/pulls/me%2Fshop%2358");
    expect(screen.getByRole("button", { name: "Open on GitHub" })).toBeEnabled();
    // The agent leads to its own record.
    expect(screen.getByRole("button", { name: "Open" })).toBeEnabled();
    expect(screen.getByRole("group", { name: "Bar chart of Prompts, Tool calls" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Flowchart" })).toBeInTheDocument(); // its nodes can be picked
    // A file that no longer exists cannot be opened.
    const shows = screen.getAllByRole("button", { name: "Show file" });
    expect(shows[0]).toBeEnabled();
    expect(shows[1]).toBeDisabled();
  });

  it("narrows the timeline to the span the address names, and widens it again", async () => {
    // A bar of the activity chart puts its hour here (see spanOf); the chart itself does not draw in a test.
    const { calls } = renderScreen(<SessionScreen />, {
      mock: { "sessions.get": detail },
      path: `/sessions/${ended.id}?from=2026-12-23T16:00:00.000Z&to=2026-12-23T17:00:00.000Z&role=Tool`,
      route: "/sessions/:id",
    });
    await screen.findByRole("heading", { name: "Checkout form validation" });
    expect(calls.find((c) => c.cmd === "sessions.get")!.args).toMatchObject({ from: "2026-12-23T16:00:00.000Z", to: "2026-12-23T17:00:00.000Z", role: "Tool", offset: 0 });
    expect(within(screen.getByRole("group", { name: "Who" })).getByRole("button", { name: "Tool" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: /Show every time/ }));
    await waitFor(() => expect(calls.at(-1)!.args).toMatchObject({ from: "", to: "", role: "Tool" }));
  });

  it("opens an agent's record from its row, and the transcript at a timeline line", async () => {
    const withLines: SessionDetail = { ...detail, timeline: { ...detail.timeline, entries: detail.timeline.entries.map((e, i) => ({ ...e, line: 30 - i * 10 })) } };
    const { calls } = renderScreen(<SessionScreen />, {
      mock: { "sessions.get": withLines, "inspect.open": { done: true, ok: true } },
      path: `/sessions/${ended.id}`,
      route: "/sessions/:id",
    });
    await screen.findByRole("heading", { name: "Checkout form validation" });
    expect(screen.getByRole("button", { name: `30. Open ${ended.file} at line 30` })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: `20. Open ${ended.file} at line 20` }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "inspect.open" && c.args.path === ended.file && c.args.line === 20)).toBe(true));
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("the agent's Open leads to the agent's own record", async () => {
    renderScreen(
      <Routes>
        <Route path="/sessions/:id" element={<SessionScreen />} />
        <Route path="/sessions/:id/agents/:agent" element={<AgentScreen />} />
      </Routes>,
      { mock: { "sessions.get": detail, "sessions.agent": agentDetail }, path: `/sessions/${ended.id}`, route: "*" },
    );
    await screen.findByRole("heading", { name: "Checkout form validation" });
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(await screen.findByRole("heading", { name: "Find the postcode rules" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Session" })).toHaveAttribute("href", `/sessions/${ended.id}`); // the crumb back
  });

  it("the setup it was traced to is shown as a trace, not a fact", async () => {
    renderScreen(<SessionScreen />, { mock: { "sessions.get": { ...detail, session: { ...detail.session, setup: "careful-review" } } }, path: `/sessions/${ended.id}`, route: "/sessions/:id" });
    await screen.findByRole("heading", { name: "Checkout form validation" });
    const row = screen.getByText("Traced to setup").closest("tr")!;
    expect(within(row).getByRole("link", { name: "careful-review" })).toHaveAttribute("href", "/setups/careful-review");
    expect(row).toHaveTextContent(/first session to start in that folder after the launch/);
  });

  it("shows a prompt in full when its row is clicked, with a link to the history", async () => {
    open();
    await userEvent.click(await screen.findByText("now check the postcode"));
    expect(screen.getByText(/Prompt 2 ·/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open in prompt history" })).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByText("validate the checkout form")[0]);
    expect(screen.getByText(/and show errors inline/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open in prompt history" })).toHaveAttribute("href", "/prompts/c1798043400000");
  });

  it("narrows the timeline when a tool is clicked", async () => {
    const { calls } = open();
    await userEvent.click(await screen.findByText("Bash"));
    // By the tool's exact name, so the count in the table and the entries shown agree (a text search for "Read" also finds "Bash: Read …").
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.get" && c.args.tool === "Bash")).toBe(true));
  });

  it("starts a new session like this one in the same folder", async () => {
    useUi.setState({ context: shopContext });
    const { calls } = open({ "sessions.new": { done: true, ok: true } });
    await userEvent.click(await screen.findByRole("button", { name: "Start new like this" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.new")).toBe(true));
    const sent = calls.find((c) => c.cmd === "sessions.new")!;
    expect(sent.args).toMatchObject({ project: "/p/shop", runtime: "claude", model: "claude-opus-5-6", permissionMode: "plan" });
  });

  it("offers to answer a session that is waiting", async () => {
    useUi.setState({ context: shopContext });
    const waitingDetail = { ...detail, session: { ...detail.session, ...waiting, id: ended.id } };
    const { calls } = renderScreen(<SessionScreen />, {
      mock: { "sessions.get": waitingDetail, "sessions.show": { done: true, ok: true } },
      path: `/sessions/${ended.id}`,
      route: "/sessions/:id",
    });
    expect(await screen.findByText("Waiting on your answer")).toBeInTheDocument();
    expect(screen.getByText("The agent asked you something.")).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: /^Answer\b/ })[0]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.show")).toBe(true));
  });

  it("shows a session that is your turn as a plain last reply with Resume", async () => {
    useUi.setState({ context: shopContext });
    const turnDetail = { ...detail, session: { ...detail.session, ...yourTurn, id: ended.id } };
    renderScreen(<SessionScreen />, { mock: { "sessions.get": turnDetail }, path: `/sessions/${ended.id}`, route: "/sessions/:id" });
    expect(await screen.findByText("Last reply")).toBeInTheDocument();
    expect(screen.getByText("Your turn")).toBeInTheDocument();
    expect(screen.getByText("The agent finished its turn. Type the next step.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Resume\b/ })[0]).toBeEnabled();
    expect(screen.queryByRole("button", { name: /^Answer\b/ })).not.toBeInTheDocument();
  });

  it("says so when the session is not on this Mac", async () => {
    renderScreen(<SessionScreen />, {
      mock: { "sessions.get": { found: false, reason: "There is no session with this id on this Mac." } },
      path: "/sessions/nope",
      route: "/sessions/:id",
    });
    expect(await screen.findByText("This session is not on this Mac")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to sessions" })).toBeInTheDocument();
  });
});

describe("Prompt history", () => {
  it("lists prompts, links only to sessions that exist, and searches the whole prompt", async () => {
    renderScreen(<PromptsScreen />, { mock: { "prompts.list": promptList }, path: "/prompts", route: "/prompts" });
    expect(await screen.findByText("validate the checkout form")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Checkout form validation" })).toHaveAttribute("href", `/sessions/${ended.id}`);
    expect(screen.getByText("Transcript gone")).toBeInTheDocument();
    const again = screen.getAllByRole("button", { name: "Use again" });
    expect(again).toHaveLength(3);
    expect(again[2]).toBeDisabled(); // its folder is gone
    await userEvent.type(screen.getByRole("textbox", { name: "Filter rows" }), "errors inline");
    expect(screen.getByText("validate the checkout form")).toBeInTheDocument();
    expect(screen.queryByText("tidy the blog theme")).not.toBeInTheDocument();
  });

  it("uses a prompt again through the launch guard", async () => {
    useUi.setState({ context: shopContext });
    const { calls } = renderScreen(<PromptsScreen />, {
      mock: { "prompts.list": promptList, "prompts.reuse": { done: true, ok: true } },
      path: "/prompts",
      route: "/prompts",
    });
    await userEvent.click((await screen.findAllByRole("button", { name: "Use again" }))[0]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "prompts.reuse")).toBe(true));
    expect(calls.find((c) => c.cmd === "prompts.reuse")!.args.id).toBe("c1798043400000");
  });

  it("opens the prompt when a row is clicked", async () => {
    renderScreen(<PromptsScreen />, { mock: { "prompts.list": promptList }, path: "/prompts", route: "/prompts" });
    await userEvent.click(await screen.findByText("tidy the blog theme"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("shows only one day when the address names it", async () => {
    const day = (() => {
      const d = new Date("2026-12-20T09:00:00Z");
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    })();
    renderScreen(<PromptsScreen />, { mock: { "prompts.list": promptList }, path: `/prompts?day=${day}`, route: "/prompts" });
    expect(await screen.findByText("tidy the blog theme")).toBeInTheDocument();
    expect(screen.queryByText("validate the checkout form")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "show every day" })).toHaveAttribute("href", "/prompts");
  });

  it("renders the empty and unavailable states", async () => {
    const first = renderScreen(<PromptsScreen />, { mock: { "prompts.list": { ...promptList, prompts: [], byDay: [] } }, path: "/prompts", route: "/prompts" });
    expect(await screen.findByText("No prompts yet")).toBeInTheDocument();
    first.unmount();
    const none: PromptList = { available: false, reason: "No prompt history was found on this Mac.", fix: "Send a prompt in Claude Code or Codex.", prompts: [], byDay: [] };
    renderScreen(<PromptsScreen />, { mock: { "prompts.list": none }, path: "/prompts", route: "/prompts" });
    expect(await screen.findByText("No prompt history was found on this Mac.")).toBeInTheDocument();
  });

  it("shows one prompt in full with the session it started", async () => {
    useUi.setState({ context: shopContext });
    const { calls } = renderScreen(<PromptScreen />, {
      mock: { "prompts.get": promptDetail, "prompts.reuse": { done: true, ok: true } },
      path: "/prompts/c1798043400000",
      route: "/prompts/:id",
    });
    expect(await screen.findByText(/and show errors inline/)).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "prompts.get")!.args.id).toBe("c1798043400000");
    expect(screen.getByRole("link", { name: "Checkout form validation" })).toHaveAttribute("href", `/sessions/${ended.id}`);
    expect(screen.getByText("now check the postcode")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Use in the current context" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "prompts.reuse" && c.args.inContext === true)).toBe(true));
  });

  it("says so when the prompt is gone", async () => {
    renderScreen(<PromptScreen />, { mock: { "prompts.get": { found: false, reason: "This prompt is no longer in the history file." } }, path: "/prompts/c1", route: "/prompts/:id" });
    expect(await screen.findByText("This prompt is not in the history")).toBeInTheDocument();
  });
});

describe("everyDay", () => {
  it("fills the days nothing happened on", () => {
    expect(everyDay([{ day: "2026-12-30", prompts: 2 }, { day: "2027-01-02", prompts: 1 }], { prompts: 0 }).map((r) => [r.day, r.prompts])).toEqual([
      ["2026-12-30", 2], ["2026-12-31", 0], ["2027-01-01", 0], ["2027-01-02", 1],
    ]);
  });
});

describe("Session setups", () => {
  it("lists setups with the command each runs and marks one that cannot start", async () => {
    renderScreen(<SetupsScreen />, { mock: { "setups.list": setupList([setup, broken]) }, path: "/setups", route: "/setups" });
    expect(await screen.findByText("Careful review")).toBeInTheDocument();
    expect(screen.getByText(setup.command)).toBeInTheDocument();
    const start = screen.getAllByRole("button", { name: "Start" });
    expect(start[0]).toBeEnabled();
    expect(start[1]).toBeDisabled();
    expect(screen.getByText("Codex is not installed, so this setup cannot start.")).toBeInTheDocument();
  });

  it("starts a session from a setup", async () => {
    useUi.setState({ context: shopContext });
    const { calls } = renderScreen(<SetupsScreen />, {
      mock: { "setups.list": setupList([setup]), "sessions.new": { done: true, ok: true } },
      path: "/setups",
      route: "/setups",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Start" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.new")).toBe(true));
    expect(calls.find((c) => c.cmd === "sessions.new")!.args.setup).toBe("careful-review");
  });

  it("offers to make the first setup when there are none", async () => {
    renderScreen(<SetupsScreen />, { mock: { "setups.list": setupList([]) }, path: "/setups", route: "/setups" });
    expect(await screen.findByText("No setups yet")).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "New setup" })[0]);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("edits a setup, previews what will run, and saves only the setup's own fields", async () => {
    const { calls } = renderScreen(<SetupScreen />, {
      mock: {
        "setups.get": setupGet,
        "setups.preview": preview,
        "setups.save": (a: { confirm?: boolean }) =>
          a.confirm ? { done: true, ok: true, message: "Saved", id: "careful-review" } : { preview: { effect: "Saves your changes.", command: "write setups.json", cwd: null, destructive: false } },
      },
      path: "/setups/careful-review",
      route: "/setups/:id",
    });
    const name = await screen.findByLabelText("Name");
    expect(name).toHaveValue("Careful review");
    expect(await screen.findByLabelText("Command that will run")).toHaveTextContent(preview.command);
    expect(screen.getByText("The project's instructions")).toBeInTheDocument();
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save setup" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();

    await userEvent.clear(name);
    await userEvent.type(name, "Slow review");
    expect(screen.getByText("Not saved")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled(); // save first
    await waitFor(() => expect(calls.some((c) => c.cmd === "setups.preview" && (c.args.setup as { name: string }).name === "Slow review")).toBe(true));

    await userEvent.click(screen.getByRole("button", { name: "Save setup" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "setups.save" && c.args.confirm === true)).toBe(true));
    const sent = calls.find((c) => c.cmd === "setups.save" && c.args.confirm === true)!.args.setup as Record<string, unknown>;
    expect(sent.name).toBe("Slow review");
    expect(sent.id).toBe("careful-review");
    expect(Object.keys(sent).sort()).toEqual(["addDirs", "effort", "id", "model", "name", "notes", "permissionMode", "project", "prompt", "runtime"]);
  });

  it("names the source of every value in the preview: the setups file at its line, or the command while the form is not saved", async () => {
    const lines = { id: 4, model: 8, effort: 9, permissionMode: 10, project: 11, addDirs: 12, created: 16, updated: 17, lastUsed: 19 };
    renderScreen(<SetupScreen />, {
      mock: { "setups.get": { ...setupGet, lines }, "setups.preview": { ...preview, terminalFrom: "~/Library/Application Support/MacBolt/settings.json:3" } },
      path: "/setups/careful-review",
      route: "/setups/:id",
    });
    const name = await screen.findByLabelText("Name");
    await screen.findByLabelText("Command that will run");
    const row = (field: string) => screen.getAllByRole("rowheader").find((h) => h.textContent === field)!.closest("tr")!;
    const file = setupGet.file;
    expect(row("Opens in")).toHaveTextContent("settings.json:3");
    expect(row("Folder")).toHaveTextContent(`${file}:11`);
    expect(row("--model")).toHaveTextContent(`${file}:8`);
    expect(row("--permission-mode")).toHaveTextContent(`${file}:10`);
    expect(row("--add-dir")).toHaveTextContent(`${file}:12`);
    expect(row("Created")).toHaveTextContent(`${file}:16`);
    // A path source opens the file at its line in the editor.
    expect(within(row("--model")).getByRole("button", { name: `${file}:8` })).toHaveAttribute("title", expect.stringContaining("at line 8"));

    await userEvent.type(name, " again");
    await waitFor(() => expect(row("--model")).toHaveTextContent(FROM_FORM));
    expect(row("Folder")).toHaveTextContent(FROM_FORM);
    // What is saved has not changed, so the record's own facts still point at the file.
    expect(row("Created")).toHaveTextContent(`${file}:16`);
  });

  it("names the setups file alone when a value's line is not known", () => {
    expect(setupSource("model", { file: "~/s.json", lines: { model: 3 } })).toBe("~/s.json:3");
    expect(setupSource("prompt", { file: "~/s.json", lines: { model: 3 } })).toBe("~/s.json");
    expect(setupSource("model", null)).toBe(FROM_FORM);
  });

  it("asks before deleting a setup", async () => {
    const ask = { effect: "Deletes the setup “Careful review”.", command: "remove the setup careful-review from setups.json", cwd: null, destructive: true };
    const { calls } = renderScreen(<SetupScreen />, {
      mock: { "setups.get": setupGet, "setups.preview": preview, "setups.delete": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview: ask }) },
      path: "/setups/careful-review",
      route: "/setups/:id",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Delete setup" }));
    expect(await screen.findByText(ask.command)).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "setups.delete" && c.args.confirm)).toBe(false);
    await userEvent.click(screen.getAllByRole("button", { name: "Delete setup" }).at(-1)!);
    await waitFor(() => expect(calls.some((c) => c.cmd === "setups.delete" && c.args.confirm === true)).toBe(true));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument(); // back to the list
  });

  it("opens an empty editor for a new setup and shows what is wrong with it", async () => {
    const invalid: SetupPreview = { valid: false, command: "", run: "", flags: [], loads: [], problems: ["give the setup a name"], notes: [] };
    renderScreen(<SetupScreen />, {
      mock: { "setups.get": { found: false, reason: "there is no setup with the id new", file: setupGet.file, options }, "setups.preview": invalid },
      path: "/setups/new?model=sonnet&project=%2Fp%2Fshop",
      route: "/setups/:id",
    });
    expect(await screen.findByRole("heading", { name: "New setup" })).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("");
    expect(screen.getByLabelText("Folder path")).toHaveValue("/p/shop");
    expect(await screen.findByText("give the setup a name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save setup" })).toBeDisabled();
    expect(screen.getByText("Save it to start it")).toBeInTheDocument();
  });

  it("says so when the setup does not exist", async () => {
    renderScreen(<SetupScreen />, {
      mock: { "setups.get": { found: false, reason: "there is no setup with the id gone", file: setupGet.file, options } },
      path: "/setups/gone",
      route: "/setups/:id",
    });
    expect(await screen.findByText("There is no setup at this address")).toBeInTheDocument();
  });
});

describe("Session filters", () => {
  const rows = [waiting, approval, yourTurn, running, session({ id: "from-setup", title: "Nightly review", setup: "careful-review", started: "2026-12-20T09:00:00Z" })];

  it("sift by status, day and setup", () => {
    expect(narrowSessions(rows, { status: "answer", day: "", setup: "" }).map((s) => s.id)).toEqual(["wait-1", "wait-2"]);
    expect(narrowSessions(rows, { status: "waiting", day: "", setup: "" })).toHaveLength(3);
    expect(narrowSessions(rows, { status: "running", day: "", setup: "" }).map((s) => s.id)).toEqual(["run-1"]);
    expect(narrowSessions(rows, { status: "", day: localDay("2026-12-20T09:00:00Z"), setup: "" }).map((s) => s.id)).toEqual(["from-setup"]);
    expect(narrowSessions(rows, { status: "", day: "", setup: "careful-review" }).map((s) => s.id)).toEqual(["from-setup"]);
  });

  it("read the address, and a chip writes it back", async () => {
    renderScreen(<SessionsScreen />, { mock: { "sessions.list": list(rows) }, path: "/sessions?status=answer&days=7", route: "/sessions" });
    expect(await screen.findByText("Blog theme question")).toBeInTheDocument();
    expect(screen.queryByText("Docs pass")).not.toBeInTheDocument();
    expect(screen.getByText(/2 shown/)).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "How far back" })).getByRole("button", { name: "7 days" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: /^All/ }));
    expect(await screen.findByText("Docs pass")).toBeInTheDocument();
  });

  it("a day in the address shows the sessions started that day, with a way out and across to prompts", async () => {
    // A bar of the chart puts its day here; the chart itself does not draw in a test.
    const day = localDay("2026-12-20T09:00:00Z");
    const { calls } = renderScreen(<SessionsScreen />, { mock: { "sessions.list": list(rows) }, path: `/sessions?day=${day}`, route: "/sessions" });
    expect(await screen.findByText("Nightly review")).toBeInTheDocument();
    expect(screen.queryByText("Docs pass")).not.toBeInTheDocument();
    expect(screen.getByText(/1 shown · started/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "show every session" })).toHaveAttribute("href", "/sessions");
    expect(screen.getByRole("link", { name: /Prompts typed/ })).toHaveAttribute("href", `/prompts?day=${day}`);
    expect(calls.filter((c) => c.cmd === "sessions.list")).toHaveLength(1); // the day is sifted here, not asked of the core again
  });

  it("the range chip asks the core for more days", async () => {
    const { calls } = renderScreen(<SessionsScreen />, { mock: { "sessions.list": list(rows) }, path: "/sessions?setup=careful-review", route: "/sessions" });
    expect(await screen.findByText("Nightly review")).toBeInTheDocument();
    expect(screen.queryByText("Docs pass")).not.toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "careful-review" })[0]).toHaveAttribute("href", "/setups/careful-review");
    await userEvent.click(within(screen.getByRole("group", { name: "How far back" })).getByRole("button", { name: "All" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.list" && c.args.days === 0)).toBe(true));
  });

  it("spanOf turns a bar into the hour or the day behind it", () => {
    expect(spanOf("hour", { hour: "16:00", from: "2026-12-23T16:00:00+00:00", prompts: 1, tools: 1, tokensIn: 0, tokensOut: 0 })).toEqual({ from: "2026-12-23T16:00:00.000Z", to: "2026-12-23T17:00:00.000Z" });
    const day = spanOf("day", { day: "2026-12-23", prompts: 1, tools: 1, tokensIn: 0, tokensOut: 0 })!;
    expect(new Date(day.to).getTime() - new Date(day.from).getTime()).toBe(86_400_000);
    expect(spanOf("hour", { hour: "?", prompts: 0, tools: 0, tokensIn: 0, tokensOut: 0 })).toBeUndefined();
  });

  it("says why a setup filter finds nothing, since only launches MacBolt made are traced", async () => {
    renderScreen(<SessionsScreen />, { mock: { "sessions.list": list(rows) }, path: "/sessions?setup=unknown-setup&days=0", route: "/sessions" });
    expect(await screen.findByText("No session is traced to this setup")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show every session" })).toBeInTheDocument();
  });
});

const agentDetail: AgentDetail = {
  found: true,
  agent: detail.subagents[0],
  session: { id: ended.id, title: ended.title, runtime: "Claude Code", cwd: "/p/shop", project: "/p/shop", projectName: "shop", projectKnown: true, file: ended.file },
  summary: {
    turns: 1, replies: 3, models: ["claude-haiku-5"], tokensIn: 900, tokensCached: 0, tokensOut: 300, toolCalls: 4, filesTouched: 0, durationSecs: 120,
    started: "2026-12-23T16:35:00Z", lastActive: "2026-12-23T16:37:00Z", endedTurn: true,
    lastReply: "The postcode rules are in docs/postcodes.md.", lastReplyTime: "2026-12-23T16:37:00Z", firstPrompt: "Find the postcode rules in this repository.",
  },
  tools: [{ name: "Grep", count: 3, last: "2026-12-23T16:36:00Z" }, { name: "Read", count: 1, last: "2026-12-23T16:36:30Z" }],
  files: [],
  activity: { unit: "hour", rows: [{ hour: "16:00", from: "2026-12-23T16:00:00+00:00", prompts: 1, tools: 4, tokensIn: 900, tokensOut: 300 }] },
  timeline: {
    offset: 0, limit: 50, total: 2, all: 2,
    entries: [
      { n: 2, role: "Agent", time: "2026-12-23T16:37:00Z", text: "The postcode rules are in docs/postcodes.md.", line: 9 },
      { n: 1, role: "You", time: "2026-12-23T16:35:00Z", text: "Find the postcode rules in this repository.", line: 1 },
    ],
  },
};

describe("Agent record", () => {
  it("shows one agent from its own log, with the session that started it", async () => {
    const { calls } = renderScreen(<AgentScreen />, { mock: { "sessions.agent": agentDetail }, path: `/sessions/${ended.id}/agents/a1`, route: "/sessions/:id/agents/:agent" });
    expect(await screen.findByRole("heading", { name: "Find the postcode rules" })).toBeInTheDocument();
    const asked = calls.find((c) => c.cmd === "sessions.agent")!;
    expect(asked.args).toMatchObject({ id: ended.id, agent: "a1", offset: 0, limit: 50 });
    const sourceOf = (field: string) => screen.getByRole("rowheader", { name: field }).closest("tr")!.querySelectorAll("td")[1]!;
    expect(sourceOf("Project")).toHaveTextContent("the folder, matched against your projects");
    expect(sourceOf("Log")).toHaveTextContent("sessions.agent");
    expect(screen.getByRole("link", { name: "Checkout form validation" })).toHaveAttribute("href", `/sessions/${ended.id}`);
    expect(screen.getByText("Finished")).toBeInTheDocument();
    expect(screen.getByText("Grep")).toBeInTheDocument();
    expect(screen.getAllByText("The postcode rules are in docs/postcodes.md.").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Open log" })).toBeEnabled();
    expect(screen.getByRole("button", { name: `9. Open ${detail.subagents[0].file} at line 9` })).toBeInTheDocument();
    // Started by the session itself: the session row is the one link, and the Agent call's source is the transcript.
    expect(screen.getByText("Started by").closest("tr")).toHaveTextContent("The session itself");
    expect(screen.getByText("Started by").closest("tr")).toHaveTextContent(ended.file);
    expect(screen.getByText(/^Explore started by “Checkout form validation”/)).toBeInTheDocument();
  });

  it("says when another agent started it, and shows its files through the agent's own log", async () => {
    useUi.setState({ context: shopContext });
    const nested: AgentDetail = {
      ...agentDetail,
      agent: { ...detail.subagents[0], id: "b2", type: "general-purpose", description: "Nested helper", startedBy: "Another agent", started: null, file: "~/.claude/projects/-p-shop/x/subagents/agent-b2.jsonl" },
      files: [{ path: "src/postcodes.ts", full: "/p/shop/src/postcodes.ts", inProject: true, exists: true, edits: 2, writes: 0, first: "2026-12-23T16:36:00Z", last: "2026-12-23T16:36:30Z" }],
    };
    const { calls } = renderScreen(<AgentScreen />, {
      mock: { "sessions.agent": nested, "sessions.open": { done: true, ok: true } },
      path: `/sessions/${ended.id}/agents/b2`,
      route: "/sessions/:id/agents/:agent",
    });
    expect(await screen.findByRole("heading", { name: "Nested helper" })).toBeInTheDocument();
    const by = screen.getByText("Started by").closest("tr")!;
    expect(by).toHaveTextContent("Another agent in this session");
    expect(within(by).getByRole("button", { name: "~/.claude/projects/-p-shop/x/subagents/agent-b2.meta.json" })).toBeInTheDocument();
    expect(screen.getByText(/^general-purpose started by another agent in “Checkout form validation”/)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Checkout form validation" })).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Show file" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.open")).toBe(true));
    expect(calls.find((c) => c.cmd === "sessions.open")!.args).toMatchObject({ id: ended.id, what: "file", value: "/p/shop/src/postcodes.ts", agent: "b2" });
  });

  it("says so when the agent left no log", async () => {
    renderScreen(<AgentScreen />, {
      mock: { "sessions.agent": { found: false, reason: "This session started no agent with that id." } },
      path: `/sessions/${ended.id}/agents/nope`,
      route: "/sessions/:id/agents/:agent",
    });
    expect(await screen.findByText("This agent left no log on this Mac")).toBeInTheDocument();
    expect(screen.getByText("This session started no agent with that id.")).toBeInTheDocument();
  });
});

describe("datasets", () => {
  it("have unique ids in this domain, and name a field they carry", () => {
    const ids = datasets.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of datasets) {
      expect(d.id.startsWith("sessions.")).toBe(true);
      expect(d.domain).toBe("sessions");
      expect(d.fields.map((f) => f.key)).toContain(d.nameField);
      if (d.projectField) expect(d.fields.map((f) => f.key)).toContain(d.projectField);
      if (d.dateField) expect(d.fields.map((f) => f.key)).toContain(d.dateField);
      expect(d.about.length).toBeGreaterThan(10);
    }
  });

  it("pull their rows out of the answers the core gives", () => {
    const by = Object.fromEntries(datasets.map((d) => [d.id, d]));
    const sessions = by["sessions.list"].rows(list([ended, waiting]));
    expect(sessions).toHaveLength(2);
    expect(by["sessions.list"].rowKey(sessions[0])).toBe(ended.id);
    expect(by["sessions.list"].detailTo!(sessions[0])).toBe(`/sessions/${ended.id}`);
    expect(by["sessions.byDay"].rows(list([ended]))).toHaveLength(1);
    expect(by["sessions.byDay"].detailTo!({ day: "2026-12-23" })).toBe("/sessions?day=2026-12-23&days=0");
    // Rows that are already one per local day are not grouped again: a bare date would be read as UTC.
    expect(by["sessions.byDay"].dateField).toBeUndefined();
    expect(by["sessions.promptsByDay"].dateField).toBeUndefined();
    expect(by["sessions.byDay"].fields.find((f) => f.key === "day")!.kind).toBe("text");
    expect(by["sessions.promptsByDay"].fields.find((f) => f.key === "day")!.kind).toBe("text");
    expect(by["sessions.promptsByDay"].rows(promptList)).toEqual([{ day: "2026-12-23", prompts: 1 }]);
    expect(by["sessions.promptsByDay"].detailTo!({ day: "2026-12-23" })).toBe("/prompts?day=2026-12-23");
    expect(by["sessions.sources"].rows(list([ended]))).toHaveLength(2);
    expect(by["sessions.prompts"].rows(promptList)).toHaveLength(3);
    expect(by["sessions.promptSources"].rows(promptList)).toHaveLength(2);
    expect(by["sessions.sessionPrompts"].rows(detail)).toHaveLength(2);
    expect(by["sessions.sessionPrompts"].detailTo!(detail.prompts[0] as unknown as Record<string, unknown>)).toBe("/prompts/c1798043400000");
    expect(by["sessions.sessionPrompts"].detailTo!(detail.prompts[1] as unknown as Record<string, unknown>)).toBeUndefined();
    expect(by["sessions.sessionPrompts"].rows({ found: false })).toEqual([]);
    // The name field is never one hidden by default.
    for (const d of datasets) expect(d.fields.find((f) => f.key === d.nameField)?.secondary).toBeFalsy();
    expect(by["sessions.setups"].rows(setupList([setup, broken]))).toHaveLength(2);
    expect(by["sessions.setups"].tone!(broken as unknown as Record<string, unknown>)).toBe("warn");
    // Sub-tables of one record, and none at all when the record was not found.
    expect(by["sessions.sessionTools"].rows(detail)).toHaveLength(2);
    expect(by["sessions.sessionFiles"].rows(detail)).toHaveLength(2);
    expect(by["sessions.sessionAgents"].rows(detail)).toHaveLength(1);
    expect(by["sessions.sessionPullRequests"].detailTo!(detail.pullRequests[0] as unknown as Record<string, unknown>)).toBe("/pulls/me%2Fshop%2358");
    expect(by["sessions.sessionTimeline"].rows(detail)).toHaveLength(3);
    expect(by["sessions.sessionTools"].rows({ found: false, reason: "gone" })).toEqual([]);
    expect(by["sessions.setupLoads"].rows(setupGet)).toHaveLength(2);
    expect(by["sessions.setupFlags"].rows(setupGet)).toHaveLength(4);
    expect(by["sessions.setupLoads"].rows({ found: false })).toEqual([]);
  });
});

describe("Prompt history drill-down", () => {
  it("keeps the chart to the last 60 days until asked, in the address", async () => {
    const long: PromptList = { ...promptList, byDay: [{ day: "2026-10-01", prompts: 1 }, { day: "2026-12-23", prompts: 1 }] };
    renderScreen(<PromptsScreen />, { mock: { "prompts.list": long }, path: "/prompts", route: "/prompts" });
    await screen.findByText("validate the checkout form");
    expect(screen.getByText(/the last 60 days of 84/)).toBeInTheDocument();
    const chips = screen.getByRole("group", { name: "How far back" });
    expect(within(chips).getByRole("button", { name: "60 days" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(chips).getByRole("button", { name: "All" }));
    expect(screen.queryByText(/the last 60 days of 84/)).not.toBeInTheDocument();
    expect(within(chips).getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows a short chart without the choice, and opens the history files", async () => {
    const { calls } = renderScreen(<PromptsScreen />, { mock: { "prompts.list": promptList, "inspect.open": { done: true, ok: true } }, path: "/prompts", route: "/prompts" });
    await screen.findByText("validate the checkout form");
    expect(screen.queryByRole("group", { name: "How far back" })).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Open file" })[0]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "inspect.open" && c.args.path === "~/.claude/history.jsonl")).toBe(true));
  });

  it("gives one prompt its length as two rows and its source as a file that opens", async () => {
    const { calls } = renderScreen(<PromptScreen />, {
      mock: { "prompts.get": { ...promptDetail, prompt: { ...promptDetail.prompt, pastes: 2 } }, "inspect.open": { done: true, ok: true } },
      path: "/prompts/c1798043400000",
      route: "/prompts/:id",
    });
    await screen.findByText(/and show errors inline/);
    const about = screen.getByText("About this prompt").parentElement!.parentElement!;
    expect(within(about).getByText("Words").closest("tr")).toHaveTextContent("8");
    expect(within(about).getByText("Pasted blocks").closest("tr")).toHaveTextContent("2");
    expect(screen.queryByText(/8 words/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open file" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "inspect.open" && c.args.path === "~/.claude/history.jsonl")).toBe(true));
  });
});

describe("Session setups drill-down", () => {
  it("counts a setup's problems and names them all on hover", async () => {
    const two = { ...broken, problems: ["Codex is not installed, so this setup cannot start.", "The folder /gone is not on this Mac."] };
    renderScreen(<SetupsScreen />, { mock: { "setups.list": setupList([setup, two]) }, path: "/setups", route: "/setups" });
    expect(await screen.findByText("2 problems")).toBeInTheDocument();
    expect(screen.getByText("2 problems").closest("[title]")).toHaveAttribute("title", two.problems.join("\n"));
  });

  it("turning the folder switch on asks for a project instead of guessing one", async () => {
    const invalid: SetupPreview = { ...preview, valid: false, command: "", problems: ["give the setup a name"] };
    const { calls } = renderScreen(<SetupScreen />, {
      mock: {
        "setups.get": { found: false, reason: "there is no setup with the id new", file: setupGet.file, options },
        "setups.preview": invalid,
        "projects.list": { projects: [{ id: "/p/shop", name: "shop" }] },
      },
      path: "/setups/new",
      route: "/setups/:id",
    });
    const fixed = await screen.findByRole("switch", { name: "Always start in one folder" });
    expect(fixed).not.toBeChecked();
    expect(screen.queryByLabelText("Folder path")).not.toBeInTheDocument();
    await userEvent.click(fixed);
    expect(screen.getByLabelText("Folder path")).toHaveValue("");
    expect(screen.getByText("Pick a project")).toBeInTheDocument();
    expect(screen.getByText(/Until you do, it starts in the project set in the header/)).toBeInTheDocument();
    // The problems are one announced block, not one alert per line.
    expect(await screen.findByRole("status", { name: "1 problem" })).toHaveTextContent("give the setup a name");
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
    expect(calls.some((c) => c.cmd === "setups.preview")).toBe(true);
    expect(calls.filter((c) => c.cmd === "setups.preview").every((c) => (c.args.setup as { project: string }).project === "")).toBe(true);
  });

  it("opens the files a setup loads, links its sessions, and duplicates through the guard", async () => {
    const { calls } = renderScreen(<SetupScreen />, {
      mock: {
        "setups.get": setupGet,
        "setups.preview": preview,
        "inspect.open": { done: true, ok: true },
        "setups.duplicate": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, id: "careful-review-2" } : { preview: { effect: "Copies the setup.", command: "add a copy to setups.json", cwd: null, destructive: false } }),
      },
      path: "/setups/careful-review",
      route: "/setups/:id",
    });
    await screen.findByLabelText("Name");
    const opens = await screen.findAllByRole("button", { name: /^Open \/p\/shop/ });
    expect(opens[0]).toBeEnabled();
    expect(opens[1]).toBeDisabled(); // .mcp.json is not there
    await userEvent.click(opens[0]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "inspect.open" && c.args.path === "/p/shop/CLAUDE.md")).toBe(true));
    // The row itself opens the file too; a file that is not there leads nowhere.
    const before = calls.filter((c) => c.cmd === "inspect.open").length;
    await userEvent.click(screen.getByText("The project's MCP servers"));
    expect(calls.filter((c) => c.cmd === "inspect.open")).toHaveLength(before);
    await userEvent.click(screen.getByText("The project's instructions"));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "inspect.open")).toHaveLength(before + 1));
    expect(screen.getByText("Sessions started").closest("tr")).toHaveTextContent("4");
    expect(screen.getByRole("button", { name: "Show sessions" })).toBeEnabled();
    // Copying is not destructive, so the guard previews and runs it in one go, then the copy's own screen opens.
    await userEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "setups.duplicate" && c.args.confirm === true)).toBe(true));
    await waitFor(() => expect(calls.some((c) => c.cmd === "setups.get" && c.args.id === "careful-review-2")).toBe(true));
  });

  it("'Show sessions' leads to the sessions traced to the setup, over every day", async () => {
    const traced = session({ id: "from-setup", title: "Nightly review", setup: "careful-review", started: "2026-12-20T09:00:00Z" });
    const { calls } = renderScreen(
      <Routes>
        <Route path="/setups/:id" element={<SetupScreen />} />
        <Route path="/sessions" element={<SessionsScreen />} />
      </Routes>,
      { mock: { "setups.get": setupGet, "setups.preview": preview, "sessions.list": list([ended, traced]) }, path: "/setups/careful-review", route: "*" },
    );
    await userEvent.click(await screen.findByRole("button", { name: "Show sessions" }));
    expect(await screen.findByText("Nightly review")).toBeInTheDocument();
    expect(screen.queryByText("Checkout form validation")).not.toBeInTheDocument();
    expect(screen.getByText(/1 shown · started from/)).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "sessions.list")!.args.days).toBe(0);
  });
});

describe("dataset rows lead to the screen that shows them", () => {
  const by = Object.fromEntries(datasets.map((d) => [d.id, d]));
  const first = (id: string, answer: unknown) => by[id].rows(answer)[0];

  it("gives every sub-table row the record it came from, and a link into it", () => {
    const sid = encodeURIComponent(detail.session.id);
    expect(first("sessions.sessionTools", detail).parentId).toBe(detail.session.id);
    expect(by["sessions.sessionTools"].detailTo!(first("sessions.sessionTools", detail))).toBe(`/sessions/${sid}?tool=Edit`);
    expect(by["sessions.sessionFiles"].detailTo!(first("sessions.sessionFiles", detail))).toBe(`/sessions/${sid}?role=Tool&q=checkout.ts`);
    expect(by["sessions.sessionAgents"].detailTo!(first("sessions.sessionAgents", detail))).toBe(`/sessions/${sid}/agents/a1`);
    const tool = by["sessions.sessionTimeline"].rows(detail)[1];
    expect(by["sessions.sessionTimeline"].detailTo!(tool)).toBe(`/sessions/${sid}?from=2026-12-23T17%3A40%3A00.000Z&to=2026-12-23T17%3A40%3A00.001Z`);
    expect(by["sessions.sessionTimeline"].detailTo!({ ...tool, time: "" })).toBeUndefined();
    expect(by["sessions.setupLoads"].detailTo!(first("sessions.setupLoads", setupGet))).toBe("/setups/careful-review");
    expect(by["sessions.setupFlags"].detailTo!(first("sessions.setupFlags", setupGet))).toBe("/setups/careful-review");
    // Without the record's id in the answer there is nothing to link to.
    expect(by["sessions.sessionTools"].detailTo!(detail.tools[0] as unknown as Record<string, unknown>)).toBeUndefined();
  });

  it("sends a source row to the list narrowed to its runtime", () => {
    expect(by["sessions.sources"].detailTo!(first("sessions.sources", list([ended])))).toBe("/sessions?runtime=Claude%20Code");
    expect(by["sessions.promptSources"].detailTo!(by["sessions.promptSources"].rows(promptList)[1])).toBe("/prompts?runtime=Codex");
  });

  it("narrows the sessions list to one runtime from the address, and says so", async () => {
    const codex = session({ id: "codex-1", title: "Codex port", runtime: "Codex" });
    renderScreen(<SessionsScreen />, { mock: { "sessions.list": list([ended, codex]) }, path: "/sessions?runtime=Codex", route: "/sessions" });
    expect(await screen.findByText("Codex port")).toBeInTheDocument();
    expect(screen.queryByText("Checkout form validation")).not.toBeInTheDocument();
    expect(screen.getByText(/1 shown · Codex only/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "show every session" })).toHaveAttribute("href", "/sessions");
    expect(narrowSessions([ended, codex], { status: "", day: "", setup: "", runtime: "Claude Code" }).map((s) => s.id)).toEqual([ended.id]);
  });

  it("narrows prompt history to one runtime from the address, and widens it again", async () => {
    renderScreen(<PromptsScreen />, { mock: { "prompts.list": promptList }, path: "/prompts?runtime=Codex", route: "/prompts" });
    expect(await screen.findByText("rename the helper")).toBeInTheDocument();
    expect(screen.queryByText("validate the checkout form")).not.toBeInTheDocument();
    expect(screen.getByText(/Codex only/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "show every runtime" })).toHaveAttribute("href", "/prompts");
  });

  it("narrows a session's timeline to one tool from the address, and clears it", async () => {
    const { calls } = renderScreen(<SessionScreen />, { mock: { "sessions.get": detail }, path: `/sessions/${ended.id}?tool=Edit`, route: "/sessions/:id" });
    await screen.findByRole("heading", { name: "Checkout form validation" });
    expect(calls.find((c) => c.cmd === "sessions.get")!.args).toMatchObject({ tool: "Edit", offset: 0 });
    await userEvent.click(screen.getByRole("button", { name: "Only Edit calls. Show every entry" }));
    await waitFor(() => expect(calls.at(-1)!.args).toMatchObject({ tool: "" }));
  });
});

describe("a timeline entry's own link", () => {
  it("names the moment, not an hour, in the chip that widens it", async () => {
    const tl = datasets.find((d) => d.id === "sessions.sessionTimeline")!;
    const to = tl.detailTo!(tl.rows(detail)[1])!;
    renderScreen(<SessionScreen />, { mock: { "sessions.get": detail }, path: to, route: "/sessions/:id" });
    await screen.findByRole("heading", { name: "Checkout form validation" });
    const chip = screen.getByRole("button", { name: /^Only the moment .*Show every time$/ });
    expect(chip.textContent).not.toMatch(/hour/);
  });
});
