import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderScreen } from "@/test/render";
import { datasets, routes } from "./index";
import { parityRows } from "./datasets";
import { STORE_NOTE, StoreDiffScreen, StoreItemScreen, StoreScreen } from "./store";

// CodeMirror measures text with ranges; jsdom has none of this.
const noRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }) as DOMRect;

// Invented answers in the shapes of crates/bolt-core/src/domains/configstore.rs. Nothing here comes from a real configuration.
const summary = { available: true, sourceRoot: "~/example-config", kinds: [], pending: 0, uncommitted: 0, uncommittedFiles: [], engineAvailable: true };
const status = {
  available: true,
  exists: true,
  path: "~/Library/Application Support/MacBolt/config-store/store.sqlite3",
  schemaVersion: "1",
  ruleTextOwner: "tree",
  tree: { path: "~/example-config", branch: "main", head: "a1b2c3d4e5f6", dirty: 0 },
  lastImport: { id: 2, at: "2026-12-20T10:00:00Z", sourceHead: "a1b2c3d4e5f6", dirty: 0 },
  counts: { permission_entries: 3, hooks: 1, models: 0 },
  flaggedCredentials: 1,
  withheld: 1,
  unmapped: [{ location: "docs/", count: 2, reason: "not runtime configuration" }],
  treeMoved: false,
  parity: { id: "20261220-100000-0", at: "2026-12-20T10:05:00Z", importId: 2, clean: false, totals: null },
};
const parity = {
  available: true,
  exists: true,
  run: "20261220-100000-0",
  at: "2026-12-20T10:05:00Z",
  clean: false,
  treeMoved: { moved: true, headChanged: false, dirtyChanged: true, files: 1 },
  totals: { frame: { same: 10, changed: 1, withheld: 1 }, rows: { same: 9, changed: 1, format: 1 } },
  summary: [],
  differences: [
    { mode: "rows", scope: "global", runtime: null, kind: "permissions", path: "permissions.json", pointer: "/allow/2", class: "changed", detail: "A value differs." },
    { mode: "frame", scope: "demo-project", runtime: "alpha", kind: "hooks", path: "hooks/example-hook.sh", pointer: null, class: "text-moved", detail: "The text changed where it lives since the import." },
  ],
};
const entries = {
  available: true,
  exists: true,
  kind: "permission_entries",
  total: 3,
  items: [
    { id: 11, scope: "global", key: "allow:0", list: "allow", entry: "Read(./example/**)", pointer: "/allow/0", updated_at: "2026-12-20T10:00:00Z", source: { origin: "tree", path: "permissions.json" } },
    { id: 12, scope: "global", key: "deny:0", list: "deny", entry: "Read(./invented/**)", pointer: "/deny/0", updated_at: "2026-12-20T10:00:00Z", source: { origin: "tree", path: "permissions.json" } },
  ],
};
const hooks = { available: true, exists: true, kind: "hooks", total: 1, items: [{ id: 21, scope: "global", key: "example-hook", name: "example-hook", source: { origin: "tree", path: "hooks/example-hook.sh" } }] };

const mock = (cmd: string, args: Record<string, unknown>) => {
  if (cmd === "config.summary") return summary;
  if (cmd === "configstore.status") return status;
  if (cmd === "configstore.parityLast") return parity;
  if (cmd === "configstore.items") return args.kind === "hooks" ? hooks : entries;
  return {};
};

describe("configuration store", () => {
  it("says the tree still delivers, shows the status, and lists the parity differences", async () => {
    renderScreen(<StoreScreen />, { mock, path: "/config/store", route: "/config/store" });
    expect(await screen.findByText(STORE_NOTE)).toBeInTheDocument();
    expect(await screen.findByText("Source tree")).toBeInTheDocument();
    expect(screen.getByText("Rows by kind")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Store" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Import from the source tree" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Check parity" })).toBeEnabled();
    const link = await screen.findByRole("link", { name: "permissions.json" });
    expect(link.getAttribute("href")).toBe("/config/store/diff?run=20261220-100000-0&mode=rows&path=permissions.json");
    expect(screen.getByText("Text moved")).toBeInTheDocument();
    expect(screen.getByText("Parity: 2 differences")).toBeInTheDocument();
  });

  it("lists one kind's rows and switches kind from the chips", async () => {
    const { calls } = renderScreen(<StoreScreen />, { mock, path: "/config/store?kind=permission_entries", route: "/config/store" });
    expect(await screen.findByRole("link", { name: "allow:0" })).toHaveAttribute("href", "/config/store/permission_entries/11");
    const chips = screen.getByRole("group", { name: "Kind" });
    // A kind that holds no rows has no chip.
    expect(within(chips).queryByRole("button", { name: /Models/ })).not.toBeInTheDocument();
    await userEvent.click(within(chips).getByRole("button", { name: /Hooks/ }));
    expect(await screen.findByRole("link", { name: "example-hook" })).toHaveAttribute("href", "/config/store/hooks/21");
    expect(calls.some((c) => c.cmd === "configstore.items" && c.args.kind === "hooks")).toBe(true);
  });

  it("offers the import before anything is imported, and runs it through the core's guard", async () => {
    const preview = { preview: { effect: "Reads 3 files.", command: "configstore.import", cwd: "~/example-config", destructive: false }, plan: {} };
    const { calls } = renderScreen(<StoreScreen />, {
      mock: (cmd, args) => {
        if (cmd === "configstore.status") return { available: true, exists: false, path: status.path, tree: status.tree };
        if (cmd === "configstore.import") return args.confirm ? { done: true, ok: true, message: "Imported." } : preview;
        return mock(cmd, args);
      },
      path: "/config/store",
      route: "/config/store",
    });
    expect(await screen.findByText("Nothing has been imported yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check parity" })).toBeDisabled();
    expect(calls.some((c) => c.cmd === "configstore.parityLast")).toBe(false);
    await userEvent.click(screen.getAllByRole("button", { name: "Import from the source tree" })[0]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "configstore.import" && c.args.confirm === true)).toBe(true));
  });

  it("shows one row with its fields, its file and its revisions", async () => {
    const item = {
      available: true,
      kind: "permission_entries",
      item: { id: 11, scope: "global", key: "allow:0", list: "allow", entry: "Read(./example/**)", pointer: "/allow/0", sha256: "0123456789abcdef0123", imported_at: "2026-12-20T10:00:00Z" },
      value: "Read(./example/**)",
      extra: null,
      source: { origin: "tree", path: "permissions.json", sha256: "fedcba9876543210fedc", withheld: false, kind: "permissions", format: "json" },
      revisions: [{ id: 1, at: "2026-12-20T10:00:00Z", actor: "import", importId: 1, table: "permission_entries", scope: "global", key: "allow:0", op: "insert", reason: null }],
    };
    const { calls } = renderScreen(<StoreItemScreen />, { mock: { ...{ "config.summary": summary }, "configstore.item": item }, path: "/config/store/permission_entries/11", route: "/config/store/:kind/:id" });
    expect(await screen.findByRole("heading", { name: "Permission entries: allow:0" })).toBeInTheDocument();
    expect(screen.getByText("Provenance")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "permissions.json" })).toHaveAttribute("href", "/config/item/file/permissions.json");
    expect(screen.getByText("Revisions: 1")).toBeInTheDocument();
    expect(screen.getByText("insert")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "configstore.item")?.args).toEqual({ kind: "permission_entries", id: 11 });
  });

  it("opens one difference as the tree beside the store's render", async () => {
    const diff = { available: true, run: "20261220-100000-0", mode: "rows", path: "permissions.json", language: "json", tree: '{ "allow": ["a", "b"] }\n', store: '{ "allow": ["a"] }\n', note: null };
    const { calls } = renderScreen(<StoreDiffScreen />, { mock: { "configstore.diff": diff }, path: "/config/store/diff?run=20261220-100000-0&mode=rows&path=permissions.json", route: "/config/store/diff" });
    expect(await screen.findByText("Tree: permissions.json")).toBeInTheDocument();
    expect(screen.getByText("Store render (rows)")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "configstore.diff")?.args).toEqual({ run: "20261220-100000-0", mode: "rows", path: "permissions.json" });
  });

  it("says why a withheld file shows no text", async () => {
    const diff = { available: true, run: "r-1", mode: "frame", path: "example.json", language: "json", tree: null, store: null, note: "Kept as a hash only, so neither side is shown here." };
    renderScreen(<StoreDiffScreen />, { mock: { "configstore.diff": diff }, path: "/config/store/diff?run=r-1&mode=frame&path=example.json", route: "/config/store/diff" });
    expect(await screen.findByText("Nothing to show")).toBeInTheDocument();
  });

  it("groups the rules by area, with their tier, source and the last check against the tree", async () => {
    const rules = {
      available: true,
      exists: true,
      kind: "rules",
      total: 3,
      items: [
        { id: 31, scope: "global", key: "example-rule", title: "Example Rule", area: "alpha", tier: "global", path: "alpha/RULES.md", anchor: "example-rule", source: { origin: "rules", path: "alpha/RULES.md" } },
        { id: 32, scope: "global", key: "same-rule", title: "Same Rule", area: "alpha", tier: "common", opted_out_json: '["demo-project"]', path: "alpha/RULES.md", anchor: "same-rule", source: { origin: "rules", path: "alpha/RULES.md" } },
        { id: 33, scope: "global", key: "new-rule", title: "New Rule", area: "beta", tier: "project", projects_json: '["demo-project"]', path: "beta/RULES.md", anchor: "new-rule", source: { origin: "rules", path: "beta/RULES.md" } },
      ],
    };
    const ruleParity = {
      available: true,
      clean: true,
      totals: { same: 1, merged: 1, "store-only": 1, "tree-only": 1 },
      items: [
        { id: "example-rule", area: "alpha", tier: "global", class: "merged", treePath: "rules/example-rule.md", treeSha: "ab", detail: "", sources: [] },
        { id: "same-rule", area: "alpha", tier: "common", class: "same", treePath: "rules/same-rule.md", treeSha: "cd", detail: "", sources: [] },
        { id: "new-rule", area: "beta", tier: "project", class: "store-only", treePath: "rules/new-rule.md", treeSha: null, detail: "", sources: [] },
        { id: "gone-rule", area: null, tier: null, class: "tree-only", treePath: "rules/gone-rule.md", treeSha: "ef", detail: "Retired.", sources: [], retired: true },
      ],
    };
    const withRules = { ...status, counts: { ...status.counts, rules: 3 }, ruleTextOwner: "rules", rules: { available: true, via: "worktree", path: "~/example/rules", viaNote: "Rules are read from the unmerged worktree.", inStore: 3, areas: 2 } };
    renderScreen(<StoreScreen />, {
      mock: (cmd, args) => {
        if (cmd === "configstore.status") return withRules;
        if (cmd === "configstore.parityLast") return { ...parity, rules: ruleParity };
        if (cmd === "configstore.items" && args.kind === "rules") return rules;
        return mock(cmd, args);
      },
      path: "/config/store",
      route: "/config/store",
    });
    expect(await screen.findByText("shared-components/rules, kept in the store with its revisions")).toBeInTheDocument();
    expect(screen.getByText("Rules are read from the unmerged worktree.")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "example-rule" })).toHaveAttribute("href", "/config/store/rules/31");
    expect(screen.getByRole("link", { name: "Merged" })).toHaveAttribute("href", "/config/store/diff?run=20261220-100000-0&mode=rules&path=example-rule");
    expect(screen.getByText("Every project but demo-project")).toBeInTheDocument();
    expect(screen.getByText("rules/gone-rule.md")).toBeInTheDocument();
    const areas = screen.getByRole("group", { name: "Area" });
    await userEvent.click(within(areas).getByRole("button", { name: /beta/ }));
    expect(await screen.findByText("Only demo-project")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "example-rule" })).not.toBeInTheDocument();
  });

  it("shows a rule's section and the files it came from", async () => {
    const item = {
      available: true,
      kind: "rules",
      item: { id: 31, scope: "global", key: "example-rule", title: "Example Rule", area: "alpha", tier: "global", anchor: "example-rule", imported_at: "2026-12-20T10:00:00Z" },
      value: { id: "example-rule" },
      extra: null,
      source: { origin: "rules", path: "alpha/RULES.md", sha256: "0123456789abcdef0123", withheld: false, kind: "rules-area", format: "md" },
      revisions: [{ id: 1, at: "2026-12-20T10:00:00Z", actor: "import", importId: 1, table: "rules", scope: "global", key: "example-rule", op: "insert", reason: null }],
      rule: { body: "## Example Rule\n\nInvented text.\n", sources: [{ repo: "example-tree", path: "rules/example-rule.md", sha256: "abcdef0123456789abcd", tree: "same" }] },
    };
    renderScreen(<StoreItemScreen />, { mock: { "config.summary": summary, "configstore.item": item }, path: "/config/store/rules/31", route: "/config/store/:kind/:id" });
    expect(await screen.findByRole("heading", { name: "Rules: example-rule" })).toBeInTheDocument();
    expect(screen.getByText("Rule text")).toBeInTheDocument();
    expect(screen.getByText("Came from: 1 files")).toBeInTheDocument();
    expect(screen.getByText("The tree's file is the one merged")).toBeInTheDocument();
    expect(screen.getByText("Revisions: 1")).toBeInTheDocument();
  });

  it("registers the screens and describes the store's tables as datasets", () => {
    const paths = routes.map((r) => r.path);
    for (const p of ["/config/store", "/config/store/diff", "/config/store/:kind/:id"]) expect(paths).toContain(p);
    const p = datasets.find((d) => d.id === "config.store.parity")!;
    expect(p.cmd).toBe("configstore.parityLast");
    const rows = p.rows(parity);
    expect(rows).toHaveLength(2);
    expect(p.detailTo?.(rows[0])).toBe("/config/store/diff?run=20261220-100000-0&mode=rows&path=permissions.json");
    expect(parityRows({ run: null, differences: [] })).toEqual([]);
    const items = datasets.find((d) => d.id === "config.store.permission_entries")!;
    expect(items.cmd).toBe("configstore.items");
    expect(items.args).toEqual({ kind: "permission_entries" });
    expect(items.rows(entries)).toHaveLength(2);
    expect(items.detailTo?.(items.rows(entries)[0])).toBe("/config/store/permission_entries/11");
  });
});
