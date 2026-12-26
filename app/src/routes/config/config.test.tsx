import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useQueryClient } from "@tanstack/react-query";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it } from "vitest";
import { renderScreen } from "@/test/render";
import { AgentFilesScreen } from "./agent-files";
import { ItemScreen } from "./detail";
import { DriftDetailScreen, DriftScreen } from "./drift";
import { useUi } from "@/lib/store";
import { datasets, routes } from "./index";
import { HooksScreen } from "./hooks";
import { MatrixScreen } from "./matrix";
import { ModelsScreen } from "./models";
import { PermissionsScreen } from "./permissions";
import { SyncScreen } from "./sync";
import type { DriftItem, Hook, Model, Option } from "./types";

// CodeMirror measures text with ranges; jsdom has none of this. Give it empty measurements so an editor
// whose text changes can lay itself out quietly.
const noRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }) as DOMRect;

// Mock JSON in the shapes the Rust core answers with (see crates/bolt-core/src/domains/config/).
const scopes = [
  { id: "global", name: "Global", status: "active", project: null, hasCheckout: true },
  { id: "jobbing", name: "Jobbing", status: "active", project: "/p/jobbing", hasCheckout: true },
  { id: "verdict", name: "Verdict", status: "active", project: "/p/verdict", hasCheckout: true },
];
const option = (over: Record<string, unknown>) => ({
  kind: "skills", group: "", description: "", source: "~/agent-runtime-config/skills/x/SKILL.md", sourceRel: "skills/x/SKILL.md", loaded: "~/.claude/skills/x",
  detail: "", managed: true, locked: {}, details: {}, deliveredTo: 1, pending: 0, changed: "2026-12-01T10:00:00Z", added: "2026-11-01T10:00:00Z", files: 2,
  ...over,
});
const skills = {
  available: true, kind: "skills", label: "Skill", sourceRoot: "~/agent-runtime-config", matrixFile: "~/agent-runtime-config/projects/roots/control-plane.md",
  scopes, overrideScopes: ["jobbing"],
  options: [
    option({ id: "handoff", name: "handoff", description: "Write a handoff note.", state: "drifted", suggested: { label: "Compare", to: "/drift/skills%7Chandoff%7Cglobal", tone: "primary" }, on: { global: true, jobbing: false, verdict: true }, states: { global: "drifted", jobbing: "off", verdict: "in sync" }, pending: 1 }),
    option({ id: "tdd", name: "tdd", description: "Test first.", state: "in sync", suggested: { label: "Edit", to: "/config/item/skills/tdd", tone: "plain" }, on: { global: false, jobbing: true, verdict: false }, states: { global: "off", jobbing: "in sync", verdict: "off" } }),
    option({ id: "unmanaged:global:stray", name: "stray", managed: false, source: null, sourceRel: null, state: "unmanaged", suggested: { label: "Adopt", to: "/drift/skills%7Cunmanaged%3Aglobal%3Astray%7Cglobal", tone: "primary" }, on: { global: false }, states: { global: "unmanaged" }, locked: { global: "Not in source, so there is nothing to switch. Adopt it first." } }),
  ],
  counts: { total: 3, inSync: 1, drifted: 1, missing: 0, unmanaged: 1, off: 0, notChecked: 0 },
  pending: 1,
};
const summary = {
  available: true, sourceRoot: "~/agent-runtime-config", matrixFile: "~/agent-runtime-config/projects/roots/control-plane.md",
  kinds: [{ kind: "skills", label: "Skill", total: 2, unmanaged: 1, pending: 1 }, { kind: "rules", label: "Rule", total: 11, unmanaged: 0, pending: 0 }],
  pending: 1, scopes: 2, checkouts: 2, branch: "main", uncommitted: 0, uncommittedFiles: [], engineAvailable: true, engine: "stratarc", engineFix: null,
};
const unavailable = { available: false, reason: "The agent-runtime-config source tree was not found on this Mac.", fix: "Clone it to ~/agent-runtime-config, or set agentRuntimeConfig in MacBolt's settings to its folder." };
const history = { total: 2, first: "2026-11-01T10:00:00Z", last: "2026-12-01T10:00:00Z", byDay: [{ day: "2026-11-01", commits: 1 }, { day: "2026-12-01", commits: 1 }], recent: [{ hash: "abc1234", at: "2026-12-01T10:00:00Z", author: "Kev", subject: "Tighten the handoff skill" }, { hash: "def5678", at: "2026-11-01T10:00:00Z", author: "Kev", subject: "Add the handoff skill" }] };
const togglePreview = { effect: "Switches tdd on for Global in the source. It reaches Global at the next sync.", command: "edit ~/agent-runtime-config/projects/roots/control-plane.md line 12, row skill:tdd, column global: blank -> x", cwd: "~/agent-runtime-config", destructive: false };

const base = { "config.summary": summary };

describe("configuration matrix", () => {
  it("lists options with a Global switch and only the project columns that differ", async () => {
    renderScreen(<MatrixScreen kind="skills" />, { mock: { ...base, "config.inventory": skills }, path: "/config", route: "/config" });
    expect(await screen.findByRole("link", { name: "handoff" })).toHaveAttribute("href", "/config/item/skills/handoff");
    expect(screen.getByRole("link", { name: "tdd" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Global/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Jobbing/ })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /Verdict/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "1 skill delivery not synced yet" })).toHaveAttribute("href", "/config?state=pending");
    // Running the sync belongs to the Preview screen, where it is tied to the preview the person looked at.
    expect(screen.queryByRole("button", { name: "Run sync" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all 2 projects" }));
    expect(screen.getByRole("columnheader", { name: /Verdict/ })).toBeInTheDocument();
  });

  it("narrows the rows from the address and names the filter", async () => {
    renderScreen(<MatrixScreen kind="skills" />, { mock: { ...base, "config.inventory": skills }, path: "/config?state=unmanaged", route: "/config" });
    expect(await screen.findByRole("link", { name: "stray" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "handoff" })).not.toBeInTheDocument();
    expect(screen.getByText("1 of 3 skills")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all 3" }));
    expect(await screen.findByRole("link", { name: "handoff" })).toBeInTheDocument();
  });

  it("says when a second table cannot be read instead of hiding it", async () => {
    renderScreen(<MatrixScreen kind="skills" also={["commands"]} />, {
      mock: {
        ...base,
        "config.inventory": (a: { kind: string }) => {
          if (a.kind === "commands") throw new Error("control-plane.md has no commands table");
          return skills;
        },
      },
      path: "/config",
      route: "/config",
    });
    expect(await screen.findByText("Commands could not be read")).toBeInTheDocument();
    expect(screen.getByText("control-plane.md has no commands table")).toBeInTheDocument();
  });

  it("creates a skill from the form, once it has a name and a purpose", async () => {
    const { calls } = renderScreen(<MatrixScreen kind="skills" />, {
      mock: { ...base, "config.inventory": skills, "config.create": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Created release-notes in the source.", kind: "skills", id: "release-notes" } : { preview: togglePreview }) },
      path: "/config",
      route: "/config",
    });
    await userEvent.click(await screen.findByRole("button", { name: "New skill" }));
    const create = await screen.findByRole("button", { name: "Create skill" });
    expect(create).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Name"), "Release Notes");
    expect(screen.getByText("release-notes")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("What it does and when to use it"), "Writes them.");
    await userEvent.click(create);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "config.create").length).toBe(2));
    expect(calls.find((c) => c.cmd === "config.create")!.args).toEqual({ kind: "skills", name: "release-notes", description: "Writes them.", scope: "global" });
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("sends a switch through config.toggle, previewed first and then confirmed", async () => {
    const { calls } = renderScreen(<MatrixScreen kind="skills" />, {
      mock: { ...base, "config.inventory": skills, "config.toggle": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "tdd is on for Global in the source. Sync to deliver it." } : { preview: togglePreview }) },
      path: "/config",
      route: "/config",
    });
    await userEvent.click(await screen.findByRole("switch", { name: "tdd for Global" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "config.toggle").length).toBe(2));
    const sent = calls.filter((c) => c.cmd === "config.toggle");
    expect(sent[0].args).toEqual({ kind: "skills", id: "tdd", scope: "global", on: true });
    expect(sent[1].args.confirm).toBe(true);
    // The click on a switch does not open the row.
    expect(screen.queryByTestId("elsewhere")).not.toBeInTheDocument();
  });

  it("opens the detail screen from a row and Drift from the suggested action", async () => {
    renderScreen(<MatrixScreen kind="skills" />, { mock: { ...base, "config.inventory": skills }, path: "/config", route: "/config" });
    await userEvent.click(await screen.findByRole("button", { name: "Compare" }));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("gives a locked switch its reason as a description a screen reader announces", async () => {
    const locked = { ...skills, options: [skills.options[1], { ...skills.options[1], id: "pinned", name: "pinned", locked: { global: "Mandatory for every scope." }, on: { global: true, jobbing: true, verdict: true }, states: { global: "in sync", jobbing: "in sync", verdict: "in sync" } }] };
    renderScreen(<MatrixScreen kind="skills" />, { mock: { ...base, "config.inventory": locked }, path: "/config", route: "/config" });
    const sw = await screen.findByRole("switch", { name: "pinned for Global" });
    expect(sw).toBeDisabled();
    expect(sw).toHaveAccessibleDescription("Locked: Mandatory for every scope.");
  });

  it("shows no switch for something that is not in the source", async () => {
    renderScreen(<MatrixScreen kind="skills" />, { mock: { ...base, "config.inventory": skills }, path: "/config", route: "/config" });
    const row = (await screen.findByRole("link", { name: "stray" })).closest("tr")!;
    expect(within(row).queryByRole("switch")).not.toBeInTheDocument();
    expect(within(row).getByText("Loaded")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Adopt" })).toBeInTheDocument();
  });

  it("says what to add when the source has none", async () => {
    renderScreen(<MatrixScreen kind="skills" />, { mock: { ...base, "config.inventory": { ...skills, options: [], counts: {}, pending: 0, overrideScopes: [] } }, path: "/config", route: "/config" });
    expect(await screen.findByText("No skills in the source")).toBeInTheDocument();
  });

  it("says how to set it up when the source tree is not on this Mac", async () => {
    renderScreen(<MatrixScreen kind="skills" />, { mock: { "config.summary": { ...unavailable, kinds: [] }, "config.inventory": { ...unavailable, options: [], scopes: [], overrideScopes: [] } }, path: "/config", route: "/config" });
    expect(await screen.findByText(unavailable.reason)).toBeInTheDocument();
    expect(screen.getByText(unavailable.fix)).toBeInTheDocument();
  });
});

describe("option detail", () => {
  const detail = {
    ...skills.options[0], available: true, label: "Skill",
    fields: [{ field: "Kind", value: "Skill", source: "" }, { field: "State", value: "drifted", source: "" }, { field: "Source", value: "~/agent-runtime-config/skills/handoff/SKILL.md", source: "skills/handoff/SKILL.md" }],
    diff: { scope: "global", left: "Body, edited locally.\n", right: "Body.\n", leftLabel: "Loaded, Global: ~/.claude/skills/handoff/SKILL.md", rightLabel: "Source: ~/agent-runtime-config/skills/handoff/SKILL.md", language: "markdown", note: null, same: false },
    snippet: null,
    edit: { rel: "skills/handoff/SKILL.md", path: "~/agent-runtime-config/skills/handoff/SKILL.md", text: "Body.\n", editable: true, reason: null, language: "markdown" },
    deliveries: [
      { scope: "global", name: "Global", project: null, status: "active", on: true, state: "drifted", detail: "1 of 2 files differ from source.", differs: "1 of 2 files", loaded: "~/.claude/skills/handoff", locked: null, driftId: "skills|handoff|global" },
      { scope: "jobbing", name: "Jobbing", project: "/p/jobbing", status: "active", on: false, state: "off", detail: "", differs: "", loaded: "~/p/jobbing/.claude/skills/handoff", locked: null, driftId: null },
    ],
    files: [{ path: "SKILL.md", size: 120, state: "drifted", rel: "skills/handoff/SKILL.md" }],
    history,
    matrixFile: "~/agent-runtime-config/projects/roots/control-plane.md",
  };

  it("names the command for a field the core gives no file for", async () => {
    renderScreen(<ItemScreen />, { mock: { ...base, "config.get": detail }, path: "/config/item/skills/handoff", route: "/config/item/:kind/:id" });
    const facts = (await screen.findByRole("rowheader", { name: "Kind" })).closest("table")!;
    const source = (field: string) => within(facts).getByRole("rowheader", { name: field }).closest("tr")!.querySelectorAll("td")[1]!;
    for (const th of within(facts).getAllByRole("rowheader")) expect(source(th.textContent!).textContent, th.textContent!).not.toBe("");
    expect(source("State")).toHaveTextContent(/^config\.get$/);
  });

  it("shows fields, where it is delivered, both texts, the editor and history", async () => {
    renderScreen(<ItemScreen />, { mock: { ...base, "config.get": detail }, path: "/config/item/skills/handoff", route: "/config/item/:kind/:id" });
    expect(await screen.findByRole("heading", { name: "handoff" })).toBeInTheDocument();
    expect(await screen.findByText("Where it is delivered: 1 of 2")).toBeInTheDocument();
    expect(screen.getByText("Loaded, Global: ~/.claude/skills/handoff/SKILL.md")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Compare" })).toHaveAttribute("href", "/drift/skills%7Chandoff%7Cglobal");
    expect(screen.getByText("Tighten the handoff skill")).toBeInTheDocument();
    // Nothing edited yet, so there is nothing to save.
    expect(screen.getByRole("button", { name: "Save to source" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Configuration" })).toHaveAttribute("href", "/config");
  });

  it("keeps the editor on screen while another scope's copy is read", async () => {
    let release: (() => void) | null = null;
    const slow = new Promise<void>((r) => (release = r));
    renderScreen(<ItemScreen />, {
      mock: { ...base, "config.get": (a: { scope?: string }) => (a.scope ? slow.then(() => ({ ...detail, diff: { ...detail.diff, scope: a.scope } })) : detail) },
      path: "/config/item/skills/handoff",
      route: "/config/item/:kind/:id",
    });
    expect(await screen.findByRole("button", { name: "Save to source" })).toBeInTheDocument();
    // The scope's name opens the project; the rest of the row picks the scope to compare.
    expect(screen.getByRole("link", { name: "Jobbing" })).toHaveAttribute("href", "/projects/%2Fp%2Fjobbing");
    await userEvent.click(within(screen.getByRole("link", { name: "Jobbing" }).closest("tr")!).getByText("Off"));
    expect(screen.getByRole("button", { name: "Save to source" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: /Reading/ })).not.toBeInTheDocument();
    release!();
  });

  it("asks config.get for the right option", async () => {
    const { calls } = renderScreen(<ItemScreen />, { mock: { ...base, "config.get": detail }, path: "/config/item/models/anthropic%2Fclaude-fable-5-1", route: "/config/item/:kind/:id" });
    await waitFor(() => expect(calls.some((c) => c.cmd === "config.get")).toBe(true));
    expect(calls.find((c) => c.cmd === "config.get")!.args).toEqual({ kind: "models", id: "anthropic/claude-fable-5-1" });
  });
});

describe("source editor", () => {
  const detail = {
    available: true, kind: "skills", id: "tdd", name: "tdd", label: "Skill", description: "Test first.", state: "in sync", managed: true, source: "~/agent-runtime-config/skills/tdd/SKILL.md", sourceRel: "skills/tdd/SKILL.md",
    fields: [{ field: "Kind", value: "Skill", source: "" }], diff: null, snippet: null, deliveries: [], files: [], history: { total: 0, first: null, last: null, byDay: [], recent: [] }, suggested: { label: "Edit", to: "/config/item/skills/tdd", tone: "plain" },
  };
  const savePreview = { effect: "Saves your edit and overwrites ~/agent-runtime-config/skills/tdd/SKILL.md in the source tree (+1 −1 lines).", command: "write ~/agent-runtime-config/skills/tdd/SKILL.md (12 bytes, +1 −1 lines)", cwd: "~/agent-runtime-config", destructive: true };
  const CHANGED = "This file changed on disk since you opened it. Reload to see the new text, or save anyway.";

  /** What is on disk, as the core would read it. Tests change it between reads. */
  const disk = { text: "Body.\n", etag: "e1" };
  const get = () => ({ ...detail, edit: { rel: "skills/tdd/SKILL.md", path: "~/agent-runtime-config/skills/tdd/SKILL.md", text: disk.text, editable: true, reason: null, language: "markdown", etag: disk.etag } });

  /** Asks the query client to read the config commands again, the way a focus refetch or a finished action does. */
  function ReadAgain() {
    const client = useQueryClient();
    return <button onClick={() => void client.invalidateQueries({ queryKey: ["config"] })}>Read again</button>;
  }
  const editorView = () => EditorView.findFromDOM(screen.getByRole("heading", { name: "Edit source" }).closest("section")!.querySelector(".cm-editor") as HTMLElement)!;
  const typeInEditor = async (text: string) => {
    await waitFor(() => expect(editorView()).toBeTruthy());
    act(() => {
      const view = editorView();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    });
  };
  const editorText = () => editorView().state.doc.toString();
  const saveButton = () => screen.getByRole("button", { name: "Save to source" });
  const open = (mock: Record<string, unknown> = {}) =>
    renderScreen(<><ItemScreen /><ReadAgain /></>, { mock: { ...base, "config.get": get, ...mock }, path: "/config/item/skills/tdd", route: "/config/item/:kind/:id" });

  beforeEach(() => {
    sessionStorage.clear();
    disk.text = "Body.\n";
    disk.etag = "e1";
  });

  it("keeps an unsaved draft when the query reads the same text again", async () => {
    const { calls } = open();
    await typeInEditor("Body, mine.\n");
    expect(screen.getByText("Unsaved")).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "config.get").length).toBe(2));
    expect(editorText()).toBe("Body, mine.\n");
    expect(screen.getByText("Unsaved")).toBeInTheDocument();
    expect(screen.queryByText("Changed on disk")).not.toBeInTheDocument();
  });

  it("takes new text silently while nothing is edited, and sends the etag it opened", async () => {
    const { calls } = open({ "config.save": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Saved skills/tdd/SKILL.md.", etag: "e9" } : { preview: savePreview }) });
    await waitFor(() => expect(editorView()).toBeTruthy());
    disk.text = "Body, elsewhere.\n";
    disk.etag = "e2";
    await userEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(editorText()).toBe("Body, elsewhere.\n"));
    expect(screen.queryByText("Changed on disk")).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    await typeInEditor("Body, mine.\n");
    await userEvent.click(saveButton());
    expect(await screen.findByText(savePreview.command)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Save to source" }).at(-1)!);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "config.save").length).toBe(2));
    const sent = calls.filter((c) => c.cmd === "config.save");
    expect(sent[0].args).toEqual({ kind: "skills", id: "tdd", text: "Body, mine.\n", target: "source", etag: "e2" });
    expect(sent[1].args.confirm).toBe(true);
    // Saved: the draft is the new base, so there is nothing unsaved.
    await waitFor(() => expect(screen.queryByText("Unsaved")).not.toBeInTheDocument());
    expect(editorText()).toBe("Body, mine.\n");
  });

  it("shows Changed on disk over an edited draft, and Keep mine saves with force", async () => {
    const { calls } = open({ "config.save": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Saved skills/tdd/SKILL.md.", etag: "e9" } : { preview: savePreview }) });
    await typeInEditor("Body, mine.\n");
    disk.text = "Body, elsewhere.\n";
    disk.etag = "e2";
    await userEvent.click(screen.getByRole("button", { name: "Read again" }));
    expect(await screen.findByText("Changed on disk")).toBeInTheDocument();
    expect(editorText()).toBe("Body, mine.\n");
    expect(saveButton()).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    expect(screen.queryByText("Changed on disk")).not.toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    await userEvent.click(saveButton());
    expect(await screen.findByText(savePreview.command)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Save to source" }).at(-1)!);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "config.save").length).toBe(2));
    for (const c of calls.filter((c) => c.cmd === "config.save")) {
      expect(c.args.force).toBe(true);
      expect(c.args.etag).toBe("e1");
      expect(c.args.text).toBe("Body, mine.\n");
    }
    await waitFor(() => expect(screen.queryByText("Unsaved")).not.toBeInTheDocument());
  });

  it("Reload drops the draft for the new text", async () => {
    open();
    await typeInEditor("Body, mine.\n");
    disk.text = "Body, elsewhere.\n";
    disk.etag = "e2";
    await userEvent.click(screen.getByRole("button", { name: "Read again" }));
    await userEvent.click(await screen.findByRole("button", { name: "Reload" }));
    await waitFor(() => expect(editorText()).toBe("Body, elsewhere.\n"));
    expect(screen.queryByText("Changed on disk")).not.toBeInTheDocument();
    expect(screen.queryByText("Unsaved")).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it("shows the bar when the core refuses a save because the file changed", async () => {
    const { calls } = open({
      "config.save": () => {
        throw new Error(CHANGED);
      },
    });
    await typeInEditor("Body, mine.\n");
    // The file changes after the editor opened it; the editor only learns when the save is refused.
    disk.text = "Body, elsewhere.\n";
    disk.etag = "e2";
    await userEvent.click(saveButton());
    expect(await screen.findByText("Changed on disk")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "config.save").length).toBe(1);
    expect(calls.find((c) => c.cmd === "config.save")!.args.etag).toBe("e1");
    expect(editorText()).toBe("Body, mine.\n");
  });

  it("keeps the draft for when the editor opens the same file again", async () => {
    const first = open();
    await typeInEditor("Body, mine.\n");
    await waitFor(() => expect(sessionStorage.getItem("macbolt.draft:~/agent-runtime-config/skills/tdd/SKILL.md")).toBeTruthy());
    first.unmount();
    open();
    await waitFor(() => expect(editorView()).toBeTruthy());
    expect(editorText()).toBe("Body, mine.\n");
    expect(screen.getByText("Unsaved")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Discard edits" }));
    await waitFor(() => expect(editorText()).toBe("Body.\n"));
    expect(sessionStorage.getItem("macbolt.draft:~/agent-runtime-config/skills/tdd/SKILL.md")).toBeNull();
  });
});

describe("agent files and permissions", () => {
  const file = { id: "/p/jobbing/CLAUDE.md", name: "CLAUDE.md", scope: "jobbing", scopeName: "Jobbing", project: "/p/jobbing", projectName: "Jobbing", readBy: "Claude Code", size: 2048, lines: 84, modified: "2026-12-20T10:00:00Z", state: "drifted", detail: "Differs from projects/roots/jobbing/AGENTS.md. The next sync overwrites it.", path: "~/p/jobbing/CLAUDE.md", source: "~/agent-runtime-config/projects/roots/jobbing/AGENTS.md", sourceRel: "projects/roots/jobbing/AGENTS.md", managed: true, suggested: { label: "Compare", to: "/config/item/agentfile/%2Fp%2Fjobbing%2FCLAUDE.md", tone: "primary" } };
  const files = { available: true, files: [file, { ...file, id: "/p/own/AGENTS.md", name: "AGENTS.md", scope: "own", scopeName: "own", project: "/p/own", state: "unmanaged", source: null, sourceRel: null, managed: false, suggested: { label: "Edit", to: "/config/item/agentfile/%2Fp%2Fown%2FAGENTS.md", tone: "plain" } }], counts: { total: 2, inSync: 0, drifted: 1, missing: 0, unmanaged: 1 }, pending: 1, sourceRoot: "~/agent-runtime-config" };
  const got = { ...file, available: true, loadedText: "# Jobbing\nLocal line.\n", loadedNote: null, sourceText: "# Jobbing\n", sourceNote: null, delta: "1 lines only in the loaded file, 0 only in source", edit: { target: "source", path: "~/agent-runtime-config/projects/roots/jobbing/AGENTS.md", text: "# Jobbing\n", editable: true, reason: null, language: "markdown" }, history, historyOf: "source" };

  it("lists instruction files and opens each beside its source", async () => {
    const list = renderScreen(<AgentFilesScreen />, { mock: { ...base, "config.agentFiles": files, "config.agentFile.get": got, "config.inventory": { ...skills, options: [] } }, path: "/config/agents", route: "/config/agents" });
    expect(await screen.findByRole("link", { name: "CLAUDE.md" })).toHaveAttribute("href", "/config/item/agentfile/%2Fp%2Fjobbing%2FCLAUDE.md");
    expect(screen.getByText("Kept by the project")).toBeInTheDocument();
    list.unmount();
    const { calls } = renderScreen(<ItemScreen />, { mock: { ...base, "config.agentFile.get": got }, path: "/config/item/agentfile/%2Fp%2Fjobbing%2FCLAUDE.md", route: "/config/item/:kind/:id" });
    expect(await screen.findByText("Loaded: ~/p/jobbing/CLAUDE.md")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "config.agentFile.get")!.args).toEqual({ path: "/p/jobbing/CLAUDE.md" });
    expect(screen.getByRole("button", { name: "Save to source" })).toBeDisabled();
  });

  it("names where every fact about an agent file was read, and the loaded file opens", async () => {
    const user = userEvent.setup();
    const { calls } = renderScreen(<ItemScreen />, { mock: { ...base, "config.agentFile.get": got, "inspect.open": { done: true, ok: true } }, path: "/config/item/agentfile/%2Fp%2Fjobbing%2FCLAUDE.md", route: "/config/item/:kind/:id" });
    const facts = (await screen.findByRole("rowheader", { name: "Read by" })).closest("table")!;
    const source = (field: string) => within(facts).getByRole("rowheader", { name: field }).closest("tr")!.querySelectorAll("td")[1]!;
    for (const th of within(facts).getAllByRole("rowheader")) expect(source(th.textContent!).textContent, th.textContent!).not.toBe("");
    expect(source("State")).toHaveTextContent("~/agent-runtime-config/projects/roots/jobbing/AGENTS.md");
    expect(source("Read by")).toHaveTextContent("config.agentFile.get, by its file name");
    await user.click(within(source("Lines")).getByRole("button", { name: "~/p/jobbing/CLAUDE.md" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.open")?.args).toEqual({ path: "~/p/jobbing/CLAUDE.md" }));
  });

  it("names the command, not a missing file, for the size of a file not on this Mac", async () => {
    renderScreen(<ItemScreen />, { mock: { ...base, "config.agentFile.get": { ...got, modified: null, size: null, lines: null } }, path: "/config/item/agentfile/%2Fp%2Fjobbing%2FCLAUDE.md", route: "/config/item/:kind/:id" });
    const facts = (await screen.findByRole("rowheader", { name: "Size" })).closest("table")!;
    expect(within(facts).getByRole("rowheader", { name: "Size" }).closest("tr")!.querySelectorAll("td")[1]).toHaveTextContent(/^config\.agentFile\.get$/);
  });

  it("shows the three permission tables with honest empty ones", async () => {
    const rule = (group: string, action: string, text: string, state: string) => ({ id: `${group}:${text}`, rule: text, group, action, does: "Run a command", tool: "Bash", scope: "Global", state, source: "permissions.json", managed: true, suggested: { label: "Edit", to: `/config/item/permissions/${encodeURIComponent(`${group}:${text}`)}`, tone: "plain" } });
    const perms = {
      available: true, kind: "permissions", label: "Permission", source: "~/agent-runtime-config/permissions.json", sourceRel: "permissions.json", loaded: "~/.claude/settings.json", loadedFound: true, changed: "2026-12-01T10:00:00Z",
      settings: [{ field: "Default mode", value: "auto", key: "defaultMode" }, { field: "Sandbox", value: false, key: "sandboxEnabled" }],
      options: [rule("allow", "Always allowed", "Bash(pnpm *)", "in sync"), rule("deny", "Always blocked", "Bash(sudo *)", "missing")],
      counts: { allow: 1, ask: 0, deny: 1 }, pending: 1,
      projects: [{ name: "jobbing", status: "active", inherits: true, sandbox: false, sandboxFrom: "user", codexSandbox: "workspace-write", codexFrom: "user", ownLevels: "" }],
      projectsGenerated: "2026-11-18T18:30:02Z", projectsSource: "workbench/control-plane/data/project-permissions.json",
    };
    renderScreen(<PermissionsScreen />, { mock: { ...base, "config.inventory": perms }, path: "/config/permissions", route: "/config/permissions" });
    expect(await screen.findByText("Always allowed: 1")).toBeInTheDocument();
    expect(screen.getByText("Asks first: 0")).toBeInTheDocument();
    expect(screen.getByText("Always blocked: 1")).toBeInTheDocument();
    expect(screen.getByText("Nothing asks first")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Bash(sudo *)" })).toHaveAttribute("href", "/config/item/permissions/deny%3ABash(sudo%20*)");
    expect(screen.getByText("1 permission rule not synced yet")).toBeInTheDocument();
    // The settings block is protected, so its rows offer a look at the file, not an edit that would be refused.
    expect(screen.getAllByRole("button", { name: "Open permissions.json" }).length).toBe(2);
    expect(screen.getByRole("button", { name: "1 not loaded by Claude Code" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Codex mode set by/ })).toBeInTheDocument();
  });
});

describe("sync", () => {
  it("shows what would change and refuses to run while files collide", async () => {
    const preview = {
      available: true, changes: 4, collisions: 2, omittedActions: 0, fingerprint: "abc", command: "stratarc --root ~/agent-runtime-config diff", runCommand: "stratarc --root ~/agent-runtime-config sync --verify", cwd: "~/agent-runtime-config", seconds: 8.4, canRun: false,
      blockedReason: "2 files in project checkouts collide with what the source would write, so the sync is refused until they are resolved.", generatedAt: "2026-12-24T10:00:00Z",
      targets: [{ id: "runtime:claude", kind: "runtime", name: "claude", path: "~/.claude", changes: 3, verbs: { copy: 3 }, summary: "3 copy", lines: ["copy ~/.claude/CLAUDE.md"], linesTruncated: false }, { id: "project:jobbing", kind: "project", name: "jobbing", path: "", changes: 1, verbs: { write: 1 }, summary: "1 write", lines: ["write ~/p/jobbing/AGENTS.md"], linesTruncated: false }],
      notes: ["validate: 0 findings"], collisionLines: ["projects: note: collision ~/p/c/x: project file kept"],
    };
    renderScreen(<SyncScreen />, { mock: { ...base, "config.syncPreview": preview }, path: "/config/sync", route: "/config/sync" });
    expect(await screen.findByText("2 targets would change")).toBeInTheDocument();
    const sourceOf = (field: string) => screen.getByRole("rowheader", { name: field }).closest("tr")!.querySelectorAll("td")[1]!;
    expect(sourceOf("Read")).toHaveTextContent("config.syncPreview");
    expect(sourceOf("Collisions").textContent).not.toBe("");
    expect(screen.getByText("Sync refused")).toBeInTheDocument();
    for (const b of screen.getAllByRole("button", { name: "Run sync" })) expect(b).toBeDisabled();
    expect(screen.getByRole("button", { name: "Sync this project" })).toBeEnabled();
    await userEvent.click(screen.getByText("claude"));
    expect(await screen.findByText("~/.claude/CLAUDE.md")).toBeInTheDocument();
  });

  it("says how to install the engine when it is missing", async () => {
    const missing = { available: false, reason: "The stratarc engine that renders the source into each runtime is not installed.", fix: "pipx install stratarc", targets: [] };
    renderScreen(<SyncScreen />, { mock: { ...base, "config.syncPreview": missing }, path: "/config/sync", route: "/config/sync" });
    expect(await screen.findByText(missing.reason)).toBeInTheDocument();
    expect(screen.getAllByText("pipx install stratarc").length).toBeGreaterThan(0);
  });

  it("lists the source files not committed and opens the file an engine note names", async () => {
    const preview = {
      available: true, changes: 1, collisions: 1, omittedActions: 0, fingerprint: "abc", command: "stratarc diff", runCommand: "stratarc sync --verify", cwd: "~/agent-runtime-config", seconds: 2, canRun: false,
      blockedReason: "1 file collides.", generatedAt: "2026-12-24T10:00:00Z", targets: [], notes: [], collisionLines: ["note: collision ~/.claude/CLAUDE.md: file kept", "projects: note: collision ~/p/c/AGENTS.md: project file kept"],
    };
    const { calls } = renderScreen(<SyncScreen />, { mock: { "config.summary": { ...summary, uncommitted: 1, uncommittedFiles: [{ status: "M", path: "skills/handoff/SKILL.md" }] }, "config.syncPreview": preview, "inspect.open": { done: true, ok: true, message: "Opened ~/.claude/CLAUDE.md" } }, path: "/config/sync", route: "/config/sync" });
    expect(await screen.findByText("1 edited source file not committed")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "skills/handoff/SKILL.md" })).toHaveAttribute("href", "/config/item/file/skills%2Fhandoff%2FSKILL.md");
    expect(await screen.findByText("1 collisions")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Drift" })).toBeInTheDocument();
    // Only a path the core will open gets a button; a project file it cannot vouch for says where to open it.
    expect(screen.getAllByRole("button", { name: "Open file" })).toHaveLength(1);
    expect(screen.getByText("Open it in its project")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open file" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.open")?.args).toEqual({ path: "~/.claude/CLAUDE.md" }));
  });
});

describe("drift", () => {
  const item = (over: Record<string, unknown>) => ({
    kind: "skills", kindLabel: "Skill", scope: "global", scopeName: "Global", project: null, projectName: null, tier: "warn", since: "2026-12-22T10:00:00Z", ageDays: 2, detail: "", source: "~/agent-runtime-config/skills/handoff/SKILL.md", sourceRel: "skills/handoff/SKILL.md", loaded: "~/.claude/skills/handoff", managed: true,
    ...over,
  });
  const takeSource = { how: "take-source", label: "Sync from source", destructive: true, explains: "Overwrites the loaded copy with the source." };
  const keepLocal = { how: "keep-local", label: "Save to source", destructive: true, explains: "Overwrites the source file with the loaded copy." };
  const adopt = { how: "adopt", label: "Adopt into source", destructive: false, explains: "Adds it to the source so it is managed from now on." };
  const drifted = item({ id: "skills|handoff|global", name: "handoff", state: "drifted", differs: "1 of 2 files", suggested: { label: "Compare", to: "/drift/skills%7Chandoff%7Cglobal", tone: "primary" }, resolutions: [takeSource, keepLocal] });
  const stray = item({ id: "skills|unmanaged:global:stray|global", name: "stray", state: "unmanaged", tier: "decide", differs: "not in source", source: null, sourceRel: null, managed: false, suggested: { label: "Adopt into source", how: "adopt", tone: "primary" }, resolutions: [adopt] });
  const list = {
    available: true, generatedAt: "2026-12-24T10:00:00Z", tier: "warn", policy: [{ tier: "warn", minItems: 1, minAgeDays: 0 }, { tier: "decide", minItems: 3, minAgeDays: 2 }, { tier: "block", minItems: 6, minAgeDays: 7 }], policySource: "~/agent-runtime-config/workbench/control-plane/drift-policy.json",
    items: [drifted, stray], counts: { total: 2, drifted: 1, missing: 0, unmanaged: 1 },
    summary: [{ id: "skills|drifted", kind: "skills", kindLabel: "Skill", state: "drifted", count: 1 }, { id: "skills|unmanaged", kind: "skills", kindLabel: "Skill", state: "unmanaged", count: 1 }],
    byScope: [{ scope: "global", scopeName: "Global", drifted: 1, missing: 0, unmanaged: 1, total: 2 }], engineAvailable: true,
  };

  it("lists items with their tier and a row that opens the comparison", async () => {
    renderScreen(<DriftScreen />, { mock: { "drift.list": list }, path: "/drift", route: "/drift" });
    expect(await screen.findByText("1 drifted, 0 missing, 1 unmanaged")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "handoff" })).toHaveAttribute("href", "/drift/skills%7Chandoff%7Cglobal");
    expect(within(screen.getByRole("link", { name: "stray" }).closest("tr")!).getByText("Decide")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "stray" }).closest("tr")!);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("runs the suggested adopt through drift.resolve", async () => {
    const preview = { effect: "Copies ~/.claude/skills/stray (1 file) into the source.", command: "cp -R ~/.claude/skills/stray ~/agent-runtime-config/skills/stray", cwd: "~/agent-runtime-config", destructive: false };
    const { calls } = renderScreen(<DriftScreen />, { mock: { "drift.list": list, "drift.resolve": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Adopted stray into the source." } : { preview }) }, path: "/drift", route: "/drift" });
    await userEvent.click(await screen.findByRole("button", { name: "Adopt into source" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "drift.resolve").length).toBe(2));
    expect(calls.find((c) => c.cmd === "drift.resolve")!.args).toEqual({ id: "skills|unmanaged:global:stray|global", how: "adopt" });
  });

  it("says so when nothing has drifted, and when the source is not here", async () => {
    const first = renderScreen(<DriftScreen />, { mock: { "drift.list": { ...list, items: [], summary: [], byScope: [], counts: { total: 0, drifted: 0, missing: 0, unmanaged: 0 }, tier: "ok" } }, path: "/drift", route: "/drift" });
    expect(await screen.findByText("Nothing has drifted")).toBeInTheDocument();
    first.unmount();
    renderScreen(<DriftScreen />, { mock: { "drift.list": { ...unavailable, items: [], summary: [] } }, path: "/drift", route: "/drift" });
    expect(await screen.findByText(unavailable.reason)).toBeInTheDocument();
  });

  it("Show all clears every filter at once", async () => {
    renderScreen(<DriftScreen />, { mock: { "drift.list": list }, path: "/drift?kind=skills&state=drifted", route: "/drift" });
    expect(await screen.findByRole("link", { name: "handoff" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "stray" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all 2" }));
    expect(await screen.findByRole("link", { name: "stray" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "handoff" })).toBeInTheDocument();
    expect(screen.getByText("2 items")).toBeInTheDocument();
  });

  it("reads its filters from the address and links the counts", async () => {
    renderScreen(<DriftScreen />, { mock: { "drift.list": list }, path: "/drift?state=unmanaged", route: "/drift" });
    expect(await screen.findByRole("link", { name: "stray" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "handoff" })).not.toBeInTheDocument();
    expect(screen.getByText("1 of 2 items")).toBeInTheDocument();
    // The by-kind cells lead to the list narrowed by kind and state.
    const kindRow = screen.getByRole("link", { name: "Skill" }).closest("tr")!;
    expect(within(kindRow).getAllByRole("link").some((a) => a.getAttribute("href") === "/drift?kind=skills&state=drifted")).toBe(true);
  });

  it("narrows to one tier from the address, where a drift tier row leads", async () => {
    const policy = datasets.find((d) => d.id === "config.driftPolicy")!;
    const decide = policy.rows(list)[1];
    expect(policy.detailTo!(decide)).toBe("/drift?tier=decide");
    renderScreen(<DriftScreen />, { mock: { "drift.list": list }, path: "/drift?tier=decide", route: "/drift" });
    expect(await screen.findByRole("link", { name: "stray" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "handoff" })).not.toBeInTheDocument();
    expect(screen.getByText("1 of 2 items at decide")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show all 2" })).toBeInTheDocument();
  });

  // What `stratarc drift` adds, in the shape the core gives it.
  const stratarc = { state: "ok", reason: "", fix: "", version: "0.7.0", checkedAt: "2026-12-24T09:59:00Z", refreshing: false, found: 2, waived: [] };
  const deadLink = item({
    id: "stratarc|89cac9f5d8045687", kind: "lv-dead-reference", kindLabel: "lv-dead-reference", name: "AGENTS.md", state: "finding", scope: "jobbing", scopeName: "Jobbing", project: "/p/jobbing", managed: false,
    differs: "AGENTS.md names docs/nope.md, which does not exist", detail: "AGENTS.md names docs/nope.md, which does not exist", source: null, sourceRel: null, loaded: "/p/jobbing/AGENTS.md",
    suggested: { label: "Review", to: "/drift/stratarc%7C89cac9f5d8045687", tone: "plain" }, resolutions: [],
    rules: ["lv-dead-reference"], severity: "warn", hint: "fix the path or remove the reference", path: "AGENTS.md", meaning: "a link or path in an instruction file that does not resolve",
  });
  const both = { ...drifted, rules: ["cp-stale"], severity: "error" as const, hint: "run stratarc sync" };
  const withFindings = {
    ...list, items: [both, stray, deadLink], counts: { total: 3, drifted: 1, missing: 0, unmanaged: 1, findings: 1 }, stratarc,
    summary: [...list.summary, { id: "lv-dead-reference|finding", kind: "lv-dead-reference", kindLabel: "lv-dead-reference", state: "finding", count: 1 }],
    byScope: [...list.byScope, { scope: "jobbing", scopeName: "Jobbing", project: "/p/jobbing", drifted: 0, missing: 0, unmanaged: 0, findings: 1, total: 1 }],
  };

  it("shows what Stratarc found with its rule, project, path and hint, and an item both found once", async () => {
    renderScreen(<DriftScreen />, { mock: { "drift.list": withFindings }, path: "/drift", route: "/drift" });
    expect(await screen.findByText("1 drifted, 0 missing, 1 unmanaged, 1 finding")).toBeInTheDocument();
    const row = screen.getByRole("link", { name: "AGENTS.md" }).closest("tr")!;
    for (const text of ["Finding", "Jobbing", "fix the path or remove the reference", "AGENTS.md names docs/nope.md, which does not exist"]) expect(within(row).getByText(text)).toBeInTheDocument();
    expect(within(row).getAllByText("lv-dead-reference").length).toBeGreaterThan(0);
    const one = screen.getAllByRole("link", { name: "handoff" });
    expect(one).toHaveLength(1);
    expect(within(one[0].closest("tr")!).getByText("cp-stale")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("narrows to what only Stratarc found, where the bell's count leads", async () => {
    renderScreen(<DriftScreen />, { mock: { "drift.list": withFindings }, path: "/drift?state=finding", route: "/drift" });
    expect(await screen.findByRole("link", { name: "AGENTS.md" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "handoff" })).not.toBeInTheDocument();
  });

  it.each(["missing", "old", "failed", "checking"] as const)("says so when Stratarc's answer is %s, and never that nothing has drifted", async (state) => {
    const report = { ...stratarc, state, reason: `Stratarc is ${state}.`, fix: "Do this.", found: 0 };
    const first = renderScreen(<DriftScreen />, { mock: { "drift.list": { ...list, stratarc: report } }, path: "/drift", route: "/drift" });
    expect((await screen.findByText(`Stratarc is ${state}.`)).closest("[role=status]")).toHaveTextContent("Do this.");
    first.unmount();
    renderScreen(<DriftScreen />, { mock: { "drift.list": { ...list, items: [], summary: [], byScope: [], counts: { total: 0, drifted: 0, missing: 0, unmanaged: 0, findings: 0 }, tier: "ok", stratarc: report } }, path: "/drift", route: "/drift" });
    expect(await screen.findByText("Do this.")).toBeInTheDocument();
    expect(screen.queryByText("Nothing has drifted")).not.toBeInTheDocument();
  });

  it("lists what is waived, with the reason and the last day", async () => {
    const waived = [{ id: "4ccac62568c36e67", rule: "dc-plan-stale", project: "", path: "PLAN.md", message: "not revised for 40 days", reason: "On hold until spring", expires: "2027-03-01" }];
    renderScreen(<DriftScreen />, { mock: { "drift.list": { ...withFindings, stratarc: { ...stratarc, waived } } }, path: "/drift", route: "/drift" });
    const row = (await screen.findByText("On hold until spring")).closest("tr")!;
    for (const text of ["PLAN.md", "dc-plan-stale", "Source", "2027-03-01"]) expect(within(row).getByText(text)).toBeInTheDocument();
  });

  it("opens a finding with what its rule means and what to do, and offers no button that settles it", async () => {
    const detail = { ...deadLink, available: true, left: null, right: null, language: "text", note: null, files: [], history: { total: 0, first: null, last: null, byDay: [], recent: [] }, optionTo: null };
    renderScreen(<DriftDetailScreen />, { mock: { "drift.get": detail }, path: "/drift/stratarc%7C89cac9f5d8045687", route: "/drift/:id" });
    expect(await screen.findByText("a link or path in an instruction file that does not resolve")).toBeInTheDocument();
    expect(screen.getByText("fix the path or remove the reference")).toBeInTheDocument();
    expect(screen.queryByText("Loaded and source")).not.toBeInTheDocument();
    for (const name of ["Sync from source", "Save to source", "Adopt into source"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  });

  it("names where every fact about a drift item was read", async () => {
    const detail = { ...drifted, available: true, left: "a\n", right: "b\n", language: "markdown", note: null, files: [], history, optionTo: null, firstSeenFile: "~/Library/Application Support/MacBolt/drift-first-seen.json" };
    renderScreen(<DriftDetailScreen />, { mock: { "drift.get": detail }, path: "/drift/skills%7Chandoff%7Cglobal", route: "/drift/:id" });
    const facts = (await screen.findByRole("rowheader", { name: "Differs" })).closest("table")!;
    const source = (field: string) => within(facts).getByRole("rowheader", { name: field }).closest("tr")!.querySelectorAll("td")[1]!;
    for (const th of within(facts).getAllByRole("rowheader")) expect(source(th.textContent!).textContent, th.textContent!).not.toBe("");
    expect(source("State")).toHaveTextContent("~/agent-runtime-config/skills/handoff/SKILL.md");
    expect(source("Differs")).toHaveTextContent("drift.get");
    expect(within(source("Since")).getByRole("button", { name: detail.firstSeenFile })).toBeInTheDocument();
  });

  it("will not offer to copy from the source while the engine is missing", async () => {
    const detail = { ...drifted, available: true, left: "a\n", right: "b\n", language: "markdown", note: null, files: [], history, optionTo: "/config/item/skills/handoff" };
    const { calls } = renderScreen(<DriftDetailScreen />, { mock: { "drift.get": { ...detail, engineAvailable: false } }, path: "/drift/skills%7Chandoff%7Cglobal", route: "/drift/:id" });
    await screen.findByText("Loaded: ~/.claude/skills/handoff");
    // The record carries the flag; the screen does not run the whole drift scan to learn it.
    expect(calls.some((c) => c.cmd === "drift.list")).toBe(false);
    await waitFor(() => {
      for (const b of screen.getAllByRole("button", { name: "Sync from source" })) expect(b).toBeDisabled();
    });
    for (const b of screen.getAllByRole("button", { name: "Save to source" })) expect(b).toBeEnabled();
  });

  it("offers no Open for the copy a missing item does not have yet", async () => {
    const missing = { ...drifted, id: "skills|handoff|jobbing", state: "missing", scope: "jobbing", scopeName: "Jobbing", project: "/p/jobbing", loaded: "/p/jobbing/.claude/skills/handoff", differs: "not loaded", resolutions: [takeSource], available: true, left: null, right: "b\n", language: "markdown", note: null, files: [], history, optionTo: null, engineAvailable: true };
    renderScreen(<DriftDetailScreen />, { mock: { "drift.get": missing }, path: "/drift/skills%7Chandoff%7Cjobbing", route: "/drift/:id" });
    expect((await screen.findAllByText("/p/jobbing/.claude/skills/handoff")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Open file" })).not.toBeInTheDocument();
  });

  it("shows both sides and asks before a destructive resolve", async () => {
    const detail = { ...drifted, available: true, left: "Body, edited locally.\n", right: "Body.\n", language: "markdown", note: null, files: [{ path: "SKILL.md", state: "drifted", size: 120 }], history, optionTo: "/config/item/skills/handoff" };
    const preview = { effect: "Overwrites the source file with the loaded copy.", command: "write ~/agent-runtime-config/skills/handoff/SKILL.md (22 bytes, +1 −1 lines)", cwd: "~/agent-runtime-config", destructive: true };
    const { calls } = renderScreen(<DriftDetailScreen />, { mock: { "drift.get": detail, "drift.resolve": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) }, path: "/drift/skills%7Chandoff%7Cglobal", route: "/drift/:id" });
    expect(await screen.findByText("Loaded: ~/.claude/skills/handoff")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "drift.get")!.args).toEqual({ id: "skills|handoff|global" });
    await userEvent.click(screen.getAllByRole("button", { name: "Save to source" })[0]);
    expect(await screen.findByText(preview.command)).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "drift.resolve" && c.args.confirm).length).toBe(0);
    await userEvent.click(screen.getAllByRole("button", { name: "Save to source" }).at(-1)!);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "drift.resolve" && c.args.confirm).length).toBe(1));
  });
});

describe("routes", () => {
  it("serves every sidebar and tab path this domain owns", () => {
    const paths = routes.map((r) => r.path);
    for (const p of ["/config", "/config/rules", "/config/hooks", "/config/mcp", "/config/agents", "/config/permissions", "/config/runtimes", "/config/models", "/config/plugins", "/config/item/:kind/:id", "/drift", "/drift/:id"]) {
      expect(paths).toContain(p);
    }
  });
});

describe("hooks", () => {
  const hook = (over: Record<string, unknown>) =>
    ({
      ...option({ kind: "hooks", group: "Pre tool use", source: "~/agent-runtime-config/hooks/guardline-pre-tool-use.sh", sourceRel: "hooks/guardline-pre-tool-use.sh", loaded: "~/.claude/hooks/guardline-pre-tool-use.sh" }),
      event: "Pre tool use", eventName: "PreToolUse", matcher: "*", timeoutSeconds: null, registeredInSource: true, registeredHere: false, registeredInProjects: [], scriptDeployed: false, inMatrix: true,
      deployment: "declared-not-deployed", deploymentLabel: "Declared, not deployed", blocks: true, blocksNote: "attribution, env dumps, tokens", doc: "docs/hooks/guardline-pre-tool-use.md",
      writes: [{ path: "~/.local/state/guardline/denials.jsonl", from: "docs/hooks/guardline-pre-tool-use.md" }], writesCount: 1, writesKnown: true,
      ...over,
    }) as unknown as Hook;
  const guardline = hook({ id: "guardline-pre-tool-use", name: "guardline-pre-tool-use", state: "missing", suggested: { label: "Preview sync", to: "/config/sync", tone: "primary" }, on: { global: true }, states: { global: "missing" }, pending: 1 });
  const docsTree = hook({ id: "docs-tree-session-start", name: "docs-tree-session-start", event: "Session start", eventName: "SessionStart", matcher: "", timeoutSeconds: 15, inMatrix: false, blocks: null, blocksNote: "", doc: null, writes: [], writesCount: 0, writesKnown: false, state: "off", suggested: { label: "Edit", to: "/config/item/hooks/docs-tree-session-start", tone: "plain" }, on: { global: false }, states: { global: "off" }, locked: { global: "Declared in hooks/hooks.json but has no row in control-plane.md, so there is no switch here. Add a row to deliver it." } });
  const agentFlow = hook({ id: "unmanaged:global:hook.js", name: "hook.js", managed: false, source: null, sourceRel: null, loaded: "~/.claude/settings.json", event: "Session start, Stop", eventName: "SessionStart", events: ["SessionStart", "Stop"], matcher: "", registeredInSource: false, registeredHere: true, scriptDeployed: true, inMatrix: false, deployment: "deployed-not-declared", deploymentLabel: "Deployed, not declared", blocks: null, doc: null, writes: [], writesCount: 0, writesKnown: false, state: "unmanaged", suggested: { label: "Adopt", to: "/drift/hooks%7Cunmanaged%3Aglobal%3Ahook.js%7Cglobal", tone: "primary" }, on: { global: false }, states: { global: "unmanaged" }, locked: { global: "Not in source, so there is nothing to switch. Adopt it first." } });
  const impeccable = hook({ id: "unmanaged:project:impeccable", name: "impeccable", managed: false, source: null, sourceRel: null, loaded: "~/p/jobbing/.claude/settings.local.json", group: "Foreign hook", event: "Post tool use", eventName: "PostToolUse", matcher: "Edit|Write", registeredInSource: false, registeredHere: false, registeredInProject: true, scriptDeployed: true, inMatrix: false, deployment: "declared-foreign", deploymentLabel: "Deployed, declared foreign", blocks: null, doc: null, writes: [], writesCount: 0, writesKnown: false, state: "in sync", project: "/p/jobbing", projectName: "jobbing", to: "/projects/%2Fp%2Fjobbing", suggested: { label: "Open project", to: "/projects/%2Fp%2Fjobbing", tone: "plain" }, on: { global: false }, states: { global: "in sync" }, locked: { global: "Registered by jobbing in its own settings file; there is nothing to switch in the source." } });
  const hooks = {
    ...skills, kind: "hooks", label: "Hook", overrideScopes: [],
    options: [guardline, docsTree, agentFlow],
    counts: { total: 3, inSync: 0, drifted: 0, missing: 1, unmanaged: 1, off: 1, notChecked: 0 }, pending: 1,
    project: null, deployment: { "declared-not-deployed": 2, "deployed-not-declared": 1 },
  };
  const withProject = {
    ...hooks,
    options: [{ ...guardline, registeredInProject: false }, { ...docsTree, registeredInProject: false }, { ...agentFlow, registeredInProject: false }, impeccable],
    project: { project: "/p/jobbing", projectName: "jobbing", files: [{ file: ".claude/settings.json", path: "~/p/jobbing/.claude/settings.json", found: false, hooks: 0 }, { file: ".claude/settings.local.json", path: "~/p/jobbing/.claude/settings.local.json", found: true, hooks: 1 }], hooks: 1 },
    deployment: { "declared-not-deployed": 2, "deployed-not-declared": 1, "declared-foreign": 1 },
  };

  beforeEach(() => useUi.setState({ context: null }));

  it("lists every declared hook with its event, matcher, whether it blocks, where it is registered and what it writes", async () => {
    const { calls } = renderScreen(<HooksScreen />, { mock: { ...base, "config.inventory": hooks, "inspect.open": { done: true, ok: true, message: "Opened" } }, path: "/config/hooks", route: "/config/hooks" });
    const row = (await screen.findByRole("link", { name: "guardline-pre-tool-use" })).closest("tr")!;
    expect(calls.find((c) => c.cmd === "config.inventory")!.args).toEqual({ kind: "hooks" });
    expect(within(row).getByText("Declared, not deployed")).toBeInTheDocument();
    expect(within(row).getByText("Pre tool use")).toBeInTheDocument();
    expect(within(row).getByText("*")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "1 path" })).toHaveAttribute("href", "/config/item/hooks/guardline-pre-tool-use#writes");
    // docs/ has no file record in the core, so the page opens in the editor through inspect.open, under the source root.
    // The path itself is the button, as the shared Source draws it.
    await userEvent.click(within(row).getByRole("button", { name: "guardline-pre-tool-use.md" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.open")?.args).toEqual({ path: "~/agent-runtime-config/docs/hooks/guardline-pre-tool-use.md" }));
    for (const h of ["Blocks", "In hooks.json", "This Mac", "Script here", "Writes"]) expect(screen.getByRole("columnheader", { name: new RegExp(h.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")) })).toBeInTheDocument();
    // A hook declared with no matrix row is listed, with no switch to flip; a hook only this Mac registers says so.
    const tree = screen.getByRole("link", { name: "docs-tree-session-start" }).closest("tr")!;
    expect(within(tree).getAllByText("Not documented").length).toBe(2);
    expect(within(tree).getByRole("switch")).toBeDisabled();
    const flow = screen.getByRole("link", { name: "hook.js" }).closest("tr")!;
    expect(within(flow).getByText("Deployed, not declared")).toBeInTheDocument();
    expect(within(flow).getByText("2 events")).toBeInTheDocument();
    // The three sources, in one place.
    expect(screen.getByText("Where hooks are registered")).toBeInTheDocument();
    expect(screen.getByText("2 hooks declared")).toBeInTheDocument();
    expect(screen.getByText("1 hook registered")).toBeInTheDocument();
    expect(screen.getByText("No project is set in the header, so only the source and this Mac are read.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open file" })).toBeInTheDocument();
  });

  it("says on each hook whether it is skipped in a beads worker session, and never guesses for one with no script read", async () => {
    const save = hook({ id: "source-save-session-end", name: "source-save-session-end", event: "Session end", eventName: "SessionEnd", matcher: "", blocks: false, workerSkip: true, workerSkipAt: "hooks/source-save-session-end.sh:38", writes: [{ path: "<git dir>/source-save-session-end.flock", from: "docs/hooks/source-save-session-end.md" }], writesCount: 1, state: "missing", on: { global: true }, states: { global: "missing" }, suggested: { label: "Preview sync", to: "/config/sync", tone: "primary" } });
    const inv = { ...hooks, options: [{ ...guardline, workerSkip: false }, save, agentFlow] };
    renderScreen(<HooksScreen />, { mock: { ...base, "config.inventory": inv }, path: "/config/hooks", route: "/config/hooks" });
    const saveRow = (await screen.findByRole("link", { name: "source-save-session-end" })).closest("tr")!;
    expect(screen.getByRole("columnheader", { name: /Worker sessions/ })).toBeInTheDocument();
    const skipped = within(saveRow).getByText("Skipped");
    expect(skipped).toHaveAttribute("title", expect.stringContaining("BEADS_WORKER"));
    expect(skipped).toHaveAttribute("title", expect.stringContaining("hooks/source-save-session-end.sh:38"));
    const guardRow = screen.getByRole("link", { name: "guardline-pre-tool-use" }).closest("tr")!;
    expect(within(guardRow).getByText("Runs")).toBeInTheDocument();
    const flowRow = screen.getByRole("link", { name: "hook.js" }).closest("tr")!;
    expect(within(flowRow).getByText("Not checked")).toBeInTheDocument();
  });

  it("reads the current project's settings files and lists the hooks only it registers", async () => {
    useUi.setState({ context: { kind: "project", id: "/p/jobbing", name: "jobbing", projects: ["/p/jobbing"] } });
    const { calls } = renderScreen(<HooksScreen />, { mock: { ...base, "config.inventory": withProject }, path: "/config/hooks", route: "/config/hooks" });
    const row = (await screen.findByRole("link", { name: "impeccable" })).closest("tr")!;
    expect(calls.find((c) => c.cmd === "config.inventory")!.args).toEqual({ kind: "hooks", project: "/p/jobbing" });
    expect(within(row).getByText("Deployed, declared foreign")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "impeccable" })).toHaveAttribute("href", "/projects/%2Fp%2Fjobbing");
    expect(within(row).getByRole("button", { name: "Open project" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /^jobbing/ })).toBeInTheDocument();
    expect(screen.getByText("jobbing: .claude/settings.local.json")).toBeInTheDocument();
    expect(screen.getByText("No such file")).toBeInTheDocument();
  });

  it("narrows to one deployment state from the address", async () => {
    renderScreen(<HooksScreen />, { mock: { ...base, "config.inventory": hooks }, path: "/config/hooks?deployment=deployed-not-declared", route: "/config/hooks" });
    expect(await screen.findByRole("link", { name: "hook.js" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "guardline-pre-tool-use" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "2 declared, not deployed" }));
    expect(await screen.findByRole("link", { name: "guardline-pre-tool-use" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "hook.js" })).not.toBeInTheDocument();
  });

  it("shows what a hook writes on its record", async () => {
    const detail = {
      ...guardline, available: true, label: "Hook", description: "Checks each tool call.",
      fields: [{ field: "Kind", value: "Hook", source: "" }, { field: "Deployment", value: "Declared, not deployed", source: "hooks/hooks.json" }, { field: "Registered in ~/.claude/settings.json", value: false, source: "~/.claude/settings.json" }],
      diff: null, snippet: null, edit: null, deliveries: [], files: [], history: { total: 0, first: null, last: null, byDay: [], recent: [] },
    };
    renderScreen(<ItemScreen />, { mock: { ...base, "config.get": detail }, path: "/config/item/hooks/guardline-pre-tool-use", route: "/config/item/:kind/:id" });
    expect(await screen.findByText("What it writes: 1 path")).toBeInTheDocument();
    expect(screen.getByText("~/.local/state/guardline/denials.jsonl")).toBeInTheDocument();
    expect(screen.getByText("Declared, not deployed")).toHaveClass("text-warn");
    // A field whose source is a file on this Mac opens it; "false" reads as No.
    expect(screen.getByText("No")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "~/.claude/settings.json" })).toHaveAttribute("title", "Open ~/.claude/settings.json in the editor");
  });

  it("colours the Deployment field by its state id, the same as the list", async () => {
    const record = (deployment: string, label: string) => ({
      ...docsTree, available: true, label: "Hook", description: "", deployment, deploymentLabel: label,
      fields: [{ field: "Deployment", value: label, source: "hooks/hooks.json" }, { field: "Documented in", value: "docs/hooks/docs-tree.md", source: "docs/hooks/docs-tree.md" }],
      diff: null, snippet: null, edit: null, deliveries: [], files: [], history: { total: 0, first: null, last: null, byDay: [], recent: [] },
    });
    const { unmount } = renderScreen(<ItemScreen />, { mock: { ...base, "config.get": record("not-registered", "Not in hooks.json") }, path: "/config/item/hooks/docs-tree-session-start", route: "/config/item/:kind/:id" });
    // A problem state is never green.
    expect(await screen.findByText("Not in hooks.json")).toHaveClass("text-warn");
    // A docs page has no file record, so its source opens in the editor under the source root instead of reading as plain text.
    expect(await screen.findByRole("button", { name: "docs/hooks/docs-tree.md" })).toHaveAttribute("title", "Open ~/agent-runtime-config/docs/hooks/docs-tree.md in the editor");
    unmount();
    renderScreen(<ItemScreen />, { mock: { ...base, "config.get": record("declared-foreign", "Deployed, declared foreign") }, path: "/config/item/hooks/docs-tree-session-start", route: "/config/item/:kind/:id" });
    expect(await screen.findByText("Deployed, declared foreign")).toHaveClass("text-mute");
  });
});

describe("models", () => {
  const model = (over: Partial<Model>): Model => ({
    id: "anthropic/claude-fable-5-1", name: "Claude Fable 5.1", provider: "anthropic", modelId: "claude-fable-5-1", family: "fable", status: "current", contextWindow: 200000, maxOutput: 32000, inputPerMtok: 3, outputPerMtok: 15, free: null, efforts: "", lastVerified: "2026-12-01", description: "", usedBy: "reviewer, writer", usedByAgents: ["reviewer", "writer"], aliases: ["best"], source: "~/agent-runtime-config/models/anthropic.json", sourceRel: "models/anthropic.json", changed: null, state: "in sync", suggested: { label: "Edit", to: "/config/item/models/anthropic%2Fclaude-fable-5-1", tone: "plain" },
    ...over,
  });
  const models = { available: true, kind: "models", label: "Model", source: "~/agent-runtime-config/models/index.json", options: [model({}), model({ id: "openai/gpt-5", name: "GPT-5", provider: "openai", modelId: "gpt-5", usedByAgents: ["planner"], usedBy: "planner", aliases: [], inputPerMtok: null, outputPerMtok: null })], aliases: 1, aliasList: [{ alias: "best", models: ["anthropic/claude-fable-5-1"] }], pending: 0 };

  it("links each agent that uses a model and lists the aliases", async () => {
    renderScreen(<ModelsScreen />, { mock: { ...base, "config.inventory": models }, path: "/config/models", route: "/config/models" });
    expect(await screen.findByRole("link", { name: "planner" })).toHaveAttribute("href", "/config/item/agents/planner");
    expect(screen.getByRole("link", { name: "2 agents" })).toHaveAttribute("href", "/config/item/models/anthropic%2Fclaude-fable-5-1");
    expect(screen.getByText("1 aliases")).toBeInTheDocument();
    expect(screen.getByText("best")).toBeInTheDocument();
    // A missing price is the quiet dash, not a blank.
    const gpt = screen.getByRole("link", { name: "GPT-5" }).closest("tr")!;
    expect(within(gpt).getAllByText("–").length).toBeGreaterThan(0);
  });

  it("lists each agent that uses a model on its record, one link per agent", async () => {
    const detail = {
      available: true, kind: "models", id: "anthropic/claude-fable-5-1", name: "Claude Fable 5.1", label: "Model", state: "in sync", managed: true, description: "",
      fields: [{ field: "Kind", value: "Model", source: "" }, { field: "Provider", value: "anthropic", source: "models/anthropic.json" }],
      usedByAgents: [{ name: "reviewer", rel: "agents/reviewer.md" }, { name: "writer", rel: "agents/writer.md" }],
      diff: null, snippet: null, edit: null, deliveries: [], files: [], history: { total: 0, first: null, last: null, byDay: [], recent: [] }, source: "~/agent-runtime-config/models/anthropic.json", sourceRel: "models/anthropic.json",
    };
    renderScreen(<ItemScreen />, { mock: { ...base, "config.get": detail }, path: "/config/item/models/anthropic%2Fclaude-fable-5-1", route: "/config/item/:kind/:id" });
    expect(await screen.findByText("Used by 2 agents")).toBeInTheDocument();
    for (const a of ["reviewer", "writer"]) expect(screen.getByRole("link", { name: a })).toHaveAttribute("href", `/config/item/agents/${a}`);
    expect(screen.getByRole("link", { name: "agents/reviewer.md" })).toHaveAttribute("href", "/config/item/file/agents%2Freviewer.md");
    expect(screen.queryByText("reviewer, writer")).not.toBeInTheDocument();
  });
});

describe("datasets", () => {
  it("have unique ids in the domain's name, a name field each, and a list screen", () => {
    const ids = datasets.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of datasets) {
      expect(d.id.startsWith("config.")).toBe(true);
      expect(d.domain).toBe("config");
      expect(d.fields.some((f) => f.key === d.nameField), d.id).toBe(true);
      expect(d.listTo.startsWith("/")).toBe(true);
    }
  });

  it("pull their rows from answers shaped like the core's and lead to the record", () => {
    const by = Object.fromEntries(datasets.map((d) => [d.id, d]));
    const names = (rows: unknown[]) => (rows as Option[]).map((o) => o.name);
    expect(names(by["config.skills"].rows(skills))).toEqual(["handoff", "tdd", "stray"]);
    expect(by["config.skills"].detailTo!(skills.options[0] as unknown as Record<string, unknown>)).toBe("/config/item/skills/handoff");
    expect(by["config.skills"].tone!(skills.options[0] as unknown as Record<string, unknown>)).toBe("warn");
    expect(by["config.scopes"].rows(skills)).toHaveLength(3);
    expect(by["config.kinds"].rows(summary).map((k) => by["config.kinds"].detailTo!(k))).toEqual(["/config", "/config/rules"]);
    // Every kind the real config.summary counts has a screen.
    const everyKind = ["skills", "rules", "hooks", "mcp", "agents", "plugins", "runtimes", "commands", "agentfiles", "permissions", "models"].map((kind) => ({ kind, label: kind, total: 1, unmanaged: 0, pending: 0 }));
    for (const k of by["config.kinds"].rows({ ...summary, kinds: everyKind })) expect(by["config.kinds"].detailTo!(k), k.kind as string).toMatch(/^\/config/);
    // Only a file the core's file record serves gets a link; a docs page or a workbench file would dead-end.
    expect(by["config.uncommitted"].rows({ ...summary, uncommittedFiles: [{ status: "M", path: "rules/x.md" }, { status: "M", path: "docs/x.md" }, { status: "M", path: "workbench/control-plane/drift-policy.json" }] }).map((f) => by["config.uncommitted"].detailTo!(f))).toEqual(["/config/item/file/rules%2Fx.md", undefined, undefined]);
    // A tier has no file record of its own; it leads to the drift list narrowed to that tier.
    expect(by["config.driftPolicy"].detailTo!({ tier: "warn", minItems: 1, minAgeDays: 0 })).toBe("/drift?tier=warn");
    const list = { items: [{ id: "skills|handoff|global", name: "handoff", kind: "skills", state: "drifted", tier: "warn", scope: "global" }], summary: [{ id: "skills|drifted", kind: "skills", kindLabel: "Skill", state: "drifted", count: 1 }], byScope: [{ scope: "global", scopeName: "Global", total: 1, drifted: 1, missing: 0, unmanaged: 0 }], policy: [{ tier: "warn", minItems: 1, minAgeDays: 0 }] };
    expect((by["config.drift"].rows(list) as unknown as DriftItem[]).map((i) => by["config.drift"].detailTo!(i as unknown as Record<string, unknown>))).toEqual(["/drift/skills%7Chandoff%7Cglobal"]);
    expect(by["config.driftByKind"].rows(list).map((r) => by["config.driftByKind"].detailTo!(r))).toEqual(["/drift?kind=skills&state=drifted"]);
    expect(by["config.driftByScope"].rows(list).map((r) => by["config.driftByScope"].detailTo!(r))).toEqual(["/drift?scope=global"]);
    expect(by["config.driftPolicy"].rows(list)).toHaveLength(1);
    expect(by["config.hooks"].fields.map((f) => f.key)).toEqual(expect.arrayContaining(["event", "matcher", "blocks", "deploymentLabel", "registeredHere", "writesCount"]));
    for (const d of datasets) expect(d.rows({}), d.id).toEqual([]);
  });
});

describe("hook events dataset", () => {
  it("makes one row per event from the two lists hooks.status sends, registered first", async () => {
    const { hookEventRows } = await import("./datasets");
    const d = datasets.find((x) => x.id === "config.hookEvents")!;
    expect(d.cmd).toBe("hooks.status");
    const answer = { available: true, registeredEvents: ["SessionStart"], missingEvents: ["Stop", 7], otherForwarders: ["agent-flow"] };
    expect(hookEventRows(answer)).toEqual([
      { event: "SessionStart", registered: true },
      { event: "Stop", registered: false },
    ]);
    expect(d.rows(answer).map((r) => d.tone!(r))).toEqual([undefined, "warn"]);
    expect(d.rows({})).toEqual([]);
    expect(d.listTo).toBe("/agents");
    // The agents timeline narrowed to the event, the same link the agents screen's own event table gives.
    expect(d.detailTo!({ event: "PreToolUse", registered: false })).toBe("/agents?view=timeline&event=PreToolUse");
  });
});
