import { fieldValue, type Dataset, type Field } from "@/lib/datasets";
import type { WorkContext } from "@/lib/store";
import * as fmt from "@/lib/format";
import { contextNarrows, drawnAs, groupFieldOf, lastDays, measureLabel, measureOf, nameFieldOf, panelRows, shareGroups, tableFields, totalOf, type Panel, type View } from "./types";

/**
 * A view as Markdown, for `views.export`: per panel a heading, then a table of the rows it shows (at most
 * 200), or its numbers for a count, by-day or share panel. The core adds the front matter and writes it.
 */

export const EXPORT_CAP = 200;

/** One value as the cell of a Markdown table: one line, pipes escaped. */
export function mdCell(v: unknown): string {
  if (v == null || v === "") return "–";
  return String(v).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim() || "–";
}

/** A field's value as text a person reads: money, sizes and dates in words. */
export function showValue(row: unknown, f: Field): string {
  const v = fieldValue(row, f);
  if (v == null) return "";
  // A number that names something (a port, a pid) is written as it is, without a thousands separator.
  if (typeof v === "number") return f.kind === "id" ? String(v) : showAmount(v, f);
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (f.kind === "date") return fmt.dateTime(v);
  return v;
}

/** A number as a person reads it, in the kind of the field it came from (rows when there is none). */
export function showAmount(n: number, f: Field | undefined): string {
  if (f?.kind === "money") return fmt.money(n);
  if (f?.kind === "bytes") return fmt.bytes(n);
  if (f?.kind === "duration") return fmt.duration(n);
  return n.toLocaleString();
}

export function mdTable(headers: string[], rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.map(mdCell).join(" | ")} |`;
  return [line(headers), `| ${headers.map(() => "---").join(" | ")} |`, ...rows.map(line)].join("\n");
}

/** What the export needs about a panel: its dataset (or none when unknown) and the answer read for it. */
export interface PanelData {
  panel: Panel;
  dataset?: Dataset;
  answer?: unknown;
  error?: string;
}

/** `filterToContext` is the header's "show only" switch, as the screen has it, so the file holds the rows on screen. */
export function panelMarkdown({ panel, dataset: d, answer, error }: PanelData, ctx: WorkContext | null, now = new Date(), filterToContext = false): string {
  if (!d) return `## ${panel.dataset}\n\nThis panel's data source (${panel.dataset}) is not available any more.`;
  const head = `## ${d.title}`;
  if (error) return `${head}\n\nCould not be read: ${error}`;
  const all = d.rows(answer);
  const rows = panelRows(d, panel, all, ctx, filterToContext);
  const notes: string[] = [];
  if (panel.filter?.text) notes.push(`rows containing "${panel.filter.text}"`);
  if (ctx && contextNarrows(d, panel, ctx, filterToContext)) notes.push(`only ${ctx.name}`);
  if (panel.filter?.day) notes.push(`on ${panel.filter.day}`);
  if (panel.filter?.value != null) notes.push(`${groupFieldOf(d, panel)?.label ?? "value"} is ${panel.filter.value}`);
  else if (panel.filter?.others) notes.push(`${groupFieldOf(d, panel)?.label ?? "value"} outside the top five`);
  const intro = `${d.about}${notes.length ? ` Filtered: ${notes.join(", ")}.` : ""}`;
  const show = drawnAs(panel);
  if (show === "count") return `${head}\n\n${intro}\n\n${mdTable(["Data", "Rows"], [[d.title, String(rows.length)]])}`;
  if (show === "byDay" && d.dateField) {
    const m = measureOf(d, panel);
    const days = lastDays(rows, d.dateField, 30, now, m).filter((x) => x.count > 0);
    const label = measureLabel(m);
    return `${head}\n\n${intro} ${label} by day, last 30 days.\n\n${days.length ? mdTable(["Day", label], days.map((x) => [x.day, showAmount(x.amount, m)])) : "No rows in the last 30 days."}`;
  }
  if (show === "share") {
    const g = groupFieldOf(d, panel);
    if (g) {
      const m = measureOf(d, panel);
      const label = measureLabel(m);
      const { groups } = shareGroups(d, panel, rows);
      const total = totalOf(rows, m) || 1;
      return `${head}\n\n${intro} ${label} by ${g.label}.\n\n${mdTable([g.label, label, "Share"], groups.map((x) => [x.value, showAmount(x.amount, m), `${Math.round((x.amount / total) * 100)}%`]))}`;
    }
  }
  const fields = show === "list" ? [nameFieldOf(d)] : tableFields(d, panel);
  const cap = show === "list" ? Math.min(panel.limit ?? 8, EXPORT_CAP) : EXPORT_CAP;
  const shown = rows.slice(0, cap);
  const more = rows.length > shown.length ? `\n\nShowing ${shown.length} of ${rows.length} rows.` : "";
  if (!rows.length) return `${head}\n\n${intro}\n\nNo rows.`;
  return `${head}\n\n${intro}\n\n${mdTable(fields.map((f) => f.label), shown.map((r) => fields.map((f) => showValue(r, f))))}${more}`;
}

export function viewMarkdown(view: View, panels: PanelData[], ctx: WorkContext | null, now = new Date(), filterToContext = false): string {
  const top = [`# ${view.name}`, view.about, `Read ${now.toLocaleString()}.`].filter(Boolean).join("\n\n");
  return [top, ...panels.map((p) => panelMarkdown(p, ctx, now, filterToContext))].join("\n\n") + "\n";
}
