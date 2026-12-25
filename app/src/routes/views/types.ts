import { byDay, byValue, fieldValue, pick, type Dataset, type Field } from "@/lib/datasets";
import { inContext, type WorkContext } from "@/lib/store";
import * as fmt from "@/lib/format";

/**
 * Views: the shapes `views.*` sends (crates/bolt-core/src/domains/views.rs) and the pure operations on
 * them. Everything here is plain data so the screens, the Markdown export and the tests agree.
 */

export type Show = "table" | "count" | "byDay" | "share" | "list";

/** A panel's filter. Free-form JSON to the core; these are the parts this page writes. */
export interface PanelFilter {
  /** Plain text matched against the row's text. */
  text?: string;
  /** Only rows of the header's context. */
  contextOnly?: boolean;
  /** A day picked on the by-day chart ("2026-12-24"): the panel shows that day's rows as a table. */
  day?: string;
  /** A value picked on the share chart: the panel shows those rows as a table. */
  value?: string;
  /** The share chart's "All others" slice was picked: the panel shows the rows outside the top five groups as a table. */
  others?: boolean;
  /** "Show these rows" on a count: the panel shows the rows it counted as a table. */
  rows?: boolean;
}

/** True when the filter narrows the rows, so the dataset's list screen would show more than the panel counts. */
export function narrowed(f: PanelFilter | undefined): boolean {
  return !!f && (!!f.text?.trim() || !!f.contextOnly || !!f.day || f.value != null || !!f.others);
}

/** The filter with every pick taken off (a day, a value, "All others", "Show these rows"): what a change of Show as or Group by keeps. */
export function withoutPicks(f: PanelFilter | undefined): PanelFilter | undefined {
  if (!f) return undefined;
  const { day: _day, value: _value, others: _others, rows: _rows, ...kept } = f;
  return kept;
}

export interface Panel {
  id: string;
  dataset: string;
  show: Show;
  fields?: string[];
  filter?: PanelFilter;
  groupBy?: string;
  limit?: number;
  layoutId?: string;
}

export interface Row {
  id: string;
  /** `react-resizable-panels` sizes by panel id. */
  layout: Record<string, number>;
  panels: Panel[];
}

export interface View {
  id: string;
  name: string;
  about: string;
  context?: unknown;
  rows: Row[];
  created: string;
  updated: string;
  /** One of the four views MacBolt ships; not in the file until a copy is saved. */
  builtIn?: boolean;
}

export interface ViewsList {
  views: View[];
  path?: string;
  available?: boolean;
  reason?: string;
}

export interface SaveAnswer {
  done?: boolean;
  ok?: boolean;
  dryRun?: boolean;
  id?: string;
  view?: View;
  message?: string;
  preview?: { effect: string; command: string; destructive: boolean };
}

/** The ids of the views the core ships. `views.list` only shows them while nothing is saved; `views.get` always answers. */
export const STARTER_IDS = ["default-agents", "default-costs", "default-drift", "default-running"];

export const SHOW_LABEL: Record<Show, string> = { table: "Table", count: "Count", byDay: "By day", share: "Share", list: "List" };
export const SHOWS: Show[] = ["table", "count", "byDay", "share", "list"];

/** Rows a panel shows at most in a list. */
export const DEFAULT_LIMIT = 8;
/** Panels in a row before "Add panel" starts a new row. */
export const ROW_MAX = 3;

export const viewTo = (id: string) => `/views/${fmt.enc(id)}`;
export const panelCount = (v: View) => v.rows.reduce((n, r) => n + r.panels.length, 0);

/** An id the core keeps as it is: letters, digits, `.`, `_`, `-`, at most 80. */
export function freshId(prefix: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  for (let n = 1; ; n++) {
    const id = `${prefix}-${n}`;
    if (!used.has(id)) return id;
  }
}

/** Every row and panel id in a view: the core wants them unique across both. */
export const idsOf = (v: View) => v.rows.flatMap((r) => [r.id, ...r.panels.map((p) => p.id)]);

/** A name no saved view has yet: `name`, then "name copy", "name copy 3"… */
export function freeName(name: string, saved: View[]): string {
  const taken = (n: string) => saved.some((v) => !v.builtIn && v.name.toLowerCase() === n.toLowerCase());
  if (!taken(name)) return name;
  for (let n = 2; ; n++) {
    const next = n === 2 ? `${name} copy` : `${name} copy ${n}`;
    if (!taken(next)) return next;
  }
}

/**
 * A starter turned into a view of its own: no id (the core gives one), not built in, a free name. `resolve`
 * gives the dataset id a panel really uses (through the alias table); a panel it finds nothing for is left out.
 */
export function copyOf(view: View, saved: View[], resolve: (dataset: string) => string | undefined = (d) => d): View {
  const { builtIn: _drop, ...rest } = view;
  const rows = rest.rows
    .map((r) => {
      const panels = r.panels.flatMap((p) => {
        const dataset = resolve(p.dataset);
        return dataset ? [{ ...p, dataset }] : [];
      });
      return { ...r, panels, layout: panels.length === r.panels.length ? r.layout : {} };
    })
    .filter((r) => r.panels.length);
  return { ...rest, id: "", name: freeName(view.name, saved), rows };
}

// ── Datasets ──────────────────────────────────────────────────────────────────

/**
 * The built-in views name some datasets before their domain had them. Each id maps to the ids to try,
 * in order; the first one the registry has wins. An id that maps to nothing is left out of the view and said so.
 */
export const ALIASES: Record<string, string[]> = {
  "agents.live": ["agents.live", "agents.list", "agents.sessions", "running.agents"],
  "agents.events": ["agents.events", "agents.timeline", "agents.hookEvents"],
};

/** The dataset a panel names, through the alias table. Reads the list it is given, so tests and screens agree. */
export function resolveDataset(id: string, all: Dataset[]): Dataset | undefined {
  for (const want of ALIASES[id] ?? [id]) {
    const d = all.find((x) => x.id === want);
    if (d) return d;
  }
  return all.find((x) => x.id === id);
}

export const fieldOf = (d: Dataset, key: string | undefined): Field | undefined => (key ? d.fields.find((f) => f.key === key) : undefined);
export const groupFields = (d: Dataset) => d.fields.filter((f) => f.groupable);
export const groupFieldOf = (d: Dataset, p: Panel) => fieldOf(d, p.groupBy) ?? groupFields(d)[0];
export const nameFieldOf = (d: Dataset): Field => fieldOf(d, d.nameField) ?? { key: d.nameField, label: "Name", kind: "text" };

/** The fields a table panel shows: the chosen ones in their order, else the first six that are not secondary. Name first. */
export function tableFields(d: Dataset, p: Panel): Field[] {
  const name = nameFieldOf(d);
  const chosen = p.fields?.map((k) => fieldOf(d, k)).filter((f): f is Field => !!f);
  const rest = chosen?.length ? chosen : d.fields.filter((f) => !f.secondary).slice(0, 6);
  return [name, ...rest.filter((f) => f.key !== name.key)];
}

/** Why a presentation cannot be used for a dataset, or nothing. */
export function showBlocked(d: Dataset, show: Show): string | undefined {
  if (show === "byDay" && !d.dateField) return `${d.title} has no date to group by day.`;
  if (show === "share" && !groupFields(d).length) return `${d.title} has no field to group by.`;
  return undefined;
}

/** The day a row falls on, as `byDay` counts it. */
export function dayOf(row: unknown, dateField: string): string | undefined {
  return byDay([row], dateField)[0]?.day;
}

/** The text of a row a plain filter is matched against: every field's value. */
export function rowText(d: Dataset, row: unknown): string {
  return d.fields.map((f) => fieldValue(row, f)).filter((v) => v != null).join(" ").toLowerCase();
}

/**
 * True when the header context narrows a panel's rows: a context is set, the rows belong to projects, and either
 * the header's "show only" switch (`filterToContext`, the one every table follows) or the panel's own
 * "This context only" is on.
 */
export function contextNarrows(d: Dataset, p: Panel, ctx: WorkContext | null, filterToContext: boolean): boolean {
  return !!ctx && !!d.projectField && (filterToContext || !!p.filter?.contextOnly);
}

/**
 * The rows a panel stands on: its text filter, the header context (as every table narrows to it, see
 * `contextNarrows`), then a picked day or value. Every presentation, the note's count and the Markdown export use
 * this, so they agree; the panel's table is given these rows and does not narrow them again.
 */
export function panelRows(d: Dataset, p: Panel, rows: unknown[], ctx: WorkContext | null, filterToContext = false): unknown[] {
  const f = p.filter ?? {};
  const text = f.text?.trim().toLowerCase();
  const group = f.value != null || f.others ? groupFieldOf(d, p) : undefined;
  const scoped = contextNarrows(d, p, ctx, filterToContext);
  const base = rows.filter((r) => {
    if (text && !rowText(d, r).includes(text)) return false;
    if (scoped && d.projectField && !inContext(pick(r, d.projectField) as string | undefined, ctx, true)) return false;
    if (f.day && d.dateField && dayOf(r, d.dateField) !== f.day) return false;
    return true;
  });
  if (!group) return base;
  const valueOf = (r: unknown) => String(fieldValue(r, group) ?? "–");
  if (f.value != null) return base.filter((r) => valueOf(r) === f.value);
  // "All others": the groups the chart does not draw as their own slice, ranked over the same rows the chart drew.
  const { groups, own } = shareGroups(d, p, base);
  const top = new Set(groups.slice(0, own).map((g) => g.value));
  return base.filter((r) => !top.has(valueOf(r)));
}

/** The share chart's name for the slice of every group past the top five. */
export const OTHERS = "All others";

/** One group of a share panel: its value, its rows and what they add up to. */
export interface ShareGroup {
  value: string;
  rows: unknown[];
  amount: number;
}

/**
 * A share panel's groups, largest first by what is drawn (the measure, else the row count), and how many of them
 * get a slice of their own: all of them up to six, else the top five, the rest being "All others". The chart,
 * the export and the "All others" pick all rank with this, so they agree.
 */
export function shareGroups(d: Dataset, p: Panel, rows: unknown[]): { groups: ShareGroup[]; own: number } {
  const g = groupFieldOf(d, p);
  if (!g) return { groups: [], own: 0 };
  const m = measureOf(d, p);
  const groups = byValue(rows, g)
    .map((x) => ({ value: x.value, rows: x.rows, amount: totalOf(x.rows, m) }))
    .sort((a, b) => b.amount - a.amount);
  return { groups, own: groups.length > 6 ? 5 : groups.length };
}

/** What a panel draws now: a picked day or value turns any chart into the table of those rows. */
export function drawnAs(p: Panel): Show {
  const f = p.filter;
  if ((p.show === "byDay" && f?.day) || (p.show === "share" && (f?.value != null || f?.others)) || (p.show === "count" && f?.rows)) return "table";
  return p.show;
}

/**
 * The field a by-day or share panel adds up: the panel's first chosen field when it is a number, else the
 * dataset's first money field that is an amount (not a rate such as "In $/M"). None: rows are counted. This is
 * what makes "Spend by day" sum the estimated cost, since `usage.byDay` has one row per day.
 */
export function measureOf(d: Dataset, p: Panel): Field | undefined {
  const chosen = fieldOf(d, p.fields?.[0]);
  if (chosen && chosen.key !== d.nameField && (chosen.numeric || NUMBER_KINDS.has(chosen.kind))) return chosen;
  return d.fields.find((f) => f.kind === "money" && !f.secondary && !f.label.includes("/"));
}

const NUMBER_KINDS = new Set(["number", "money", "bytes", "duration"]);

/** What one row adds to a bar or a slice: its measure, or 1 when rows are counted. */
export function amountOf(row: unknown, measure: Field | undefined): number {
  if (!measure) return 1;
  const v = fieldValue(row, measure);
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** The total of some rows: their measure added up, or how many there are. */
export const totalOf = (rows: unknown[], measure: Field | undefined): number => rows.reduce<number>((n, r) => n + amountOf(r, measure), 0);

/** What a bar or slice stands for, in words: "Est. cost" or "Rows". */
export const measureLabel = (measure: Field | undefined) => measure?.label ?? "Rows";

/**
 * The last `n` days ending today, oldest first, each with how many rows fall on it and their `amount`: the
 * measure added up, or the same as `count` when rows are counted.
 */
export function lastDays<T>(rows: T[], dateField: string, n = 30, now = new Date(), measure?: Field): { day: string; count: number; amount: number }[] {
  const groups = new Map(byDay(rows, dateField).map((g) => [g.day, g.rows]));
  const out: { day: string; count: number; amount: number }[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const these = groups.get(day) ?? [];
    out.push({ day, count: these.length, amount: totalOf(these, measure) });
  }
  return out;
}

// ── Arranging ─────────────────────────────────────────────────────────────────

/** Where a panel is: its row's index and its own. */
export function locate(v: View, panelId: string): { r: number; i: number } | undefined {
  for (let r = 0; r < v.rows.length; r++) {
    const i = v.rows[r].panels.findIndex((p) => p.id === panelId);
    if (i >= 0) return { r, i };
  }
  return undefined;
}

/** Even sizes for a row's panels: what a row starts from after a panel comes or goes. */
export const evenLayout = (panels: Panel[]): Record<string, number> =>
  Object.fromEntries(panels.map((p) => [p.id, Math.round((100 / panels.length) * 1000) / 1000]));

/** Drops empty rows and gives every row whose panels changed an even layout. */
function settle(before: View, rows: Row[]): View {
  const old = new Map(before.rows.map((r) => [r.id, r.panels.map((p) => p.id).join(",")]));
  const kept = rows
    .filter((r) => r.panels.length)
    .map((r) => (old.get(r.id) === r.panels.map((p) => p.id).join(",") ? r : { ...r, layout: evenLayout(r.panels) }));
  return { ...before, rows: kept };
}

export function updatePanel(v: View, panelId: string, change: (p: Panel) => Panel): View {
  return { ...v, rows: v.rows.map((r) => ({ ...r, panels: r.panels.map((p) => (p.id === panelId ? change(p) : p)) })) };
}

export function removePanel(v: View, panelId: string): View {
  return settle(v, v.rows.map((r) => ({ ...r, panels: r.panels.filter((p) => p.id !== panelId) })));
}

/** Adds a panel at the end of the last row, or on a new row when the last is full. */
export function addPanel(v: View, dataset: string): { view: View; panelId: string } {
  const ids = idsOf(v);
  const panelId = freshId("panel", ids);
  const panel: Panel = { id: panelId, dataset, show: "table" };
  const last = v.rows[v.rows.length - 1];
  if (last && last.panels.length < ROW_MAX) {
    return { view: settle(v, v.rows.map((r) => (r === last ? { ...r, panels: [...r.panels, panel] } : r))), panelId };
  }
  const row: Row = { id: freshId("row", [...ids, panelId]), layout: {}, panels: [panel] };
  return { view: settle(v, [...v.rows, row]), panelId };
}

export type Move = "left" | "right" | "newRow" | "up" | "down";

/** Why a move cannot be made from where the panel is, or nothing. */
export function moveBlocked(v: View, panelId: string, move: Move): string | undefined {
  const at = locate(v, panelId);
  if (!at) return "This panel is not on the view.";
  const row = v.rows[at.r];
  if (move === "left" && at.i === 0) return "It is already first in its row.";
  if (move === "right" && at.i === row.panels.length - 1) return "It is already last in its row.";
  if (move === "newRow" && row.panels.length === 1) return "It is already alone in its row.";
  if (move === "up" && at.r === 0) return "It is already in the top row.";
  if (move === "down" && at.r === v.rows.length - 1 && row.panels.length === 1) return "It is already alone in the bottom row.";
  return undefined;
}

/** The keyboard way to arrange: the same places a drag can reach. */
export function movePanel(v: View, panelId: string, move: Move): View {
  const at = locate(v, panelId);
  if (!at || moveBlocked(v, panelId, move)) return v;
  const panel = v.rows[at.r].panels[at.i];
  if (move === "left" || move === "right") {
    const panels = [...v.rows[at.r].panels];
    const to = move === "left" ? at.i - 1 : at.i + 1;
    [panels[at.i], panels[to]] = [panels[to], panels[at.i]];
    return settle(v, v.rows.map((r, i) => (i === at.r ? { ...r, panels } : r)));
  }
  const without = v.rows.map((r, i) => (i === at.r ? { ...r, panels: r.panels.filter((p) => p.id !== panelId) } : r));
  if (move === "newRow" || (move === "down" && at.r === v.rows.length - 1)) {
    const row: Row = { id: freshId("row", idsOf(v)), layout: {}, panels: [panel] };
    return settle(v, [...without.slice(0, at.r + 1), row, ...without.slice(at.r + 1)]);
  }
  const target = move === "up" ? at.r - 1 : at.r + 1;
  return settle(v, without.map((r, i) => (i === target ? { ...r, panels: [...r.panels, panel] } : r)));
}

/** A drag's drop: the panel goes into `rowId` at `index` (the end when undefined). */
export function placePanel(v: View, panelId: string, rowId: string, index?: number): View {
  const at = locate(v, panelId);
  if (!at) return v;
  const panel = v.rows[at.r].panels[at.i];
  const rows = v.rows.map((r) => ({ ...r, panels: r.panels.filter((p) => p.id !== panelId) }));
  const target = rows.find((r) => r.id === rowId);
  if (!target) return v;
  const i = index == null ? target.panels.length : Math.max(0, Math.min(index, target.panels.length));
  target.panels = [...target.panels.slice(0, i), panel, ...target.panels.slice(i)];
  return settle(v, rows);
}
