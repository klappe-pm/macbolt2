import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderScreen } from "@/test/render";
import { AgentFilesScreen } from "./agent-files";
import { ItemScreen } from "./detail";
import { DriftDetailScreen, DriftScreen } from "./drift";
import { routes } from "./index";
import { MatrixScreen } from "./matrix";
import { PermissionsScreen } from "./permissions";
import { SyncScreen } from "./sync";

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
    expect(screen.getByRole("columnheader", { name: /jobbing/ })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /verdict/ })).not.toBeInTheDocument();
    expect(screen.getByText("1 skill deliveries not synced yet")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all 2 projects" }));
    expect(screen.getByRole("columnheader", { name: /verdict/ })).toBeInTheDocument();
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

  it("asks config.get for the right option", async () => {
    const { calls } = renderScreen(<ItemScreen />, { mock: { ...base, "config.get": detail }, path: "/config/item/models/anthropic%2Fclaude-fable-5-1", route: "/config/item/:kind/:id" });
    await waitFor(() => expect(calls.some((c) => c.cmd === "config.get")).toBe(true));
    expect(calls.find((c) => c.cmd === "config.get")!.args).toEqual({ kind: "models", id: "anthropic/claude-fable-5-1" });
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
    expect(screen.getByText("1 permission rules not synced yet")).toBeInTheDocument();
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
    expect(screen.getByText("pipx install stratarc")).toBeInTheDocument();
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
