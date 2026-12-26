import { fmt } from "@/components/bolt";
import { rowsAt, type Dataset, type Field } from "@/lib/datasets";
import { hasFileRecord, rowTone } from "./shared";
import type { AgentFile, DriftItem, DriftList, Model, Option, PermissionProject, PermissionRule, Permissions, Scope, Summary } from "./types";
import type { ParityDifference, StoreRow } from "./store-types";

/**
 * Every table the config and drift commands answer with, described once for views and panels.
 *
 * Left out on purpose: `config.syncPreview` (it runs the stratarc engine for up to seven minutes and holds
 * the source write lock, so a panel that refreshes every minute would keep the engine busy), the
 * `config.get` sub-tables and file histories (each needs the id of one option), and the sync run.
 */

const state: Field = { key: "state", label: "State", kind: "tone", groupable: true };
const suggested: Field = { key: "suggested.label", label: "Suggested", kind: "text", secondary: true };
const source: Field = { key: "source", label: "Source", kind: "path", mono: true, secondary: true };
const sourceRel: Field = { key: "sourceRel", label: "Source, relative", kind: "path", mono: true, secondary: true };

const optionFields: Field[] = [
  { key: "name", label: "Name", kind: "text" },
  state,
  suggested,
  { key: "group", label: "Group", kind: "enum", groupable: true },
  { key: "description", label: "What it is", kind: "text", secondary: true },
  { key: "deliveredTo", label: "Scopes on", kind: "number", numeric: true },
  { key: "pending", label: "Waiting", kind: "number", numeric: true },
  { key: "managed", label: "In source", kind: "boolean", groupable: true },
  { key: "changed", label: "Changed", kind: "date" },
  { key: "added", label: "Added", kind: "date", secondary: true },
  source,
  sourceRel,
  { key: "loaded", label: "Loaded from", kind: "path", mono: true, secondary: true },
];

/** The list screen for every kind `config.summary` counts. */
export const KIND_SCREEN: Record<string, string> = {
  skills: "/config",
  commands: "/config",
  rules: "/config/rules",
  hooks: "/config/hooks",
  mcp: "/config/mcp",
  plugins: "/config/plugins",
  runtimes: "/config/runtimes",
  agents: "/config/agents",
  instructions: "/config/agents",
  agentfiles: "/config/agents",
  permissions: "/config/permissions",
  models: "/config/models",
};

/** A dataset over a typed row, as the registry's untyped list wants it. */
const def = <T,>(d: Dataset<T>): Dataset => d as unknown as Dataset;

const itemTo = (kind: string) => (o: Option) => (typeof o.to === "string" ? o.to : `/config/item/${kind}/${fmt.enc(o.id)}`);

/** One inventory kind as a dataset. */
function inventory(kind: string, title: string, about: string, listTo: string, extra: Field[] = []): Dataset<Option> {
  return {
    id: `config.${kind}`,
    domain: "config",
    title,
    about,
    cmd: "config.inventory",
    args: { kind },
    rows: rowsAt<Option>("options"),
    rowKey: (o) => o.id,
    fields: [...optionFields, ...extra],
    nameField: "name",
    dateField: "changed",
    tone: (o) => rowTone(o.state),
    detailTo: itemTo(kind),
    listTo,
  };
}

/** The store's kind tables offered as panels: the ones a person manages. The store screen shows every kind. */
const STORE_ITEM_KINDS: [string, string, string][] = [
  ["options", "Store: options", "An option of the delivery matrix (a skill, rule, server and so on) as the configuration store holds it."],
  ["deliveries", "Store: deliveries", "Whether one option is delivered to one scope, as the configuration store holds it."],
  ["permission_entries", "Store: permission entries", "One entry of an allow, ask or deny list, as the configuration store holds it."],
  ["permission_settings", "Store: permission settings", "A permission setting other than the three lists, as the configuration store holds it."],
  ["hooks", "Store: hooks", "A hook script and its test, as the configuration store holds them."],
  ["hook_registrations", "Store: hook registrations", "Where a hook is registered: its event, matcher and command, as the configuration store holds it."],
  ["components", "Store: components", "An MCP server or plugin a runtime wants, as the configuration store holds it."],
  ["models", "Store: models", "A model in the catalog, as the configuration store holds it."],
  ["runtimes", "Store: runtimes", "An agent program the configuration is rendered into, as the configuration store holds it."],
  ["credentials", "Store: credential references", "A credential the import met: the name of the environment variable or keychain item that holds it, never its value, and whether it was flagged."],
  ["rules", "Store: rules", "A rule as the configuration store holds it, from shared-components/rules: its area, tier, the projects it reaches and its text."],
];

export const datasets: Dataset[] = [
  def<Summary["kinds"][number]>({
    id: "config.kinds",
    domain: "config",
    title: "Configuration kinds",
    about: "One kind of configuration in the source (skills, rules, hooks and so on), with how many it holds and how many wait for a sync.",
    cmd: "config.summary",
    rows: rowsAt<Summary["kinds"][number]>("kinds"),
    rowKey: (k) => k.kind,
    fields: [
      { key: "label", label: "Kind", kind: "text" },
      { key: "kind", label: "Id", kind: "id", mono: true, secondary: true },
      { key: "total", label: "Options", kind: "number", numeric: true },
      { key: "pending", label: "Waiting", kind: "number", numeric: true },
      { key: "unmanaged", label: "Not in source", kind: "number", numeric: true },
    ],
    nameField: "label",
    tone: (k) => (k.pending || k.unmanaged ? "warn" : undefined),
    detailTo: (k) => KIND_SCREEN[k.kind],
    listTo: "/config",
  }),
  def<Summary["uncommittedFiles"][number]>({
    id: "config.uncommitted",
    domain: "config",
    title: "Source files not committed",
    about: "A file in the configuration source that is edited but not committed on its branch.",
    cmd: "config.summary",
    rows: rowsAt<Summary["uncommittedFiles"][number]>("uncommittedFiles"),
    rowKey: (f) => f.path,
    fields: [
      { key: "path", label: "File", kind: "path", mono: true },
      { key: "status", label: "Git status", kind: "enum", mono: true, groupable: true },
    ],
    nameField: "path",
    tone: () => "warn",
    // The file record serves only the source files the core approves (files::approved); a docs page or a workbench file has none.
    detailTo: (f) => (hasFileRecord(f.path) ? `/config/item/file/${fmt.enc(f.path)}` : undefined),
    listTo: "/config/sync",
  }),
  def<Option>(inventory("skills", "Skills", "A skill in the source and where it is delivered: globally and per project.", "/config", [{ key: "files", label: "Files", kind: "number", numeric: true }])),
  def<Option>(inventory("rules", "Rules", "A rule every session must follow, with its tier and where it is delivered.", "/config/rules")),
  def<Option>(inventory("hooks", "Hooks", "A script that runs at a point in a session: its event, whether it blocks, where it is registered and whether it is deployed.", "/config/hooks", [
    { key: "event", label: "Event", kind: "enum", groupable: true },
    { key: "matcher", label: "Matches", kind: "text", mono: true },
    { key: "blocks", label: "Blocks", kind: "boolean", groupable: true },
    { key: "deploymentLabel", label: "Deployment", kind: "enum", groupable: true },
    { key: "deployment", label: "Deployment id", kind: "id", secondary: true },
    { key: "registeredInSource", label: "In hooks.json", kind: "boolean", groupable: true },
    { key: "registeredHere", label: "This Mac", kind: "boolean", groupable: true },
    { key: "scriptDeployed", label: "Script here", kind: "boolean", groupable: true },
    { key: "writesCount", label: "Writes", kind: "number", numeric: true },
    { key: "timeoutSeconds", label: "Timeout, seconds", kind: "number", numeric: true, secondary: true },
    { key: "doc", label: "Page", kind: "path", mono: true, secondary: true },
  ])),
  def<Option>(inventory("mcp", "MCP servers", "A server that gives agents tools, as declared in components.json and registered by the runtimes.", "/config/mcp", [
    { key: "runtimes", label: "Runtimes", kind: "text" },
    { key: "wanted", label: "Wanted", kind: "boolean", groupable: true },
  ])),
  def<Option>(inventory("plugins", "Plugins", "A plugin declared in components.json and where it is enabled.", "/config/plugins", [
    { key: "runtimes", label: "Runtimes", kind: "text" },
    { key: "wanted", label: "Wanted", kind: "boolean", groupable: true },
  ])),
  def<Option>(inventory("agents", "Agent definitions", "An agent definition in the source: its model, tools and where it is delivered.", "/config/agents", [
    { key: "model", label: "Model", kind: "text", groupable: true },
    { key: "tools", label: "Tools", kind: "text", secondary: true },
  ])),
  def<Option>(inventory("commands", "Commands", "A shared slash command in the source and where it is delivered.", "/config")),
  def<Option>(inventory("runtimes", "Runtimes", "An agent program the source is rendered into, and whether it is set up on this Mac.", "/config/runtimes", [
    { key: "target", label: "Folder", kind: "path", mono: true },
    { key: "engineEnabled", label: "Enabled", kind: "boolean", groupable: true },
    { key: "command", label: "Command", kind: "text", mono: true, secondary: true },
    { key: "installed", label: "Installed", kind: "boolean", groupable: true },
  ])),
  def<Option>(inventory("instructions", "Instruction delivery", "An instruction-file delivery switch: which generated file each scope receives.", "/config/agents")),
  def<Scope>({
    id: "config.scopes",
    domain: "config",
    title: "Scopes",
    about: "Global and every project column of the control plane, with the checkout on this Mac when there is one.",
    cmd: "config.inventory",
    args: { kind: "skills" },
    rows: rowsAt<Scope>("scopes"),
    rowKey: (s) => s.id,
    fields: [
      { key: "name", label: "Scope", kind: "text" },
      { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
      { key: "status", label: "Status", kind: "enum", groupable: true },
      { key: "project", label: "Checkout", kind: "path", mono: true },
      { key: "hasCheckout", label: "On this Mac", kind: "boolean", groupable: true },
    ],
    nameField: "name",
    projectField: "project",
    detailTo: (s) => (s.project ? `/projects/${fmt.enc(s.project)}` : "/config"),
    listTo: "/config?projects=all",
  }),
  def<PermissionRule>({
    id: "config.permissions",
    domain: "config",
    title: "Permission rules",
    about: "A rule in permissions.json or ~/.claude/settings.json: what an agent may do without asking, must ask for, or may never do.",
    cmd: "config.inventory",
    args: { kind: "permissions" },
    rows: rowsAt<PermissionRule>("options"),
    rowKey: (r) => r.id,
    fields: [
      { key: "rule", label: "Rule", kind: "text", mono: true },
      state,
      suggested,
      { key: "action", label: "Action", kind: "enum", groupable: true },
      { key: "group", label: "List", kind: "enum", groupable: true, secondary: true },
      { key: "does", label: "Does", kind: "text", groupable: true },
      { key: "tool", label: "Tool", kind: "text", mono: true, groupable: true },
      { key: "scope", label: "Scope", kind: "text", groupable: true },
      { key: "source", label: "From", kind: "path", mono: true, secondary: true },
      { key: "managed", label: "In source", kind: "boolean", groupable: true },
    ],
    nameField: "rule",
    tone: (r) => rowTone(r.state),
    detailTo: (r) => `/config/item/permissions/${fmt.enc(r.id)}`,
    listTo: "/config/permissions",
  }),
  def<PermissionProject>({
    id: "config.permissionProjects",
    domain: "config",
    title: "Per-project permissions",
    about: "One project's permission audit: whether it uses the global rules, its sandbox, and where its own settings live.",
    cmd: "config.inventory",
    args: { kind: "permissions" },
    rows: rowsAt<PermissionProject>("projects"),
    rowKey: (p) => p.name,
    fields: [
      { key: "name", label: "Project", kind: "text" },
      { key: "project", label: "Checkout", kind: "path", mono: true, secondary: true },
      { key: "status", label: "Status", kind: "enum", groupable: true },
      { key: "inherits", label: "Uses Global", kind: "boolean", groupable: true },
      { key: "sandbox", label: "Sandbox", kind: "boolean", groupable: true },
      { key: "sandboxFrom", label: "Sandbox set by", kind: "text", groupable: true },
      { key: "codexSandbox", label: "Codex mode", kind: "enum", mono: true, groupable: true },
      { key: "codexFrom", label: "Codex mode set by", kind: "text", groupable: true, secondary: true },
      { key: "ownLevels", label: "Own settings in", kind: "text", secondary: true },
    ],
    nameField: "name",
    projectField: "project",
    detailTo: (p) => (p.project ? `/projects/${fmt.enc(p.project)}` : undefined),
    listTo: "/config/permissions",
  }),
  def<Permissions["settings"][number]>({
    id: "config.permissionSettings",
    domain: "config",
    title: "Permission settings",
    about: "A setting in permissions.json other than the three rule lists, such as the default mode or the sandbox.",
    cmd: "config.inventory",
    args: { kind: "permissions" },
    rows: rowsAt<Permissions["settings"][number]>("settings"),
    rowKey: (s) => s.key,
    fields: [
      { key: "field", label: "Setting", kind: "text" },
      { key: "value", label: "Value", kind: "text" },
      { key: "key", label: "Key", kind: "id", mono: true, secondary: true },
    ],
    nameField: "field",
    detailTo: () => `/config/item/file/${fmt.enc("permissions.json")}`,
    listTo: "/config/permissions",
  }),
  def<Model>({
    id: "config.models",
    domain: "config",
    title: "Models",
    about: "A model in the catalog agents choose from, with its limits, prices and the agents that use it.",
    cmd: "config.inventory",
    args: { kind: "models" },
    rows: rowsAt<Model>("options"),
    rowKey: (m) => m.id,
    fields: [
      { key: "name", label: "Model", kind: "text" },
      { key: "provider", label: "Provider", kind: "enum", groupable: true },
      { key: "modelId", label: "Id", kind: "id", mono: true, secondary: true },
      { key: "status", label: "Status", kind: "enum", groupable: true },
      { key: "contextWindow", label: "Context", kind: "number", numeric: true },
      { key: "maxOutput", label: "Output", kind: "number", numeric: true },
      { key: "inputPerMtok", label: "In $/M", kind: "money", numeric: true },
      { key: "outputPerMtok", label: "Out $/M", kind: "money", numeric: true },
      { key: "free", label: "Free", kind: "boolean", groupable: true, secondary: true },
      { key: "efforts", label: "Effort", kind: "text", secondary: true },
      { key: "usedByAgents", label: "Used by", kind: "array" },
      { key: "aliases", label: "Aliases", kind: "array", secondary: true },
      { key: "lastVerified", label: "Verified", kind: "date" },
      state,
      { key: "changed", label: "Changed", kind: "date", secondary: true },
      source,
    ],
    nameField: "name",
    dateField: "changed",
    tone: (m) => rowTone(m.state),
    detailTo: (m) => `/config/item/models/${fmt.enc(m.id)}`,
    listTo: "/config/models",
  }),
  def<AgentFile>({
    id: "config.agentFiles",
    domain: "config",
    title: "Agent files",
    about: "An instruction file an agent reads at the start of a session (CLAUDE.md, AGENTS.md and the like), beside its source.",
    cmd: "config.agentFiles",
    rows: rowsAt<AgentFile>("files"),
    rowKey: (f) => f.id,
    fields: [
      { key: "name", label: "File", kind: "text" },
      state,
      suggested,
      { key: "scopeName", label: "Scope", kind: "text", groupable: true },
      { key: "readBy", label: "Read by", kind: "enum", groupable: true },
      { key: "lines", label: "Lines", kind: "number", numeric: true },
      { key: "size", label: "Size", kind: "bytes", numeric: true },
      { key: "modified", label: "Changed", kind: "date" },
      { key: "path", label: "Path", kind: "path", mono: true, secondary: true },
      source,
      { key: "managed", label: "In source", kind: "boolean", groupable: true },
      { key: "project", label: "Project", kind: "path", mono: true, secondary: true },
    ],
    nameField: "name",
    projectField: "project",
    dateField: "modified",
    tone: (f) => rowTone(f.state === "unmanaged" ? undefined : f.state),
    detailTo: (f) => `/config/item/agentfile/${fmt.enc(f.id)}`,
    listTo: "/config/agents",
  }),
  def<DriftItem>({
    id: "config.drift",
    domain: "config",
    title: "Drift",
    about: "Something a runtime loads that differs from its source (drifted, missing, or loaded without being in the source), or something the stratarc drift rules found.",
    cmd: "drift.list",
    rows: rowsAt<DriftItem>("items"),
    rowKey: (i) => i.id,
    fields: [
      { key: "name", label: "Item", kind: "text" },
      state,
      suggested,
      { key: "kindLabel", label: "Kind", kind: "enum", groupable: true },
      { key: "scopeName", label: "Scope", kind: "text", groupable: true },
      { key: "tier", label: "Tier", kind: "enum", groupable: true },
      { key: "since", label: "Since", kind: "date" },
      { key: "ageDays", label: "Age, days", kind: "number", numeric: true, secondary: true },
      { key: "differs", label: "Differs", kind: "text" },
      { key: "detail", label: "Why", kind: "text", secondary: true },
      { key: "rules", label: "Stratarc rules", kind: "array", secondary: true },
      { key: "hint", label: "What to do", kind: "text", secondary: true },
      source,
      { key: "loaded", label: "Loaded from", kind: "path", mono: true, secondary: true },
      { key: "project", label: "Project", kind: "path", mono: true, secondary: true },
      { key: "managed", label: "In source", kind: "boolean", groupable: true },
    ],
    nameField: "name",
    projectField: "project",
    dateField: "since",
    tone: (i) => (i.tier === "block" ? "stop" : i.tier === "decide" ? "warn" : rowTone(i.state)),
    detailTo: (i) => `/drift/${fmt.enc(i.id)}`,
    listTo: "/drift",
  }),
  def<DriftList["summary"][number]>({
    id: "config.driftByKind",
    domain: "config",
    title: "Drift by kind and state",
    about: "How many items of one kind stand in one state.",
    cmd: "drift.list",
    rows: rowsAt<DriftList["summary"][number]>("summary"),
    rowKey: (s) => s.id,
    fields: [
      { key: "kindLabel", label: "Kind", kind: "enum", groupable: true },
      state,
      { key: "count", label: "Items", kind: "number", numeric: true },
      { key: "kind", label: "Kind id", kind: "id", mono: true, secondary: true },
    ],
    nameField: "kindLabel",
    tone: (s) => rowTone(s.state),
    detailTo: (s) => `/drift?kind=${encodeURIComponent(s.kind)}&state=${encodeURIComponent(s.state)}`,
    listTo: "/drift",
  }),
  def<DriftList["byScope"][number]>({
    id: "config.driftByScope",
    domain: "config",
    title: "Drift by scope",
    about: "How many items have drifted in one scope: Global or one project.",
    cmd: "drift.list",
    rows: rowsAt<DriftList["byScope"][number]>("byScope"),
    rowKey: (s) => s.scope,
    fields: [
      { key: "scopeName", label: "Scope", kind: "text" },
      { key: "total", label: "Items", kind: "number", numeric: true },
      { key: "drifted", label: "Drifted", kind: "number", numeric: true },
      { key: "missing", label: "Missing", kind: "number", numeric: true },
      { key: "unmanaged", label: "Unmanaged", kind: "number", numeric: true },
      { key: "findings", label: "Findings", kind: "number", numeric: true },
      { key: "project", label: "Checkout", kind: "path", mono: true, secondary: true },
      { key: "scope", label: "Scope id", kind: "id", mono: true, secondary: true },
    ],
    nameField: "scopeName",
    projectField: "project",
    tone: (s) => (s.drifted || s.unmanaged || s.findings ? "warn" : undefined),
    detailTo: (s) => `/drift?scope=${encodeURIComponent(s.scope)}`,
    listTo: "/drift",
  }),
  def<DriftList["policy"][number]>({
    id: "config.driftPolicy",
    domain: "config",
    title: "Drift tiers",
    about: "One tier of the drift policy: how old and how many items make the list warn, ask for a decision, or block.",
    cmd: "drift.list",
    rows: rowsAt<DriftList["policy"][number]>("policy"),
    rowKey: (t) => t.tier,
    fields: [
      { key: "tier", label: "Tier", kind: "enum" },
      { key: "minItems", label: "Items", kind: "number", numeric: true },
      { key: "minAgeDays", label: "Days old", kind: "number", numeric: true },
    ],
    nameField: "tier",
    // drift-policy.json sits under workbench/, which has no file record; the Tiers section on /drift opens it in the editor.
    // A tier leads to the drift items at that tier, the nearest screen that shows what the tier means.
    detailTo: (t) => `/drift?tier=${encodeURIComponent(t.tier)}`,
    listTo: "/drift",
  }),
  def<HookEventRow>({
    id: "config.hookEvents",
    domain: "config",
    title: "MacBolt hook events",
    about: "A Claude Code hook event MacBolt's hook listens for, and whether ~/.claude/settings.json registers it yet.",
    cmd: "hooks.status",
    rows: hookEventRows,
    rowKey: (e) => e.event,
    fields: [
      { key: "event", label: "Event", kind: "text", mono: true },
      { key: "registered", label: "Registered", kind: "boolean", groupable: true },
    ],
    nameField: "event",
    tone: (e) => (e.registered ? undefined : "warn"),
    // An event has no record screen; the agents timeline narrowed to it (`?view=timeline&event=`, which the
    // agents screen's own "What the hook records" table links to) is the nearest screen that shows it.
    detailTo: (e) => `/agents?view=timeline&event=${encodeURIComponent(e.event)}`,
    listTo: "/agents",
  }),
  def<ParityDifference & { run: string }>({
    id: "config.store.parity",
    domain: "config",
    title: "Store parity differences",
    about: "A file the configuration store renders differently from the source tree, from the newest parity check.",
    cmd: "configstore.parityLast",
    rows: parityRows,
    rowKey: (d) => `${d.mode}|${d.path}|${d.pointer ?? ""}`,
    fields: [
      { key: "path", label: "Path", kind: "path", mono: true },
      { key: "class", label: "Difference", kind: "enum", groupable: true },
      { key: "runtime", label: "Runtime", kind: "enum", groupable: true },
      { key: "scope", label: "Project", kind: "text", groupable: true },
      { key: "kind", label: "Kind", kind: "enum", groupable: true },
      { key: "mode", label: "Rendered from", kind: "enum", groupable: true, secondary: true },
      { key: "pointer", label: "At", kind: "text", mono: true, secondary: true },
      { key: "detail", label: "Why", kind: "text", secondary: true },
    ],
    nameField: "path",
    tone: (d) => (["changed", "missing", "extra", "text-moved"].includes(d.class) ? "warn" : undefined),
    detailTo: (d) => `/config/store/diff?${new URLSearchParams({ run: d.run, mode: d.mode, path: d.path }).toString()}`,
    listTo: "/config/store",
  }),
  ...STORE_ITEM_KINDS.map(([kind, title, about]) => def<StoreRow>(storeItems(kind, title, about))),
];

/** The newest parity check's differences, each with the run it came from (the diff screen needs it). */
export function parityRows(answer: unknown): (ParityDifference & { run: string })[] {
  const a = answer as { run?: unknown; differences?: unknown } | null;
  if (!a || typeof a.run !== "string" || !Array.isArray(a.differences)) return [];
  const run = a.run;
  return (a.differences as ParityDifference[]).map((d) => ({ ...d, run }));
}

function storeItems(kind: string, title: string, about: string): Dataset<StoreRow> {
  return {
    id: `config.store.${kind}`,
    domain: "config",
    title,
    about,
    cmd: "configstore.items",
    args: { kind },
    rows: rowsAt<StoreRow>("items"),
    rowKey: (r) => String(r.id),
    fields: [
      { key: "key", label: "Key", kind: "text", mono: true },
      { key: "scope", label: "Project", kind: "text", groupable: true },
      { key: "source.path", label: "Source", kind: "path", mono: true, secondary: true },
      { key: "pointer", label: "At", kind: "text", mono: true, secondary: true },
      { key: "updated_at", label: "Changed", kind: "date" },
    ],
    nameField: "key",
    dateField: "updated_at",
    detailTo: (r) => `/config/store/${fmt.enc(kind)}/${fmt.enc(String(r.id))}`,
    listTo: `/config/store?kind=${encodeURIComponent(kind)}`,
  };
}

/**
 * One row per hook event, made here from `hooks.status`: the answer holds two lists of event names
 * (`registeredEvents`, `missingEvents`), not rows, so `event` and `registered` are keys of this dataset,
 * not of the core's JSON.
 */
interface HookEventRow {
  event: string;
  registered: boolean;
}

export function hookEventRows(answer: unknown): HookEventRow[] {
  const names = (key: string) => {
    const v = (answer as Record<string, unknown> | null)?.[key];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  };
  return [...names("registeredEvents").map((event) => ({ event, registered: true })), ...names("missingEvents").map((event) => ({ event, registered: false }))];
}
