// Regressions for the sessions area: each test names the bug it guards (S1 to S13).
// Saving and duplicating are not destructive, so the guard confirms them without a dialog.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { datasets } from "./datasets";
import { SessionScreen, liveInterval } from "./detail";
import { SessionsScreen } from "./list";
import { PromptsScreen } from "./prompts";
import { SetupScreen, tidy } from "./setups";
import { withParams } from "./shared";
import type { SessionDetail, SetupFields } from "./types";

beforeEach(() => {
  useUi.setState({ context: null, filterToContext: true });
  sessionStorage.clear();
});

const options = {
  runtimes: [
    { id: "claude", label: "Claude Code", installed: true },
    { id: "codex", label: "Codex", installed: true },
  ],
  models: { claude: ["opus"], codex: [] },
  efforts: ["high"],
  permissionModes: { claude: ["plan"], codex: ["never"] },
};
const row = (id: string, name: string, more: Record<string, unknown> = {}) => ({
  id, name, runtime: "claude", model: "", effort: "", permissionMode: "", project: "", addDirs: [] as string[], prompt: "", notes: "",
  created: "2026-12-01T00:00:00Z", updated: "2026-12-01T00:00:00Z", used: 0, lastUsed: null, runtimeLabel: "Claude Code", command: "claude",
  problems: [], projectPath: null, projectName: "", projectKnown: false, ...more,
});
const preview = { valid: true, command: "claude", run: "claude", flags: [], loads: [], problems: [], notes: [] };
// The ids every confirmed save carried, in order.
const savedIds = (calls: { cmd: string; args: Record<string, unknown> }[]) =>
  calls.filter((c) => c.cmd === "setups.save" && c.args.confirm).map((c) => (c.args.setup as SetupFields).id);

describe("setup editor", () => {
  it("S1: a new setup, once saved, reads as saved and a second save changes it rather than adding a copy", async () => {
    const { calls } = renderScreen(<SetupScreen />, {
      mock: (cmd, args) => {
        if (cmd === "setups.get") return args.id === "review" ? { found: true, setup: row("review", "Review"), preview, file: "f", options } : { found: false, reason: "none", file: "f", options };
        if (cmd === "setups.preview") return preview;
        if (cmd === "setups.save") return args.confirm ? { done: true, ok: true, message: "Saved", id: "review" } : { preview: { effect: "Adds", command: "write", cwd: null, destructive: false } };
        return cmd === "projects.list" ? { projects: [] } : {};
      },
      path: "/setups/new",
      route: "/setups/:id",
    });
    await userEvent.type(await screen.findByLabelText("Name"), "Review");
    await userEvent.click(screen.getByRole("button", { name: "Save setup" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.queryByText("Not saved")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Save setup" })[0]).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Name"), " two");
    await userEvent.click(screen.getAllByRole("button", { name: "Save setup" })[0]);
    await waitFor(() => expect(savedIds(calls)).toEqual(["", "review"]));
  });

  it("S2: after Duplicate the editor holds the copy, so saving changes the copy", async () => {
    const { calls } = renderScreen(<SetupScreen />, {
      mock: (cmd, args) => {
        if (cmd === "setups.get") return { found: true, setup: args.id === "review" ? row("review", "Review") : row("review-copy", "Review copy"), preview, file: "f", options };
        if (cmd === "setups.preview") return preview;
        if (cmd === "setups.save") return args.confirm ? { done: true, ok: true, message: "Saved", id: (args.setup as SetupFields).id } : { preview: { effect: "Saves", command: "write", cwd: null, destructive: false } };
        if (cmd === "setups.duplicate") return args.confirm ? { done: true, ok: true, message: "Added", id: "review-copy" } : { preview: { effect: "Adds a copy", command: "write", cwd: null, destructive: false } };
        return cmd === "projects.list" ? { projects: [] } : {};
      },
      path: "/setups/review",
      route: "/setups/:id",
    });
    expect(await screen.findByLabelText("Name")).toHaveValue("Review");
    await userEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Review copy"));
    expect(screen.getByText("Saved")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Name"), " x");
    await userEvent.click(screen.getAllByRole("button", { name: "Save setup" })[0]);
    await waitFor(() => expect(savedIds(calls)).toEqual(["review-copy"]));
  });

  it("S6: compares and sends the form the way the core stores it", async () => {
    const form: SetupFields = { id: "a", name: " Review ", runtime: "claude", model: " opus ", effort: "", permissionMode: "", project: " ~/p ", addDirs: ["~/a", "", " ~/b ", "~/a"], prompt: " keep ", notes: "" };
    expect(tidy(form)).toEqual({ ...form, name: "Review", model: "opus", project: "~/p", addDirs: ["~/a", "~/b"] });
    const { calls } = renderScreen(<SetupScreen />, {
      mock: (cmd, args) => {
        if (cmd === "setups.get") return { found: true, setup: row("review", "Review", { addDirs: ["/tmp"] }), preview, file: "f", options };
        if (cmd === "setups.preview") return preview;
        if (cmd === "setups.save") return args.confirm ? { done: true, ok: true, message: "Saved", id: "review" } : { preview: { effect: "Saves", command: "write", cwd: null, destructive: false } };
        return cmd === "projects.list" ? { projects: [] } : {};
      },
      path: "/setups/review",
      route: "/setups/:id",
    });
    // A blank line after the last folder is not a change: the core would drop it.
    await userEvent.type(await screen.findByLabelText("More folders"), "{Enter}");
    expect(screen.getByText("Saved")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Name"), "2 ");
    await userEvent.click(screen.getAllByRole("button", { name: "Save setup" })[0]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "setups.save" && c.args.confirm)).toBe(true));
    const sent = calls.find((c) => c.cmd === "setups.save" && c.args.confirm)!.args.setup as SetupFields;
    expect(sent.name).toBe("Review2");
    expect(sent.addDirs).toEqual(["/tmp"]);
  });

  it("S11: a setups file that cannot be read is said so, with the file to open", async () => {
    renderScreen(<SetupScreen />, {
      mock: { "setups.get": { found: false, storeError: true, reason: "~/x/setups.json is not valid JSON", file: "~/x/setups.json", options } },
      path: "/setups/review",
      route: "/setups/:id",
    });
    expect(await screen.findByText("Your setups file could not be read")).toBeInTheDocument();
    expect(screen.queryByText("There is no setup at this address")).toBeNull();
    expect(screen.getByRole("button", { name: "Open file" })).toBeInTheDocument();
  });

  it("S12: repeated --add-dir flags get keys of their own", () => {
    const flags = datasets.find((d) => d.id === "sessions.setupFlags")!;
    const keys = [{ flag: "--add-dir", value: "/tmp" }, { flag: "--add-dir", value: "~/projects" }].map((f) => flags.rowKey(f as never));
    expect(new Set(keys).size).toBe(2);
  });
});

const base = (id: string, title: string, runtime: string, subagents: unknown[], pid: number | null = null) => ({
  found: true,
  session: {
    id, runtime, project: "/p/shop", projectName: "shop", projectKnown: true, cwd: "/p/shop", title, started: "2026-12-23T16:30:00Z", lastActive: "2026-12-23T17:42:01Z",
    durationSecs: 10, activeSecs: 5, turns: 1, replies: 1, models: ["gpt"], model: "gpt", tokensIn: 1, tokensCached: 0, tokensOut: 1, branch: "", toolCalls: 0, filesTouched: 0,
    subagents: subagents.length, pullRequests: 0, permissionMode: "", status: "ended", waitingFor: null, liveState: null, pid, openedIn: null, suggested: "Resume",
    canResume: true, resumeNote: "", file: "~/x.jsonl", bytes: 1, firstPrompt: "p", lastReply: "r", lastReplyTime: "2026-12-23T17:42:00Z", version: "1", endedTurn: true,
    resumeCommand: "codex resume x", like: { project: "/p/shop", runtime: "codex", model: "gpt", permissionMode: "" },
  },
  prompts: [
    { n: 1, time: "2026-12-23T16:30:00Z", text: `${title} prompt`, full: `${title} prompt…`, words: 2, historyId: null, reusable: true },
    { n: 2, time: "2026-12-23T16:31:00Z", text: "huge", full: "huge…", words: 1, historyId: null, reusable: false },
  ],
  tools: [], files: [], subagents, flow: { nodes: [{ id: "session", label: title }], edges: [] }, activity: { unit: "hour", rows: [] }, pullRequests: [],
  timeline: { offset: 0, limit: 50, total: 0, all: 0, entries: [] },
});

describe("session record", () => {
  it("S4: does not show the parent under the helper's address while the helper loads", async () => {
    const helper = { id: "helper-1", type: "Review", description: "Approval review, 1 checks", model: "gpt", finished: true, started: "2026-12-23T16:31:00Z", lastActive: null, bytes: 1, file: "~/h.jsonl", startedBy: "This session" };
    renderScreen(<SessionScreen />, {
      mock: (cmd, args) => {
        if (cmd === "sessions.get" && args.id === "parent-1") return base("parent-1", "Parent thread", "Codex", [helper]);
        if (cmd === "sessions.get") return new Promise(() => {});
        return {};
      },
      path: "/sessions/parent-1",
      route: "/sessions/:id",
    });
    expect(await screen.findByRole("heading", { name: "Parent thread" })).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Open" })[0]);
    expect(await screen.findByText(/Reading the transcript/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Parent thread" })).toBeNull();
  });

  it("S7: polls a live session and leaves an ended one alone", () => {
    expect(liveInterval(base("a", "A", "Codex", [], 4242) as unknown as SessionDetail)).toBe(15_000);
    expect(liveInterval(base("a", "A", "Codex", []) as unknown as SessionDetail)).toBe(false);
    expect(liveInterval({ found: false } as SessionDetail)).toBe(false);
    expect(liveInterval(undefined)).toBe(false);
  });

  it("S3: Use again names the prompt, so the core reads it whole and with its keys", async () => {
    const { calls } = renderScreen(<SessionScreen />, {
      mock: (cmd, args) => {
        if (cmd === "sessions.get") return base("s-1", "Shop work", "Codex", []);
        if (cmd === "sessions.new") return args.confirm ? { done: true, ok: true, message: "Started" } : { preview: { effect: "Starts", command: "codex", cwd: "/p/shop", destructive: false } };
        return {};
      },
      path: "/sessions/s-1",
      route: "/sessions/:id",
    });
    const again = await screen.findAllByRole("button", { name: "Use again" });
    expect(again[1]).toBeDisabled(); // too long to pass on the command line
    await userEvent.click(again[0]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.new")).toBe(true));
    const args = calls.find((c) => c.cmd === "sessions.new")!.args;
    expect(args).toMatchObject({ fromSession: "s-1", promptN: 1 });
    expect(args.prompt).toBeUndefined();
  });
});

describe("links keep the filters", () => {
  it("S13: withParams keeps the rest of the query", () => {
    const p = new URLSearchParams("day=2026-01-01&range=all");
    expect(withParams("/prompts", p, { day: "" })).toBe("/prompts?range=all");
    expect(withParams("/prompts", new URLSearchParams("day=x"), { day: "" })).toBe("/prompts");
    expect(withParams("/sessions", new URLSearchParams("status=running"), { days: "0" })).toBe("/sessions?status=running&days=0");
  });

  it("S13: show every day keeps the range", async () => {
    const promptList = { available: true, prompts: [], total: 0, byDay: [{ day: "2026-01-01", prompts: 1 }], sources: [] };
    renderScreen(<PromptsScreen />, { mock: { "prompts.list": promptList }, path: "/prompts?day=2026-01-01&range=all", route: "/prompts" });
    expect(await screen.findByRole("link", { name: "show every day" })).toHaveAttribute("href", "/prompts?range=all");
  });

  it("S13: the older link keeps the status filter", async () => {
    const list = { available: true, sessions: [], days: 30, counts: { running: 0, waiting: 0, older: 3, helperThreads: 0, all: 3 }, byDay: [], sources: [], index: { file: "f", exists: true, readNow: 0, tooLarge: 0 } };
    renderScreen(<SessionsScreen />, { mock: { "sessions.list": list }, path: "/sessions?status=running", route: "/sessions" });
    expect(await screen.findByRole("link", { name: "3 older" })).toHaveAttribute("href", "/sessions?status=running&days=0");
  });
});
