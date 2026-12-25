import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { fmt } from "@/components/bolt";
import { renderScreen } from "@/test/render";
import { kebab } from "./create";
import { ItemScreen, fileValue } from "./detail";
import { DriftDetailScreen, resolveAction } from "./drift";
import { HistorySection } from "./editor";
import { MatrixScreen } from "./matrix";
import { ModelsScreen } from "./models";
import { hasFileRecord } from "./shared";
import { SyncScreen } from "./sync";

// Regression tests for the configuration area's confirmed bugs (CFG-1 to CFG-14).

const noRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }) as DOMRect;

const history = { total: 0, first: null, last: null, byDay: [], recent: [] };
const summary = { available: true, sourceRoot: "~/arc", matrixFile: "", kinds: [], pending: 0, scopes: 0, checkouts: 0, branch: "main", uncommitted: 0, uncommittedFiles: [], engineAvailable: true, engine: "stratarc", engineFix: null };

describe("configuration fixes", () => {
  it("CFG-1: a settled drift item gives way to a settled state, not the old record", async () => {
    const item = {
      id: "skills|h|global", name: "handoffX", kind: "skills", kindLabel: "Skill", scope: "global", scopeName: "Global", project: null, projectName: null, state: "drifted", tier: "warn",
      since: "2026-12-22T10:00:00Z", ageDays: 2, differs: "1 of 2 files", detail: "", source: "~/arc/skills/h/SKILL.md", sourceRel: "skills/h/SKILL.md", loaded: "~/.claude/skills/h", managed: true,
      suggested: { label: "Compare", to: "/drift/x", tone: "primary" }, resolutions: [{ how: "keep-local", label: "Save to source", destructive: false, explains: "x" }],
      available: true, left: "a\n", right: "b\n", language: "markdown", note: null, files: [], history, optionTo: null, engineAvailable: true,
    };
    let settled = false;
    renderScreen(<DriftDetailScreen />, {
      mock: {
        // What the core answers for an id that is no longer drifting.
        "drift.get": () => (settled ? { available: false, settled: true, id: item.id, reason: "This item is no longer drifting.", fix: "It was settled.", resolutions: [] } : item),
        "drift.resolve": (a: { confirm?: boolean }) => (a.confirm ? ((settled = true), { done: true, ok: true, message: "Saved" }) : { preview: { effect: "e", command: "c", cwd: null, destructive: false } }),
      },
      path: "/drift/skills%7Ch%7Cglobal",
      route: "/drift/:id",
    });
    await screen.findByRole("heading", { name: "handoffX" });
    await userEvent.click(screen.getAllByRole("button", { name: "Save to source" })[0]);
    expect(await screen.findByText("This item is no longer drifting.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "handoffX" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save to source" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to Drift" })).toBeEnabled();
  });

  it("CFG-2: moving to another record does not show the previous one under the new address", async () => {
    const model = { available: true, kind: "models", id: "anthropic/opus", name: "Claude Opus Model", label: "Model", description: "m", state: "in sync", managed: true, fields: [{ field: "Kind", value: "Model", source: "" }], diff: null, snippet: null, edit: null, deliveries: [], files: [], history, source: null, sourceRel: null, usedByAgents: [{ name: "reviewer", rel: "agents/reviewer.md" }] };
    const never = new Promise(() => {});
    renderScreen(<ItemScreen />, { mock: { "config.summary": summary, "config.get": (a: { kind: string }) => (a.kind === "models" ? model : never) }, path: "/config/item/models/anthropic%2Fopus", route: "/config/item/:kind/:id" });
    expect(await screen.findByRole("heading", { name: "Claude Opus Model" })).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("link", { name: "reviewer" })[0]);
    expect(await screen.findByRole("link", { name: "Agent files" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Claude Opus Model" })).not.toBeInTheDocument();
  });

  it("CFG-3 and CFG-11: a word inside a dashed name is not a credential, and protected sources keep their record", () => {
    expect(hasFileRecord("skills/implementing-secret-scanning-with-tools/SKILL.md")).toBe(true);
    expect(hasFileRecord("hooks/private-repo-secret-pre-tool-use.sh")).toBe(true);
    expect(hasFileRecord("projects/roots/example/design/design-tokens.json")).toBe(true);
    expect(hasFileRecord("rules/secret-protection.md")).toBe(true);
    expect(hasFileRecord("skills/token-budget/SKILL.md")).toBe(true);
    for (const rel of ["skills/x/credentials.json", "skills/x/secrets.json", "skills/x/token.json", "skills/x/client_secret.json", "skills/x/app.secrets.json", "skills/secrets/SKILL.md", "hooks/settings.local.json", "hooks/auth.json"]) {
      expect(hasFileRecord(rel), rel).toBe(false);
    }
  });

  it("CFG-5: a take-source the core knows is refused is disabled with the reason", () => {
    const refused = resolveAction({ id: "x", name: "x" }, { how: "take-source", label: "Restore from source", destructive: true, explains: "", refused: "The last sync preview refused a full sync." }, true, true);
    expect(refused.disabled).toBe(true);
    expect(refused.reason).toContain("refused a full sync");
    const fine = resolveAction({ id: "x", name: "x" }, { how: "take-source", label: "Restore from source", destructive: true, explains: "", refused: null }, true, true);
    expect(fine.disabled).toBe(false);
    const keep = resolveAction({ id: "x", name: "x" }, { how: "keep-local", label: "Save to source", destructive: true, explains: "", refused: "ignored" }, false, true);
    expect(keep.disabled).toBe(false);
  });

  it("CFG-6: a cut collision list says it is cut", async () => {
    const preview = {
      available: true, targets: [], changes: 0, notes: [], collisions: 658, collisionLines: ["projects: note: collision ~/p/a/.claude/skills/x/SKILL.md: project file kept"], collisionLinesTruncated: true,
      omittedActions: 0, fingerprint: "f", command: "stratarc diff", runCommand: "stratarc sync --verify", cwd: "~/arc", seconds: 1, canRun: false, blockedReason: "658 files collide.", generatedAt: "2026-12-24T10:00:00Z",
    };
    renderScreen(<SyncScreen />, { mock: { "config.summary": summary, "config.syncPreview": preview }, path: "/config/sync", route: "/config/sync" });
    expect(await screen.findByText("First 1 of 658 collisions")).toBeInTheDocument();
  });

  it("CFG-7: a bare verified date is the local day it names", async () => {
    const m = { id: "a/b", name: "B", provider: "a", modelId: "b", family: "", status: "active", contextWindow: 1, maxOutput: 1, inputPerMtok: 1, outputPerMtok: 1, free: false, efforts: "", lastVerified: "2026-09-25", description: "", usedBy: "", usedByAgents: [], aliases: [], source: "~/arc/models/a.json", sourceRel: "models/a.json", changed: null, state: "in sync", suggested: { label: "Edit", to: "/config/item/models/a%2Fb", tone: "plain" } };
    renderScreen(<ModelsScreen />, { mock: { "config.summary": summary, "config.inventory": { available: true, source: "~/arc/models/index.json", options: [m], aliases: 0, aliasList: [] } }, path: "/config/models", route: "/config/models" });
    await screen.findByRole("link", { name: "B" });
    const local = new Date(2026, 8, 25).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    expect(screen.getByText(local)).toBeInTheDocument();
  });

  it("CFG-9: a bar's rows are the commits of that local day", async () => {
    // Late in the evening, local time, on the 21st: the same instant is the 22nd in UTC.
    const late = new Date(2026, 10, 21, 21, 58).toISOString();
    const day = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const h = { total: 1, first: late, last: late, byDay: [{ day: "2026-11-21", commits: 1 }], recent: [{ hash: "fee6723", at: late, author: "a", subject: "late change" }] };
    expect(day(late)).toBe("2026-11-21");
    renderScreen(<HistorySection history={h} of="x" />, { path: "/x?day=2026-11-21", route: "/x" });
    expect(await screen.findByText("late change")).toBeInTheDocument();
    renderScreen(<HistorySection history={h} of="y" />, { path: "/y?day=2026-11-22", route: "/y" });
    // Only the first screen lists it: the 22nd has no commit on this Mac's calendar.
    await waitFor(() => expect(screen.getAllByText("late change")).toHaveLength(1));
  });

  it("CFG-12: a source file's size and time are in the page's words", () => {
    expect(fileValue("Size", 12461)).toBe(fmt.bytes(12461));
    expect(fileValue("Size", null)).toBe("File is missing");
    expect(fileValue("Changed", "2026-12-01T18:00:34Z")).toBe(`${fmt.dateTime("2026-12-01T18:00:34Z")} (${fmt.ago("2026-12-01T18:00:34Z")})`);
    expect(fileValue("Changed", null)).toBe("File is missing");
    expect(fileValue("Path", "~/arc/permissions.json")).toBe("~/arc/permissions.json");
  });

  it("CFG-13: the matrix title counts the rows it heads", async () => {
    const opt = (id: string, managed: boolean) => ({
      id, name: id, kind: "skills", group: "", description: "", source: managed ? `~/arc/skills/${id}/SKILL.md` : null, sourceRel: managed ? `skills/${id}/SKILL.md` : null, loaded: null, detail: "", managed, locked: {}, details: {},
      deliveredTo: 1, pending: 0, changed: null, added: null, files: 1, state: managed ? "in sync" : "loaded", suggested: { label: "Edit", to: `/config/item/skills/${id}`, tone: "plain" }, on: { global: true }, states: { global: "in sync" },
    });
    const inv = { available: true, kind: "skills", label: "Skill", sourceRoot: "~/arc", matrixFile: "", scopes: [{ id: "global", name: "Global", status: "active", project: null, hasCheckout: true }], overrideScopes: [], options: [opt("a", true), opt("b", true), opt("c", false)], counts: { total: 3 } };
    renderScreen(<MatrixScreen kind="skills" />, { mock: { "config.summary": summary, "config.inventory": inv }, path: "/config", route: "/config" });
    expect(await screen.findByText("3 Skills, 1 not in source")).toBeInTheDocument();
  });

  it("CFG-14: a cut name never ends in a dash, and accents are kept as letters", () => {
    const long = kebab(`${"a".repeat(63)} b`);
    expect(long).toBe("a".repeat(63));
    expect(long.endsWith("-")).toBe(false);
    expect(kebab("Café notes")).toBe("cafe-notes");
    expect(kebab("🎉")).toBe("");
    expect(kebab("  Hello, World!  ")).toBe("hello-world");
  });
});
