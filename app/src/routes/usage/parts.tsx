import type { ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { ActionButton, DataTable, Empty, Go, Loading, Problem, Tag, fmt, SERIES, useRunAction, type ActionDef, type Column, type Series } from "@/components/bolt";
import type { Args } from "@/lib/api";
import type { DayRow, HourRow, ModelRow, Prices, ProjectRow, SeriesDef, SessionRow, Sum, UsageFilter } from "./types";

export type Range = "7" | "30" | "90" | "all";
export const DEFAULT_RANGE: Range = "30";
/** The views of the summary screen; each is a tab whose query the range travels with. */
export type Tab = "overview" | "days" | "models" | "projects" | "prices" | "counting";

/**
 * What narrows a list of sessions or requests. Every field is optional and lives in the address, so a
 * filtered list can be linked and Back works. `project: ""` is the group with no folder recorded.
 */
export interface ListFilter {
  range?: Range;
  day?: string;
  from?: string;
  to?: string;
  runtime?: string;
  hour?: string;
  model?: string;
  project?: string;
  session?: string;
  agent?: boolean;
}

/** How "" (no folder recorded) is spelled in the address, where an empty value would be dropped. */
const NO_FOLDER = "none";

function query(f: ListFilter, extra: Record<string, string | undefined> = {}): string {
  const q = new URLSearchParams();
  const dated = !!(f.day || f.from || f.to);
  if (f.range && f.range !== DEFAULT_RANGE && !dated) q.set("range", f.range);
  if (f.day) q.set("day", f.day);
  if (f.from) q.set("from", f.from);
  if (f.to) q.set("to", f.to);
  if (f.runtime) q.set("runtime", f.runtime);
  if (f.hour) q.set("hour", f.hour);
  if (f.model) q.set("model", f.model);
  if (f.project != null) q.set("project", f.project === "" ? NO_FOLDER : f.project);
  if (f.session) q.set("session", f.session);
  if (f.agent != null) q.set("agent", f.agent ? "yes" : "no");
  for (const [k, v] of Object.entries(extra)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** Where each thing's screen lives. Filters go in the query, ids in the path (encoded with `fmt.enc`). */
export const to = {
  home: (range?: Range, tab?: Tab) => to.tab(tab ?? "overview", range),
  // The overview is named in the query only when a range is too, so `/usage` on its own stays its address and the
  // tab bar can tell "overview, 7 days" from "models, 7 days" (both carry the range).
  tab: (tab: Tab, range?: Range, extra: Record<string, string | undefined> = {}) =>
    `/usage${query({ range }, { tab: tab === "overview" && (!range || range === DEFAULT_RANGE) ? undefined : tab, ...extra })}`,
  day: (day: string) => `/usage/days/${day}`,
  model: (id: string) => `/usage/models/${fmt.enc(id)}`,
  /** A request with no folder recorded has no project screen; its sessions are listed instead. */
  project: (path: string | null | undefined) => (path ? `/usage/projects/${fmt.enc(path)}` : undefined),
  sessions: (f: ListFilter = {}) => `/usage/sessions${query(f)}`,
  requests: (f: ListFilter = {}) => `/usage/requests${query(f)}`,
  files: (f: { runtime?: string; session?: string; changed?: boolean; duplicates?: boolean } = {}) =>
    `/usage/files${query({ runtime: f.runtime, session: f.session }, { changed: f.changed ? "yes" : undefined, duplicates: f.duplicates ? "yes" : undefined })}`,
  /** The Prices tab, with one model's row marked (or, for a model without a price, named at the top). */
  prices: (range?: Range, model?: string) => to.tab("prices", range, { model }),
  session: (id: string) => `/sessions/${fmt.enc(id)}`,
  realProject: (path: string) => `/projects/${fmt.enc(path)}`,
};

const RANGES: { id: Range; label: string }[] = [
  { id: "7", label: "7 days" },
  { id: "30", label: "30 days" },
  { id: "90", label: "90 days" },
  { id: "all", label: "All time" },
];

const asRange = (r: string | null): Range | undefined => (r === "7" || r === "30" || r === "90" || r === "all" ? r : undefined);

/** The range in the address (`?range=7`), 30 days when none is given. */
export function useRange(): Range {
  const [params] = useSearchParams();
  return asRange(params.get("range")) ?? DEFAULT_RANGE;
}

/** The summary tab in the address (`?tab=models`), the overview when none is given. */
export function useTab(): Tab {
  const [params] = useSearchParams();
  const t = params.get("tab");
  return t === "days" || t === "models" || t === "projects" || t === "prices" || t === "counting" ? t : "overview";
}

/** The whole filter a list screen was opened with, read from the address. */
export function useListFilter(): ListFilter {
  const [params] = useSearchParams();
  const get = (k: string) => params.get(k) || undefined;
  const project = params.get("project");
  const agent = params.get("agent");
  const dated = !!(get("day") || get("from") || get("to"));
  return {
    // A day or a span is the scope; a range defaulted beside it would send links to the last 30 days instead.
    range: dated ? undefined : (asRange(params.get("range")) ?? DEFAULT_RANGE),
    day: get("day"),
    from: get("from"),
    to: get("to"),
    runtime: get("runtime"),
    hour: get("hour"),
    model: get("model"),
    project: project == null ? undefined : project === NO_FOLDER ? "" : project,
    session: get("session"),
    agent: agent === "yes" ? true : agent === "no" ? false : undefined,
  };
}

/** The filter as the core takes it: the same names, with the range turned into `days` when no dates are given. */
export function filterArgs(f: ListFilter): Args {
  const args: Args = {};
  if (f.day) args.day = f.day;
  else if (f.from || f.to) {
    if (f.from) args.from = f.from;
    if (f.to) args.to = f.to;
  } else args.days = rangeDays(f.range ?? DEFAULT_RANGE);
  if (f.runtime) args.runtime = f.runtime;
  if (f.hour) args.hour = f.hour;
  if (f.model) args.model = f.model;
  if (f.project != null) args.project = f.project;
  if (f.session) args.session = f.session;
  if (f.agent != null) args.agent = f.agent;
  return args;
}

/**
 * Where "No price" and "Priced" lead for a scope: the range's unpriced models, or the day's own screen (its
 * By model table) for one day. A span has no models list of its own, so it gets no link rather than a wider one.
 */
export function unpricedTo(scope: ListFilter): string | undefined {
  if (scope.day) return to.day(scope.day);
  if (scope.from || scope.to) return undefined;
  return to.tab("models", scope.range, { models: "unpriced" });
}

/** True when anything besides the dates narrows the list. */
export const isNarrowed = (f: ListFilter) => !!(f.runtime || f.hour || f.model || f.project != null || f.session || f.agent != null);

/** "in the last 30 days", "on Thu 24 Dec", "from 1 Dec to 24 Dec". */
export function spanWords(f: ListFilter): string {
  if (f.day) return `on ${dayLong(f.day)}`;
  if (f.from && f.to) return f.from === f.to ? `on ${dayLong(f.from)}` : `from ${dayShort(f.from)} to ${dayShort(f.to)}`;
  if (f.from) return `since ${dayLong(f.from)}`;
  if (f.to) return `up to ${dayLong(f.to)}`;
  return f.range === "all" ? "in all time" : `in ${rangeWords(f.range ?? DEFAULT_RANGE)}`;
}

export const rangeDays = (range: Range) => (range === "all" ? 0 : Number(range));
export const rangeWords = (range: Range) => (range === "all" ? "all time" : `the last ${range} days`);
export const runtimeLabel = (runtime: string) => (runtime === "claude" ? "Claude Code" : runtime === "codex" ? "Codex" : runtime);

/** The range switch: one button per range, the current one marked (none, when a day or a span is in force instead). */
export function rangeActions(current: Range | undefined, link: (r: Range) => string): ActionDef[] {
  return RANGES.map((r) => ({ label: r.label, kind: "nav", to: link(r.id), current: r.id === current }));
}

export const rebuildAction: ActionDef = { label: "Rebuild index", kind: "change", cmd: "usage.rebuild", refresh: ["usage"] };

/**
 * Opens a price file (or the folder of them) so a price can be added or corrected at its source. A `change`,
 * not a `launch`: a MacBolt-level file has no project context to ask for. Disabled, with the reason, until the folder exists.
 */
export const pricesAction = (prices: Pick<Prices, "source" | "dirExists">, label: string, file?: string | null, primary?: boolean): ActionDef => ({
  label,
  kind: "change",
  cmd: "usage.open_prices",
  args: file ? { file } : {},
  tone: primary ? "primary" : "plain",
  disabled: prices.dirExists === false,
  reason: prices.dirExists === false ? `${prices.source} does not exist yet. Create it and add a <provider>.json file with a pricing block per model.` : undefined,
});

export const navAction = (label: string, path: string): ActionDef => ({ label, kind: "nav", to: path });

/** Opens a file in the editor, after the core checks the path is one MacBolt may open. */
export const openFileAction = (label: string, path: string): ActionDef => ({ label, kind: "change", cmd: "inspect.open", args: { path } });

/**
 * A path in a source column: a file opens in the editor, a folder shows in Finder. Anything else (a URL, a note),
 * or a path known to be missing, is text.
 */
export function SourceLink({ path, folder, missing, children }: { path: string; folder?: boolean; missing?: boolean; children?: ReactNode }) {
  const run = useRunAction();
  const isPath = path.startsWith("/") || path.startsWith("~");
  if (!isPath || missing) return <>{children ?? path}</>;
  const action: ActionDef = { label: folder ? "Show in Finder" : "Open file", kind: "change", cmd: folder ? "inspect.reveal" : "inspect.open", args: { path } };
  return (
    <button
      type="button"
      className="cursor-pointer text-left font-mono text-xs break-all underline decoration-mute/60 underline-offset-2 hover:text-act hover:decoration-act"
      title={folder ? "Show this folder in Finder" : "Open this file in your editor"}
      onClick={(e) => {
        e.stopPropagation();
        void run(action);
      }}
    >
      {children ?? path}
    </button>
  );
}

/** "Thu 24 Dec" for an ISO day, read as a local date (not as midnight UTC, which lands on the day before in the west). */
function localDate(day: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
export function dayShort(day: string): string {
  return localDate(day)?.toLocaleDateString(undefined, { day: "numeric", month: "short" }) ?? day;
}
export function dayLong(day: string): string {
  return localDate(day)?.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" }) ?? day;
}

export const tokens = (n: number) => fmt.count(n).replace(/\.0(?=[MB]$)/, "");
export const percent = (share: number) => (share > 0 && share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`);
export const dollars = (n: number) => (n === 0 ? "$0" : fmt.money(n));
/** Price per million tokens: small prices keep their cents. */
export const rate = (n: number | null | undefined) => (n == null ? "" : `$${n.toLocaleString(undefined, { maximumFractionDigits: 3 })}`);

/** The estimated cost of a group as text: nothing when unused, "No price" when no model in it has a price. */
export function costText(s: Pick<Sum, "tokens" | "cost">): string {
  if (s.tokens === 0) return "";
  return s.cost == null ? "No price" : dollars(s.cost);
}

/** The "No price" tag, leading to the Prices tab with the model named. */
export function NoPrice({ model, range }: { model?: string | null; range?: Range }) {
  const tag = <Tag tone="warn">No price</Tag>;
  return model ? <Go to={to.prices(range, model)}>{tag}</Go> : tag;
}

/** The estimated cost alone; how much of the tokens it covers is the "Priced" row beside it. */
export function CostValue({ sum, range }: { sum: Pick<Sum, "tokens" | "cost" | "topModel">; range?: Range }) {
  if (sum.tokens === 0) return <span className="text-mute">No usage</span>;
  if (sum.cost == null) return <NoPrice model={sum.topModel} range={range} />;
  return <>{dollars(sum.cost)}</>;
}

/** "1 request", "24 requests". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${unit(n, one, many)}`;
/** "request" or "requests", for a number already shown. */
export const unit = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

/**
 * Words a screen reader hears after a bare number, without changing what is shown. Put a plain space before it
 * (`{text} <Hidden>…</Hidden>`): the name is built from the text nodes, and a space inside the hidden span is lost.
 */
export function Hidden({ children }: { children: string }) {
  return <span className="sr-only">{children}</span>;
}

/** The one filter a list was narrowed by, in words: "Codex only", "at 09:00", "no folder recorded". */
export function filterWords(f: UsageFilter | ListFilter | undefined): string[] {
  if (!f) return [];
  const out: string[] = [];
  if (f.runtime) out.push(`${runtimeLabel(f.runtime)} only`);
  if (f.hour) out.push(`at ${f.hour}:00`);
  if (f.model) out.push(`model ${f.model}`);
  if (f.project != null) out.push(f.project === "" ? "no folder recorded" : `in ${f.project.split("/").filter(Boolean).pop() ?? f.project}`);
  if (f.session) out.push(`session ${f.session.slice(0, 8)}`);
  if (f.agent != null) out.push(f.agent ? "by sub-agents" : "by the main transcript");
  return out;
}

interface Readable {
  available?: boolean;
  reason?: string | null;
  fix?: string | null;
}

/** Loading, a problem with a retry, the honest "nothing to read" state, or the screen itself. */
export function Body<T extends Readable>({
  q,
  children,
}: {
  q: { data?: T; isLoading: boolean; error: unknown; refetch: () => unknown };
  children: (data: T) => ReactNode;
}) {
  if (q.isLoading) return <Loading what="Reading transcripts" />;
  if (q.error) return <Problem title="Usage could not be read" error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading what="Reading transcripts" />;
  if (q.data.available === false)
    return <Empty title={q.data.reason ?? "No transcripts were found on this Mac."} body={q.data.fix ?? undefined} action={rebuildAction} />;
  return <>{children(q.data)}</>;
}

/** Rows for a chart: the x value plus one number per series, nothing else. */
export function chartRows<T extends object>(rows: T[], x: string, keys: string[], extra: string[] = []): Record<string, string | number | null>[] {
  return rows.map((row) => {
    const r = row as Record<string, unknown>;
    const out: Record<string, string | number | null> = { [x]: String(r[x] ?? "") };
    for (const k of keys) out[k] = typeof r[k] === "number" ? (r[k] as number) : 0;
    for (const k of extra) out[k] = r[k] == null ? null : (r[k] as string | number);
    return out;
  });
}

/** The colour each model was first given. Kept while the app is open, so a model looks the same on every usage screen. */
const modelSlot = new Map<string, number>();
const SLOTS = SERIES.length - 1;

/** Colour follows the model, never its rank. "Other models" is always the grey at the end. */
export function modelSeries(series: SeriesDef[]): Series[] {
  const taken = new Set<number>();
  // Models that already have a colour claim it first; a new one takes a free colour.
  for (const s of series) {
    const slot = s.id ? modelSlot.get(s.id) : undefined;
    if (slot != null && !taken.has(slot)) taken.add(slot);
  }
  const used = new Set<number>();
  return series.map((s) => {
    if (!s.id) return { key: s.key, label: s.label, color: SERIES[SLOTS] };
    let slot = modelSlot.get(s.id);
    if (slot == null || used.has(slot)) {
      const free = [...Array(SLOTS).keys()].find((n) => !taken.has(n)) ?? SLOTS;
      if (slot == null && free < SLOTS) modelSlot.set(s.id, free);
      slot = free;
      taken.add(free);
    }
    used.add(slot);
    return { key: s.key, label: s.label, color: SERIES[slot] };
  });
}

export const KIND_SERIES: Series[] = [
  { key: "input", label: "Input" },
  { key: "output", label: "Output" },
  { key: "cacheWrite", label: "Cache write" },
  { key: "cacheRead", label: "Cache read" },
];

/** The slice of a models table the address asks for (`?models=`): every model, the unpriced ones, or those past the top five. */
export type ModelsPick = "all" | "unpriced" | "other";

export function useModelsPick(): ModelsPick {
  const [params] = useSearchParams();
  const v = params.get("models");
  return v === "unpriced" || v === "other" ? v : "all";
}

/** The rows a pick keeps. `own` holds the model ids drawn as their own chart series. */
export function pickModels(rows: ModelRow[], pick: ModelsPick, own: Set<string | null>): ModelRow[] {
  if (pick === "unpriced") return rows.filter((m) => !m.priced);
  if (pick === "other") return rows.filter((m) => !own.has(m.id));
  return rows;
}

/** The chips above a models table: All, No price (when any), Other models (when more than the chart draws). */
export function modelsChips(rows: ModelRow[], own: Set<string | null>, pick: ModelsPick, link: (p: ModelsPick) => string): ActionDef[] {
  const unpriced = rows.filter((m) => !m.priced).length;
  const chip = (label: string, p: ModelsPick): ActionDef => ({ label, kind: "nav", to: link(p), current: p === pick });
  return [chip("All", "all"), ...(unpriced ? [chip(`No price (${unpriced})`, "unpriced")] : []), ...(rows.length > own.size ? [chip("Other models", "other")] : [])];
}

export const modelsEmpty = (pick: ModelsPick, all: string) => (pick === "unpriced" ? "Every model here has a price" : pick === "other" ? "Every model here has its own colour in the chart" : all);

/**
 * A number that is a link to the rows it counts. The visible text is the number alone; `label` is what follows
 * it for a screen reader ("sessions for Model A"), so the link is not one of many called "2".
 */
export function Count({ n, link, label }: { n: number; link?: string; label?: string }) {
  const text = n.toLocaleString();
  return link && n > 0 ? (
    <Go to={link}>
      {text}
      {label ? <> <Hidden>{label}</Hidden></> : null}
    </Go>
  ) : (
    <>{text}</>
  );
}

/**
 * The token and cost columns every breakdown table ends with. `noPriceModel` names the model a "No price" tag
 * should lead to; by default the row's top model, which is unpriced whenever the whole row is.
 */
export function sumColumns<T extends Sum>(range?: Range, withShare = true, noPriceModel: (r: T) => string | null | undefined = (r) => r.topModel): Column<T>[] {
  const cols: Column<T>[] = [
    { key: "input", header: "Input", value: (r) => r.input, cell: (r) => tokens(r.input), align: "right" },
    { key: "output", header: "Output", value: (r) => r.output, cell: (r) => tokens(r.output), align: "right" },
    { key: "cacheWrite", header: "Cache write", value: (r) => r.cacheWrite, cell: (r) => tokens(r.cacheWrite), align: "right" },
    { key: "cacheRead", header: "Cache read", value: (r) => r.cacheRead, cell: (r) => tokens(r.cacheRead), align: "right" },
    { key: "tokens", header: "Tokens", value: (r) => r.tokens, cell: (r) => tokens(r.tokens), align: "right" },
    { key: "cost", header: "Est. cost", value: (r) => r.cost, cell: (r) => (r.cost == null && r.tokens > 0 ? <NoPrice model={noPriceModel(r)} range={range} /> : costText(r)), align: "right" },
    { key: "priced", header: "Priced", value: (r) => r.pricedShare, cell: (r) => percent(r.pricedShare), align: "right" },
  ];
  if (withShare) cols.push({ key: "share", header: "Share", value: (r) => r.share, cell: (r) => percent(r.share), align: "right" });
  return cols;
}

/** Requests and sessions as links to the lists behind them, narrowed to the row; `name` says whose they are. */
const requestsCol = <T extends Sum>(link: (r: T) => ListFilter, name: (r: T) => string): Column<T> => ({
  key: "requests",
  header: "Requests",
  value: (r) => r.requests,
  cell: (r) => <Count n={r.requests} link={to.requests(link(r))} label={`${unit(r.requests, "request")} for ${name(r)}`} />,
  align: "right",
});
const sessionsCol = <T extends Sum>(link: (r: T) => ListFilter, name: (r: T) => string): Column<T> => ({
  key: "sessions",
  header: "Sessions",
  value: (r) => r.sessions,
  cell: (r) => <Count n={r.sessions} link={to.sessions(link(r))} label={`${unit(r.sessions, "session")} for ${name(r)}`} />,
  align: "right",
});
const active = <T extends Sum>(): Column<T> => ({ key: "active", header: "Active", value: (r) => r.activeSeconds, cell: (r) => (r.activeSeconds ? fmt.duration(r.activeSeconds) : ""), align: "right" });
const topModel = <T extends Sum>(): Column<T> => ({ key: "topModel", header: "Top model", value: (r) => r.topModel, cell: (r) => (r.topModel ? <Go to={to.model(r.topModel)}>{r.topModel}</Go> : null), mono: true });
const topProject = <T extends Sum>(): Column<T> => ({
  key: "topProject",
  header: "Top project",
  value: (r) => r.topProjectName,
  cell: (r) => {
    const link = to.project(r.topProject);
    return link && r.topProjectName ? <Go to={link}>{r.topProjectName}</Go> : r.topProjectName;
  },
});

/** The row's one next action. */
function RowAction({ action }: { action: ActionDef }) {
  return <ActionButton action={action} />;
}

/**
 * Models in a scope. `scope` is what the table is already narrowed to (a range, a day, a project), so the
 * counts link to the sessions and requests of that model within it.
 */
export function ModelsTable({ rows, prices, empty, scope = {} }: { rows: ModelRow[]; prices: Prices; empty: string; scope?: ListFilter }) {
  const columns: Column<ModelRow>[] = [
    { key: "model", header: "Model", value: (m) => m.name },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      cell: (m) => <RowAction action={m.priced ? navAction("Open model", to.model(m.id)) : pricesAction(prices, "Add price", prices.files.length === 1 ? prices.files[0] : null, true)} />,
    },
    sessionsCol((m) => ({ ...scope, model: m.id }), (m) => m.name),
    requestsCol((m) => ({ ...scope, model: m.id }), (m) => m.name),
    ...sumColumns<ModelRow>(scope.range, true, (m) => m.id).filter((c) => c.key !== "priced"),
    {
      key: "runtime",
      header: "Runtime",
      value: (m) => m.runtime,
      cell: (m) =>
        m.runtimes?.length ? (
          <span className="inline-flex gap-2">
            {m.runtimes.map((r) => (
              <Go key={r} to={to.sessions({ ...scope, model: m.id, runtime: r })}>
                {runtimeLabel(r)}
              </Go>
            ))}
          </span>
        ) : (
          m.runtime
        ),
    },
    { key: "id", header: "Id", value: (m) => m.id, mono: true },
    { key: "last", header: "Last used", value: (m) => m.last, cell: (m) => fmt.ago(m.last) },
  ];
  return (
    <DataTable
      id="usage.models"
      rows={rows}
      columns={columns}
      rowKey={(m) => m.id}
      rowTo={(m) => to.model(m.id)}
      tone={(m) => (m.priced ? undefined : "warn")}
      empty={{ title: empty }}
      searchable={false}
    />
  );
}

export function ProjectsTable({ rows, empty, scope = {} }: { rows: ProjectRow[]; empty: string; scope?: ListFilter }) {
  const columns: Column<ProjectRow>[] = [
    { key: "project", header: "Project", value: (p) => p.projectName },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      cell: (p) => {
        if (p.known) return <RowAction action={navAction("Open project", to.realProject(p.project))} />;
        const link = to.project(p.project);
        // No folder was recorded for these requests, so there is no project screen: the sessions themselves are the record.
        return <RowAction action={link ? navAction("See usage", link) : navAction("See sessions", to.sessions({ ...scope, project: "" }))} />;
      },
    },
    sessionsCol((p) => ({ ...scope, project: p.project }), (p) => p.projectName),
    requestsCol((p) => ({ ...scope, project: p.project }), (p) => p.projectName),
    active(),
    ...sumColumns<ProjectRow>(scope.range),
    topModel(),
    { key: "last", header: "Last used", value: (p) => p.last, cell: (p) => fmt.ago(p.last) },
    { key: "folder", header: "Folder", value: (p) => p.project, mono: true },
  ];
  return (
    <DataTable
      id="usage.projects"
      rows={rows}
      columns={columns}
      rowKey={(p) => p.project || "none"}
      rowTo={(p) => to.project(p.project) ?? to.sessions({ ...scope, project: "" })}
      projectOf={(p) => p.project || null}
      empty={{ title: empty }}
    />
  );
}

export function DaysTable({ rows, empty, scope = {} }: { rows: DayRow[]; empty: string; scope?: ListFilter }) {
  const used = rows.filter((d) => d.requests > 0).reverse();
  const columns: Column<DayRow>[] = [
    { key: "day", header: "Day", value: (d) => d.day, cell: (d) => dayLong(d.day) },
    { key: "suggested", header: "Suggested", plain: true, cell: (d) => <RowAction action={navAction("Open day", to.day(d.day))} /> },
    { key: "cost", header: "Est. cost", value: (d) => d.cost, cell: (d) => (d.cost == null ? <NoPrice model={d.topModel} range={scope.range} /> : costText(d)), align: "right" },
    sessionsCol((d) => ({ ...scope, range: undefined, day: d.day }), (d) => dayLong(d.day)),
    active(),
    requestsCol((d) => ({ ...scope, range: undefined, day: d.day }), (d) => dayLong(d.day)),
    ...sumColumns<DayRow>(scope.range).filter((c) => c.key !== "cost"),
    topProject(),
    topModel(),
  ];
  return <DataTable id="usage.days" rows={used} columns={columns} rowKey={(d) => d.day} rowTo={(d) => to.day(d.day)} empty={{ title: empty }} />;
}

/** Hours of the day with usage, under the bars that draw them, so the same drill is reachable by keyboard. */
export function HoursTable({ rows, scope = {}, empty }: { rows: HourRow[]; scope?: ListFilter; empty: string }) {
  const used = rows.filter((h) => h.requests > 0);
  const columns: Column<HourRow>[] = [
    { key: "hour", header: "Hour", value: (h) => h.hour, cell: (h) => `${h.hour}:00` },
    { key: "suggested", header: "Suggested", plain: true, cell: (h) => <RowAction action={navAction("See sessions", to.sessions({ ...scope, hour: h.hour }))} /> },
    { key: "sessions", header: "Sessions", value: (h) => h.sessions, cell: (h) => <Count n={h.sessions} link={to.sessions({ ...scope, hour: h.hour })} label={`${unit(h.sessions, "session")} at ${h.hour}:00`} />, align: "right" },
    { key: "requests", header: "Requests", value: (h) => h.requests, cell: (h) => <Count n={h.requests} link={to.requests({ ...scope, hour: h.hour })} label={`${unit(h.requests, "request")} at ${h.hour}:00`} />, align: "right" },
    { key: "tokens", header: "Tokens", value: (h) => h.tokens, cell: (h) => tokens(h.tokens), align: "right" },
    {
      key: "cost",
      header: "Est. cost",
      value: (h) => h.cost,
      cell: (h) =>
        h.cost == null && h.tokens > 0 ? (
          unpricedTo(scope) ? (
            <Go to={unpricedTo(scope)!}>
              <Tag tone="warn">No price</Tag>
            </Go>
          ) : (
            <Tag tone="warn">No price</Tag>
          )
        ) : (
          costText(h)
        ),
      align: "right",
    },
  ];
  return <DataTable id="usage.hours" rows={used} columns={columns} rowKey={(h) => h.hour} rowTo={(h) => to.sessions({ ...scope, hour: h.hour })} empty={{ title: empty }} searchable={false} />;
}

/** A session by what it was about, or by its id when its transcript has no title. */
export const sessionName = (s: Pick<SessionRow, "id" | "title" | "name">) => s.name || s.title || `Session ${s.id.slice(0, 8)}`;

export function SessionsTable({ rows, empty, searchable, scope = {} }: { rows: SessionRow[]; empty: string; searchable?: boolean; scope?: ListFilter }) {
  const columns: Column<SessionRow>[] = [
    { key: "session", header: "Session", value: (s) => sessionName(s) },
    { key: "suggested", header: "Suggested", plain: true, cell: (s) => <RowAction action={navAction("Open session", to.session(s.id))} /> },
    {
      key: "project",
      header: "Project",
      value: (s) => s.projectName,
      cell: (s) => {
        const link = to.project(s.project);
        return link && s.projectName ? <Go to={link}>{s.projectName}</Go> : s.projectName;
      },
    },
    { key: "runtime", header: "Runtime", value: (s) => s.runtimeLabel, cell: (s) => <Go to={to.sessions({ ...scope, runtime: s.runtime })}>{s.runtimeLabel}</Go> },
    topModel(),
    { key: "first", header: "Started", value: (s) => s.first, cell: (s) => fmt.dateTime(s.first) },
    { key: "last", header: "Last request", value: (s) => s.last, cell: (s) => fmt.dateTime(s.last) },
    active(),
    // The row's counts are within the table's scope (a day, a model, a range), so its request links keep that scope.
    requestsCol<SessionRow>((s) => ({ ...scope, session: s.id }), sessionName),
    ...sumColumns<SessionRow>(scope.range),
    {
      key: "agents",
      header: "By agents",
      value: (s) => (s.tokens ? s.agentTokens / s.tokens : 0),
      cell: (s) =>
        s.agentTokens ? (
          <Go to={to.requests({ ...scope, session: s.id, agent: true })}>
            {percent(s.agentTokens / s.tokens)} <Hidden>{`of tokens by sub-agents in ${sessionName(s)}`}</Hidden>
          </Go>
        ) : (
          ""
        ),
      align: "right",
    },
  ];
  return (
    <DataTable
      id="usage.sessions"
      rows={rows}
      columns={columns}
      rowKey={(s) => `${s.runtime}:${s.id}`}
      rowTo={(s) => to.session(s.id)}
      projectOf={(s) => s.project}
      empty={{ title: empty }}
      searchable={searchable}
    />
  );
}
