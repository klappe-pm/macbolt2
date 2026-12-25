import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderScreen } from "@/test/render";
import { StoreItemScreen, StoreScreen } from "./store";
import { allAnswered, mergeRelated } from "./rules-manager";
import type { RelatedAnswer, RelatedItem } from "./store-types";

// CodeMirror measures text with ranges; jsdom has none of this.
const noRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }) as DOMRect;

// Invented rules in the shapes of crates/bolt-core/src/domains/configstore/rule_edit.rs and related.rs.
const rules = {
  available: true,
  exists: true,
  kind: "rules",
  total: 3,
  items: [
    { id: 31, scope: "global", key: "alpha-guard", title: "Alpha Guard", area: "alpha", tier: "global", path: "alpha/RULES.md", anchor: "alpha-guard", source: null },
    { id: 32, scope: "global", key: "beta-style", title: "Beta Style", area: "beta", tier: "common", path: "beta/RULES.md", anchor: "beta-style", source: null },
    { id: 33, scope: "global", key: "alpha-local", title: "Alpha Local", area: "alpha", tier: "project", projects_json: '["demo-project"]', path: "alpha/RULES.md", anchor: "alpha-local", source: null },
  ],
};

const localItem = {
  available: true,
  kind: "rules",
  item: { id: 33, scope: "global", key: "alpha-local", title: "Alpha Local", area: "alpha", tier: "project", projects_json: '["demo-project"]', anchor: "alpha-local" },
  value: { id: "alpha-local", overrides: [] },
  extra: null,
  source: null,
  revisions: [],
  rule: {
    body: "## Alpha Local\n\nTier: project. It reaches the projects demo-project.\n\nInvented local text.\n",
    sources: [],
    parts: { tierLine: "Tier: project. It reaches the projects demo-project.", text: "Invented local text.\n" },
    overrides: [],
    overriddenBy: [],
    edited: null,
  },
};

const conflict: RelatedItem = { id: "beta-style", title: "Beta Style", area: "beta", tier: "common", rowId: 32, relation: "conflict", reason: "Invented: they disagree.", confidence: 0.8, from: "llm" };
const sameArea: RelatedItem = { id: "alpha-guard", title: "Alpha Guard", area: "alpha", tier: "global", rowId: 31, relation: "overlap", reason: "The same area (alpha).", confidence: 0.2, from: "precheck" };

describe("rules manager", () => {
  it("needs an answer to each conflict the semantic check found, and merges the two checks", () => {
    const a: RelatedAnswer = { precheck: [sameArea, { ...conflict, from: "precheck", relation: "overlap" }], excluded: [], llm: { state: "ok", message: "", items: [conflict], dropped: 0 } };
    const items = mergeRelated(a);
    expect(items.map((i) => `${i.id}:${i.from}`)).toEqual(["beta-style:llm", "alpha-guard:precheck"]);
    expect(allAnswered(items, {})).toBe(false);
    expect(allAnswered(items, { "beta-style": "edit" })).toBe(false);
    expect(allAnswered(items, { "beta-style": "keep" })).toBe(true);
    // A pre-check item never blocks a save.
    expect(allAnswered([sameArea], {})).toBe(true);
  });

  it("edits a project rule: the override needs a rule, the check runs first, and a conflict is answered before saving", async () => {
    let saved: Record<string, unknown> | null = null;
    const { calls } = renderScreen(<StoreItemScreen />, {
      mock: (cmd, args) => {
        if (cmd === "configstore.item") return localItem;
        if (cmd === "configstore.items") return rules;
        if (cmd === "configstore.rules.related")
          return args.confirm
            ? { done: true, ok: true, message: "Checked.", checkId: "chk-1", precheck: [sameArea], excluded: [], sent: 2, llm: { state: "ok", message: "", items: [conflict], dropped: 1 } }
            : { preview: { effect: "Sends this rule to the Claude Code CLI.", command: "claude -p", cwd: null, destructive: false }, precheck: [sameArea], excluded: [] };
        if (cmd === "configstore.rules.save") {
          if (!args.confirm) return { preview: { effect: "Saves alpha-local. While its override is on, these stop applying: Alpha Guard (global) for demo-project.", command: "configstore.rules.save alpha-local", cwd: null, destructive: true }, stopsApplying: [] };
          saved = args;
          return { done: true, ok: true, message: "Saved alpha-local.", id: "alpha-local", rowId: 33 };
        }
        return {};
      },
      path: "/config/store/rules/33",
      route: "/config/store/:kind/:id",
    });
    expect(await screen.findByText("Overrides: 0")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText("Edit alpha-local")).toBeInTheDocument();
    // The setting is off by default; on, it needs a rule selected.
    const toggle = within(sheet).getByRole("switch", { name: "Overrides a global rule" });
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    expect(await within(sheet).findByText(/select at least one global or common rule/)).toBeInTheDocument();
    const go = within(sheet).getByRole("button", { name: "Check related rules, then save" });
    expect(go).toBeDisabled();
    // Only global and common rules are offered.
    const picker = within(sheet).getByRole("group", { name: "Rules to override" });
    expect(within(picker).queryByText("Alpha Local")).not.toBeInTheDocument();
    await userEvent.click(within(picker).getByRole("checkbox", { name: /Alpha Guard/ }));
    // Each override says why.
    expect(go).toBeDisabled();
    await userEvent.type(within(picker).getByRole("textbox", { name: "Why it overrides alpha-guard" }), "Invented reason");
    expect(go).toBeEnabled();
    expect(within(sheet).getByText(/sends this rule, and the ids, titles, areas, tiers and text of the other rules .* to the Claude Code CLI/)).toBeInTheDocument();
    expect(within(sheet).getByText(/reads no user, project or local settings file, so your hooks, permissions and plugins do not load/)).toBeInTheDocument();
    await userEvent.click(go);
    const related = await within(sheet).findByRole("list", { name: "Related rules" });
    expect(within(related).getByText("Conflicts")).toBeInTheDocument();
    expect(within(related).getByText("needs an answer")).toBeInTheDocument();
    expect(within(related).getByText(/pre-check/)).toBeInTheDocument();
    const checkArgs = calls.find((c) => c.cmd === "configstore.rules.related" && c.args.confirm)!.args.rule as { overrides: { rule: string; override: boolean }[] };
    expect(checkArgs.overrides).toEqual([{ rule: "alpha-guard", override: true, reason: "Invented reason" }]);
    const save = within(sheet).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await userEvent.click(within(within(related).getByRole("group", { name: "Answer for beta-style" })).getByRole("button", { name: "Keep both" }));
    expect(save).toBeEnabled();
    await userEvent.click(save);
    // Saving with an override on is confirmed first, with the rules that stop applying.
    expect(await screen.findByText(/these stop applying: Alpha Guard \(global\) for demo-project/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save alpha-local" }));
    await waitFor(() => expect(saved).not.toBeNull());
    const rule = (saved as unknown as { rule: { id: string; tier: string; projects: string[]; body: string; overrides: unknown[] }; answers: unknown[] });
    expect(rule.rule.id).toBe("alpha-local");
    expect(rule.rule.projects).toEqual(["demo-project"]);
    expect(rule.rule.body).toBe("Invented local text.\n");
    expect(rule.rule.overrides).toEqual([{ rule: "alpha-guard", override: true, reason: "Invented reason" }]);
    expect(rule.answers).toEqual([{ id: "beta-style", relation: "conflict", from: "llm", answer: "keep" }]);
    expect((saved as unknown as { checkId: string; checkSkipped?: boolean }).checkId).toBe("chk-1");
    expect((saved as unknown as { checkSkipped?: boolean }).checkSkipped).toBeUndefined();
  });

  it("answers Override it and then Keep both: the override it added goes, one saved off is off again, and the reason is typed, not taken from the check", async () => {
    let saved: Record<string, unknown> | null = null;
    const offItem = { ...localItem, value: { id: "alpha-local", overrides: [{ rule: "beta-style", override: false, reason: "Invented off." }] } };
    const guardConflict: RelatedItem = { id: "alpha-guard", title: "Alpha Guard", area: "alpha", tier: "global", rowId: 31, relation: "conflict", reason: "Invented model reason.", confidence: 0.7, from: "llm" };
    const styleNeeds: RelatedItem = { ...conflict, relation: "needs-override" };
    renderScreen(<StoreItemScreen />, {
      mock: (cmd, args) => {
        if (cmd === "configstore.item") return offItem;
        if (cmd === "configstore.items") return rules;
        if (cmd === "configstore.rules.related")
          return args.confirm
            ? { done: true, ok: true, checkId: "chk-2", precheck: [], excluded: [], sent: 2, llm: { state: "ok", message: "", items: [guardConflict, styleNeeds], dropped: 0 } }
            : { preview: { effect: "x", command: "claude -p", cwd: null, destructive: false }, precheck: [], excluded: [] };
        if (cmd === "configstore.rules.save") {
          if (!args.confirm) return { preview: { effect: "Saves alpha-local.", command: "configstore.rules.save alpha-local", cwd: null, destructive: true }, stopsApplying: [] };
          saved = args;
          return { done: true, ok: true, message: "Saved.", id: "alpha-local", rowId: 33 };
        }
        return {};
      },
      path: "/config/store/rules/33",
      route: "/config/store/:kind/:id",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const sheet = await screen.findByRole("dialog");
    const toggle = within(sheet).getByRole("switch", { name: "Overrides a global rule" });
    expect(toggle).not.toBeChecked();
    await userEvent.click(within(sheet).getByRole("button", { name: "Check related rules, then save" }));
    const related = await within(sheet).findByRole("list", { name: "Related rules" });
    const answer = (id: string, name: string) => userEvent.click(within(within(related).getByRole("group", { name: `Answer for ${id}` })).getByRole("button", { name }));
    const save = within(sheet).getByRole("button", { name: "Save" });

    // Override it: the rule is selected with the switch on, and its reason is empty, the check's words only a placeholder.
    await answer("alpha-guard", "Override it");
    expect(toggle).toBeChecked();
    const picker = within(sheet).getByRole("group", { name: "Rules to override" });
    expect(within(picker).getByRole("checkbox", { name: /Alpha Guard/ })).toBeChecked();
    const why = within(picker).getByRole("textbox", { name: "Why it overrides alpha-guard" });
    expect(why).toHaveValue("");
    expect(why.getAttribute("placeholder")).toContain("Invented model reason.");
    expect(within(sheet).getByText("Say why for each rule selected to override.")).toBeInTheDocument();
    // Unselecting it in the picker takes the "override" answer back too.
    await userEvent.click(within(picker).getByRole("checkbox", { name: /Alpha Guard/ }));
    expect(within(within(related).getByRole("group", { name: "Answer for alpha-guard" })).getByRole("button", { name: "Override it" })).toHaveAttribute("aria-pressed", "false");
    expect(within(related).getAllByText("needs an answer").length).toBe(2);
    await answer("alpha-guard", "Override it");
    // Keep both instead: the override that Override it added is gone, and the switch is off as it was.
    await answer("alpha-guard", "Keep both");
    expect(toggle).not.toBeChecked();
    expect(within(sheet).getByText("Named but not overriding: beta-style.")).toBeInTheDocument();
    // An entry saved off: Override it turns it on, Keep both turns it off again.
    await answer("beta-style", "Override it");
    expect(toggle).toBeChecked();
    expect(within(within(sheet).getByRole("group", { name: "Rules to override" })).getByRole("checkbox", { name: /Beta Style/ })).toBeChecked();
    await answer("beta-style", "Keep both");
    expect(toggle).not.toBeChecked();
    expect(within(sheet).getByText("Named but not overriding: beta-style.")).toBeInTheDocument();
    // The check is still current through all of that.
    expect(within(sheet).queryByText(/changed since the check/)).not.toBeInTheDocument();

    await answer("alpha-guard", "Override it");
    expect(save).toBeDisabled();
    await userEvent.type(within(sheet).getByRole("textbox", { name: "Why it overrides alpha-guard" }), "Typed by the person");
    expect(save).toBeEnabled();
    // Answering another rule back and forth keeps the reason typed.
    await answer("beta-style", "Override it");
    await answer("beta-style", "Keep both");
    expect(within(sheet).getByRole("textbox", { name: "Why it overrides alpha-guard" })).toHaveValue("Typed by the person");
    expect(within(within(sheet).getByRole("group", { name: "Rules to override" })).getByRole("checkbox", { name: /Beta Style/ })).not.toBeChecked();
    await userEvent.click(save);
    await userEvent.click(await screen.findByRole("button", { name: "Save alpha-local" }));
    await waitFor(() => expect(saved).not.toBeNull());
    const args = saved as unknown as { rule: { overrides: unknown[] }; answers: unknown[]; checkId: string };
    expect(args.rule.overrides).toEqual([
      { rule: "beta-style", override: false, reason: "Invented off." },
      { rule: "alpha-guard", override: true, reason: "Typed by the person" },
    ]);
    expect(args.answers).toEqual([
      { id: "alpha-guard", relation: "conflict", from: "llm", answer: "override" },
      { id: "beta-style", relation: "needs-override", from: "llm", answer: "keep" },
    ]);
    expect(args.checkId).toBe("chk-2");
  });

  it("holds the save back when the semantic check did not finish", async () => {
    renderScreen(<StoreItemScreen />, {
      mock: (cmd, args) => {
        if (cmd === "configstore.item") return localItem;
        if (cmd === "configstore.items") return rules;
        if (cmd === "configstore.rules.related")
          return args.confirm
            ? { done: true, ok: true, checkId: "chk-4", precheck: [], excluded: [], llm: { state: "invalid", message: "Unreadable.", items: [], dropped: 0 } }
            : { preview: { effect: "x", command: "claude -p", cwd: null, destructive: false }, precheck: [], excluded: [] };
        return {};
      },
      path: "/config/store/rules/33",
      route: "/config/store/:kind/:id",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const sheet = await screen.findByRole("dialog");
    await userEvent.click(within(sheet).getByRole("button", { name: "Check related rules, then save" }));
    expect(await within(sheet).findByText(/did not finish: check again/)).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("keeps an override saved off as off when the rule is edited with another override on", async () => {
    let checked: { overrides: { rule: string; override: boolean }[] } | null = null;
    const mixed = { ...localItem, value: { id: "alpha-local", overrides: [{ rule: "alpha-guard", override: true, reason: "Invented on." }, { rule: "beta-style", override: false, reason: "Invented off." }] } };
    renderScreen(<StoreItemScreen />, {
      mock: (cmd, args) => {
        if (cmd === "configstore.item") return mixed;
        if (cmd === "configstore.items") return rules;
        if (cmd === "configstore.rules.related") {
          if (args.confirm) checked = args.rule as typeof checked;
          return args.confirm
            ? { done: true, ok: true, precheck: [], excluded: [], llm: { state: "ok", message: "", items: [], dropped: 0 } }
            : { preview: { effect: "x", command: "claude -p", cwd: null, destructive: false }, precheck: [], excluded: [] };
        }
        return {};
      },
      path: "/config/store/rules/33",
      route: "/config/store/:kind/:id",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("switch", { name: "Overrides a global rule" })).toBeChecked();
    const picker = within(sheet).getByRole("group", { name: "Rules to override" });
    expect(within(picker).getByRole("checkbox", { name: /Alpha Guard/ })).toBeChecked();
    expect(within(picker).getByRole("checkbox", { name: /Beta Style/ })).not.toBeChecked();
    await userEvent.click(within(sheet).getByRole("button", { name: "Check related rules, then save" }));
    await waitFor(() => expect(checked).not.toBeNull());
    expect(checked!.overrides.map((o) => `${o.rule}:${o.override}`)).toEqual(["alpha-guard:true", "beta-style:false"]);
  });

  it("says when only the pre-check ran, and does not hold the save back for it, saying it was skipped", async () => {
    let saved: Record<string, unknown> | null = null;
    renderScreen(<StoreItemScreen />, {
      mock: (cmd, args) => {
        if (cmd === "configstore.item") return localItem;
        if (cmd === "configstore.items") return rules;
        if (cmd === "configstore.rules.save") {
          if (!args.confirm) return { preview: { effect: "Saves alpha-local.", command: "configstore.rules.save alpha-local", cwd: null, destructive: true }, stopsApplying: [] };
          saved = args;
          return { done: true, ok: true, message: "Saved.", id: "alpha-local", rowId: 33 };
        }
        if (cmd === "configstore.rules.related")
          return args.confirm
            ? { done: true, ok: true, checkId: "chk-3", precheck: [sameArea], excluded: [], llm: { state: "missing", message: "The Claude Code CLI was not found on this Mac.", items: [], dropped: 0 } }
            : { preview: { effect: "x", command: "claude -p", cwd: null, destructive: false }, precheck: [sameArea], excluded: [] };
        return {};
      },
      path: "/config/store/rules/33",
      route: "/config/store/:kind/:id",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const sheet = await screen.findByRole("dialog");
    await userEvent.click(within(sheet).getByRole("button", { name: "Check related rules, then save" }));
    expect(await within(sheet).findByText(/only the pre-check ran/)).toBeInTheDocument();
    expect(within(sheet).getByText("Alpha Guard")).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Save" })).toBeEnabled();
    await userEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await userEvent.click(await screen.findByRole("button", { name: "Save alpha-local" }));
    await waitFor(() => expect(saved).not.toBeNull());
    const args = saved as unknown as { checkId: string; checkSkipped: boolean; reason: string };
    expect([args.checkId, args.checkSkipped]).toEqual(["chk-3", true]);
    expect(args.reason).toMatch(/not on this Mac/);
  });

  it("shows a rule's overrides with the projects each applies to, and who overrides a global rule", async () => {
    const withOverride = {
      ...localItem,
      rule: {
        ...localItem.rule,
        overrides: [{ rule: "alpha-guard", override: true, reason: "Invented reason.", setAt: "2026-12-20T10:00:00Z", target: { id: "alpha-guard", title: "Alpha Guard", area: "alpha", tier: "global", rowId: 31 }, projects: ["demo-project"], state: "active" }],
        edited: { at: "2026-12-20T10:00:00Z", actor: "macbolt" },
      },
    };
    renderScreen(<StoreItemScreen />, { mock: { "configstore.item": withOverride, "configstore.items": rules }, path: "/config/store/rules/33", route: "/config/store/:kind/:id" });
    expect(await screen.findByText("Overrides: 1")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Alpha Guard" })).toHaveAttribute("href", "/config/store/rules/31");
    expect(screen.getByText("demo-project")).toBeInTheDocument();
    expect(screen.getByText(/not exported yet/)).toBeInTheDocument();
  });

  it("lists the effective rules of a project and the overridden ones with the rule that overrides them, and offers a new rule and the export", async () => {
    const status = { available: true, exists: true, path: "~/store.sqlite3", ruleTextOwner: "rules", tree: { path: "~/example-config", branch: "main", head: "a1b2c3d", dirty: 0 }, counts: { rules: 3 }, rules: { available: true, via: "env", path: "~/example/rules" } };
    const { calls } = renderScreen(<StoreScreen />, {
      mock: (cmd, args) => {
        if (cmd === "configstore.status") return status;
        if (cmd === "configstore.parityLast") return { available: true, run: null, differences: [], summary: [] };
        if (cmd === "configstore.items") return rules;
        if (cmd === "configstore.rules.effective")
          return args.project
            ? {
                available: true,
                project: args.project,
                projects: ["demo-project"],
                effective: [{ id: "alpha-local", title: "Alpha Local", area: "alpha", tier: "project", rowId: 33, via: "project: names this project" }],
                overridden: [{ id: "alpha-guard", title: "Alpha Guard", area: "alpha", tier: "global", rowId: 31, by: [{ id: "demo-override", title: "Demo Override", rowId: 34, reason: "Invented.", setAt: null }] }],
                notes: [],
              }
            : { available: true, projects: ["demo-project"] };
        if (cmd === "config.summary") return { available: true, kinds: [] };
        return {};
      },
      path: "/config/store",
      route: "/config/store",
    });
    expect(await screen.findByText("Effective rules by project")).toBeInTheDocument();
    expect(await screen.findByText("Overridden for demo-project")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Demo Override" })).toHaveAttribute("href", "/config/store/rules/34");
    expect(calls.some((c) => c.cmd === "configstore.rules.effective" && c.args.project === "demo-project")).toBe(true);
    expect(screen.getByRole("button", { name: "New project rule" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Export edited rules" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "New project rule" }));
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText("New project rule")).toBeInTheDocument();
    expect(within(sheet).getByRole("switch", { name: "Overrides a global rule" })).not.toBeChecked();
    // A new rule cannot take the id of one that exists.
    await userEvent.type(within(sheet).getByRole("textbox", { name: "Id" }), "alpha-guard");
    expect(await within(sheet).findByText(/alpha-guard is already a rule/)).toBeInTheDocument();
  });
});
