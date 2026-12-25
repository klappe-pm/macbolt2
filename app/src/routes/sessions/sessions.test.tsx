import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { SessionScreen } from "./detail";
import { SessionsScreen } from "./list";
import { PromptScreen, PromptsScreen } from "./prompts";
import { SetupScreen, SetupsScreen } from "./setups";
import { routes } from "./index";
import { everyDay } from "./shared";
import type {
  PromptDetail, PromptList, PromptRow, SessionDetail, SessionList, SessionRow, SetupGet, SetupList, SetupOptions, SetupPreview, SetupRow,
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
const waiting = session({ id: "wait-1", title: "Blog theme question", status: "waiting", liveState: "idle", pid: 4300, suggested: "Answer", project: "/p/blog", projectName: "blog" });
const orphan = session({ id: "gone-1", title: "Old scratch work", project: "/tmp/scratch", projectName: "scratch", projectKnown: false, canResume: false, resumeNote: "The folder this session ran in is gone." });

const list = (sessions: SessionRow[]): SessionList => ({
  available: true,
  sessions,
  days: 30,
  counts: { running: 1, waiting: 1, older: 3, helperThreads: 0, all: sessions.length + 3 },
  byDay: [{ day: "2026-12-23", claude: 2, codex: 1 }],
  sources: [
    { runtime: "Claude Code", folder: "~/.claude/projects", transcripts: 12, installed: true },
    { runtime: "Codex", folder: "~/.codex/sessions", transcripts: 3, installed: false },
  ],
  index: { file: "~/Library/Application Support/MacBolt/cache/sessions-index.json", readNow: 0, tooLarge: 0 },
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

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("routes", () => {
  it("uses the sidebar paths and gives every list a detail screen", () => {
    expect(routes.map((r) => r.path)).toEqual(["/sessions", "/sessions/:id", "/prompts", "/prompts/:id", "/setups", "/setups/:id"]);
  });
});

describe("Sessions", () => {
  it("lists sessions with their one next action and status", async () => {
    renderScreen(<SessionsScreen />, { mock: { "sessions.list": list([waiting, running, ended, orphan]) }, path: "/sessions", route: "/sessions" });
    expect(await screen.findByText("Checkout form validation")).toBeInTheDocument();
    expect(screen.getByText("Waiting for you")).toBeInTheDocument();
    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Answer" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Show" })).toBeEnabled();
    const resume = screen.getAllByRole("button", { name: "Resume" });
    expect(resume).toHaveLength(2);
    expect(resume[1]).toBeDisabled(); // its folder is gone
    expect(screen.getByText(/4 shown · 1 waiting for you · 1 running · 3 older/)).toBeInTheDocument();
    // A project MacBolt knows is a link; a folder it does not know is plain text.
    expect(screen.getAllByRole("link", { name: "shop" })[0]).toHaveAttribute("href", "/projects/%2Fp%2Fshop");
    expect(screen.queryByRole("link", { name: "scratch" })).not.toBeInTheDocument();
    // The three tabs use the sidebar paths.
    const tabs = within(screen.getByRole("navigation", { name: "Views" }));
    expect(tabs.getByRole("link", { name: "Prompt history" })).toHaveAttribute("href", "/prompts");
    expect(tabs.getByRole("link", { name: "Session setups" })).toHaveAttribute("href", "/setups");
    expect(screen.getByText("12 transcripts")).toBeInTheDocument();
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
    await userEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.resume")).toBe(true));
    const sent = calls.find((c) => c.cmd === "sessions.resume")!;
    expect(sent.args.id).toBe(ended.id);
    expect((sent.args.context as { id: string }).id).toBe("/p/shop");
    expect(screen.queryByTestId("elsewhere")).not.toBeInTheDocument(); // the button does not also open the row
  });

  it("asks for a context before resuming when none is set", async () => {
    const { calls } = renderScreen(<SessionsScreen />, { mock: { "sessions.list": list([ended]) }, path: "/sessions", route: "/sessions" });
    await userEvent.click(await screen.findByRole("button", { name: "Resume" }));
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
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute("href", "/sessions");
    expect(screen.getByText(detail.session.resumeCommand)).toBeInTheDocument();
    expect(screen.getByText(ended.file)).toBeInTheDocument();
    expect(screen.getAllByText("Done. The form now checks the postcode.").length).toBeGreaterThan(0);
    expect(screen.getByText("2 prompts, 14 replies")).toBeInTheDocument();
    expect(screen.getByText("src/checkout.ts")).toBeInTheDocument();
    expect(screen.getAllByText("Find the postcode rules").length).toBeGreaterThan(0); // in the table, and on the map when it is drawn
    expect(screen.getByText("#58")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Bar chart of Prompts, Tool calls" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Flowchart" })).toBeInTheDocument();
    // A file that no longer exists cannot be opened.
    const shows = screen.getAllByRole("button", { name: "Show file" });
    expect(shows[0]).toBeEnabled();
    expect(shows[1]).toBeDisabled();
    expect(screen.getByRole("button", { name: "Open" })).toBeEnabled(); // the pull request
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
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.get" && c.args.role === "Tool" && c.args.q === "Bash")).toBe(true));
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
    expect(await screen.findByText("Waiting on this reply")).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Answer" })[0]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.show")).toBe(true));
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
