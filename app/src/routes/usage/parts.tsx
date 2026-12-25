import type { ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { ActionButton, DataTable, Empty, Go, Loading, Problem, Tag, fmt, SERIES, type ActionDef, type Column, type Series } from "@/components/bolt";
import type { DayRow, ModelRow, Prices, ProjectRow, SeriesDef, SessionRow, Sum } from "./types";

/** Where each thing's detail screen lives. */
export const to = {
  home: (range?: Range) => (range && range !== DEFAULT_RANGE ? `/usage?range=${range}` : "/usage"),
  day: (day: string) => `/usage/days/${day}`,
  model: (id: string) => `/usage/models/${fmt.enc(id)}`,
  /** A request with no folder recorded has no project screen. */
  project: (path: string | null | undefined) => (path ? `/usage/projects/${fmt.enc(path)}` : undefined),
  sessions: (range?: Range, runtime?: string) => {
    const q = new URLSearchParams();
    if (range && range !== DEFAULT_RANGE) q.set("range", range);
    if (runtime) q.set("runtime", runtime);
    const s = q.toString();
    return s ? `/usage/sessions?${s}` : "/usage/sessions";
  },
  session: (id: string) => `/sessions/${fmt.enc(id)}`,
  realProject: (path: string) => `/projects/${fmt.enc(path)}`,
};

export type Range = "7" | "30" | "90" | "all";
export const DEFAULT_RANGE: Range = "30";
const RANGES: { id: Range; label: string }[] = [
  { id: "7", label: "7 days" },
  { id: "30", label: "30 days" },
  { id: "90", label: "90 days" },
  { id: "all", label: "All time" },
];

/** The range in the address (`?range=7`), 30 days when none is given. */
export function useRange(): Range {
  const [params] = useSearchParams();
  const r = params.get("range");
  return r === "7" || r === "30" || r === "90" || r === "all" ? r : DEFAULT_RANGE;
}

export const rangeDays = (range: Range) => (range === "all" ? 0 : Number(range));
export const rangeWords = (range: Range) => (range === "all" ? "all time" : `the last ${range} days`);

/** The range switch: one button per range, the current one marked. */
export function rangeActions(current: Range, link: (r: Range) => string): ActionDef[] {
  return RANGES.map((r) => ({ label: r.label, kind: "nav", to: link(r.id), current: r.id === current }));
}

export const rebuildAction: ActionDef = { label: "Rebuild index", kind: "change", cmd: "usage.rebuild", refresh: ["usage"] };

/** Opens a price file at its source so a price can be added or corrected there. */
export const pricesAction = (label: string, file?: string | null, primary?: boolean): ActionDef => ({
  label,
  kind: "launch",
  cmd: "usage.open_prices",
  args: file ? { file } : {},
  tone: primary ? "primary" : "plain",
});

export const navAction = (label: string, path: string): ActionDef => ({ label, kind: "nav", to: path });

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

/** Cost with a short warning beside it when part of the tokens has no price. */
export function CostValue({ sum }: { sum: Pick<Sum, "tokens" | "cost" | "pricedShare"> }) {
  if (sum.tokens === 0) return <span className="text-mute">No usage</span>;
  if (sum.cost == null) return <Tag tone="warn">No price</Tag>;
  return (
    <>
      {dollars(sum.cost)}
      {sum.pricedShare < 1 ? <span className="ml-1.5 text-xs font-normal text-mute">covers {percent(sum.pricedShare)} of tokens</span> : null}
    </>
  );
}

export interface Fact {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  to?: string;
}

/** One ruled row of facts: small label above, value below. Scrolls sideways on a narrow window. */
export function Facts({ facts }: { facts: Fact[] }) {
  return (
    <div className="overflow-x-auto border-b border-hair">
      <dl className="flex w-max min-w-full">
        {facts.map((f) => (
          <div key={f.label} className="border-r border-hair px-4 py-1.5 last:border-r-0">
            <dt className="text-[10px] font-bold tracking-[0.08em] whitespace-nowrap text-mute uppercase">{f.label}</dt>
            <dd className="font-semibold whitespace-nowrap">
              {f.to ? <Go to={f.to}>{f.value}</Go> : f.value}
              {f.note ? <span className="ml-1.5 text-xs font-normal text-mute">{f.note}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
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

/** The token and cost columns every breakdown table ends with. */
export function sumColumns<T extends Sum>(withShare = true): Column<T>[] {
  const cols: Column<T>[] = [
    { key: "input", header: "Input", value: (r) => r.input, cell: (r) => tokens(r.input), align: "right" },
    { key: "output", header: "Output", value: (r) => r.output, cell: (r) => tokens(r.output), align: "right" },
    { key: "cacheWrite", header: "Cache write", value: (r) => r.cacheWrite, cell: (r) => tokens(r.cacheWrite), align: "right" },
    { key: "cacheRead", header: "Cache read", value: (r) => r.cacheRead, cell: (r) => tokens(r.cacheRead), align: "right" },
    { key: "tokens", header: "Tokens", value: (r) => r.tokens, cell: (r) => tokens(r.tokens), align: "right" },
    { key: "cost", header: "Est. cost", value: (r) => r.cost, cell: (r) => (r.cost == null && r.tokens > 0 ? <Tag tone="warn">No price</Tag> : costText(r)), align: "right" },
    { key: "priced", header: "Priced", value: (r) => r.pricedShare, cell: (r) => percent(r.pricedShare), align: "right" },
  ];
  if (withShare) cols.push({ key: "share", header: "Share", value: (r) => r.share, cell: (r) => percent(r.share), align: "right" });
  return cols;
}

const requests = <T extends Sum>(): Column<T> => ({ key: "requests", header: "Requests", value: (r) => r.requests, cell: (r) => r.requests.toLocaleString(), align: "right" });
const active = <T extends Sum>(): Column<T> => ({ key: "active", header: "Active", value: (r) => r.activeSeconds, cell: (r) => (r.activeSeconds ? fmt.duration(r.activeSeconds) : ""), align: "right" });
const sessionCount = <T extends Sum>(): Column<T> => ({ key: "sessions", header: "Sessions", value: (r) => r.sessions, align: "right" });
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

export function ModelsTable({ rows, prices, empty }: { rows: ModelRow[]; prices: Prices; empty: string }) {
  const columns: Column<ModelRow>[] = [
    { key: "model", header: "Model", value: (m) => m.name },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      cell: (m) => <RowAction action={m.priced ? navAction("Open model", to.model(m.id)) : pricesAction("Add price", prices.files.length === 1 ? prices.files[0] : null, true)} />,
    },
    sessionCount(),
    requests(),
    ...sumColumns<ModelRow>().filter((c) => c.key !== "priced"),
    { key: "runtime", header: "Runtime", value: (m) => m.runtime },
    { key: "id", header: "Id", value: (m) => m.id, mono: true },
    { key: "last", header: "Last used", value: (m) => m.last, cell: (m) => fmt.ago(m.last) },
  ];
  return (
    <DataTable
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

export function ProjectsTable({ rows, empty }: { rows: ProjectRow[]; empty: string }) {
  const columns: Column<ProjectRow>[] = [
    { key: "project", header: "Project", value: (p) => p.projectName },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      cell: (p) => {
        if (p.known) return <RowAction action={navAction("Open project", to.realProject(p.project))} />;
        const link = to.project(p.project);
        return link ? <RowAction action={navAction("See usage", link)} /> : null;
      },
    },
    sessionCount(),
    requests(),
    active(),
    ...sumColumns<ProjectRow>(),
    topModel(),
    { key: "last", header: "Last used", value: (p) => p.last, cell: (p) => fmt.ago(p.last) },
    { key: "folder", header: "Folder", value: (p) => p.project, mono: true },
  ];
  return (
    <DataTable
      rows={rows}
      columns={columns}
      rowKey={(p) => p.project || "none"}
      rowTo={(p) => to.project(p.project)}
      projectOf={(p) => p.project || null}
      empty={{ title: empty }}
    />
  );
}

export function DaysTable({ rows, empty }: { rows: DayRow[]; empty: string }) {
  const used = rows.filter((d) => d.requests > 0).reverse();
  const columns: Column<DayRow>[] = [
    { key: "day", header: "Day", value: (d) => d.day, cell: (d) => dayLong(d.day) },
    { key: "suggested", header: "Suggested", plain: true, cell: (d) => <RowAction action={navAction("Open day", to.day(d.day))} /> },
    { key: "cost", header: "Est. cost", value: (d) => d.cost, cell: (d) => (d.cost == null ? <Tag tone="warn">No price</Tag> : costText(d)), align: "right" },
    sessionCount(),
    active(),
    requests(),
    ...sumColumns<DayRow>().filter((c) => c.key !== "cost"),
    topProject(),
    topModel(),
  ];
  return <DataTable rows={used} columns={columns} rowKey={(d) => d.day} rowTo={(d) => to.day(d.day)} empty={{ title: empty }} />;
}

/** A session by what it was about, or by its id when its transcript has no title. */
export const sessionName = (s: Pick<SessionRow, "id" | "title">) => s.title || `Session ${s.id.slice(0, 8)}`;

export function SessionsTable({ rows, empty, searchable }: { rows: SessionRow[]; empty: string; searchable?: boolean }) {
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
    { key: "runtime", header: "Runtime", value: (s) => s.runtimeLabel },
    topModel(),
    { key: "first", header: "Started", value: (s) => s.first, cell: (s) => fmt.dateTime(s.first) },
    { key: "last", header: "Last request", value: (s) => s.last, cell: (s) => fmt.dateTime(s.last) },
    active(),
    requests(),
    ...sumColumns<SessionRow>(),
    { key: "agents", header: "By agents", value: (s) => (s.tokens ? s.agentTokens / s.tokens : 0), cell: (s) => (s.agentTokens ? percent(s.agentTokens / s.tokens) : ""), align: "right" },
  ];
  return (
    <DataTable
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

/** The row's one next action. */
function RowAction({ action }: { action: ActionDef }) {
  return <ActionButton action={action} />;
}
