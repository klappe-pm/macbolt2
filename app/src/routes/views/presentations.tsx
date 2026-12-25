import type { ReactNode } from "react";
import { ActionButton, Bars, DataTable, Donut, Empty, Go, Mono, fmt, type Column } from "@/components/bolt";
import { fieldValue, pick, type Dataset, type Field } from "@/lib/datasets";
import { ALL_ITEMS } from "@/app/nav";
import { showAmount, showValue } from "./export";
import {
  DEFAULT_LIMIT, OTHERS, drawnAs, groupFieldOf, lastDays, measureLabel, measureOf, nameFieldOf, narrowed, shareGroups, showBlocked, tableFields,
  type Panel, type PanelFilter,
} from "./types";

/**
 * The five ways a panel draws its rows. Each gets the rows the panel stands on (`panelRows`) and drills:
 * a row opens its record; a count opens the list screen, and when a filter narrows it, "Show these rows" first
 * turns the panel into the table of exactly the rows counted; a bar or a slice (also "All others") turns the panel
 * into the table of those rows. The pick is part of the panel's filter, so it is saved; "Clear" goes back.
 */

type AnyRow = Record<string, unknown>;

export interface ShowProps {
  dataset: Dataset;
  panel: Panel;
  rows: AnyRow[];
  viewId: string;
  readAt?: number;
  onChange: (next: Panel) => void;
  /** The header context the rows were narrowed to (`contextNarrows`), so an empty table says why. */
  contextName?: string;
}

/** What an empty table or list says: its filter, the context it keeps to, or what the data is. */
function emptyOf(d: Dataset, panel: Panel, contextName: string | undefined): { title: string; body: string } {
  if (panel.filter?.text) return { title: `No ${d.title.toLowerCase()} to show`, body: "Nothing matches this panel's filter." };
  if (contextName)
    return {
      title: `No ${d.title.toLowerCase()} in ${contextName}`,
      body: panel.filter?.contextOnly
        ? `This panel keeps to ${contextName}. Turn off This context only in its Filter to see the rest.`
        : `Rows of other projects are hidden. Use “show all” beside the row count to see them.`,
    };
  return { title: `No ${d.title.toLowerCase()} to show`, body: d.about };
}

const RIGHT =new Set(["number", "money", "bytes", "duration"]);

/** How one field of a row is drawn: the name links to the record, dates read as "2h ago", the rest as `showValue`. */
export function fieldColumn(d: Dataset, f: Field, isName: boolean): Column<AnyRow> {
  const right = f.numeric || RIGHT.has(f.kind);
  return {
    key: f.key,
    header: f.label,
    align: right ? "right" : undefined,
    mono: f.mono,
    hideBlank: !isName,
    value: (r) => fieldValue(r, f),
    cell: (r): ReactNode => {
      if (isName) {
        const text = showValue(r, f) || "–";
        const to = d.detailTo?.(r);
        return <span className="font-bold">{to ? <Go to={to}>{text}</Go> : text}</span>;
      }
      const raw = pick(r, f.key);
      if (raw == null || raw === "") return null;
      if (Array.isArray(raw)) return raw.every((x) => typeof x !== "object") ? raw.join(", ") : String(raw.length);
      if (f.kind === "date") return <span title={fmt.dateTime(raw as string)}>{fmt.ago(raw as string)}</span>;
      const text = showValue(r, f);
      return f.mono ? <Mono>{text}</Mono> : <span className={right ? "tabular-nums" : undefined}>{text}</span>;
    },
  };
}

/** The name of a dataset's list screen, as the sidebar says it: "Running", "Pull requests". */
export function listName(d: Dataset): string {
  const path = d.listTo.split(/[?#]/)[0];
  return ALL_ITEMS.find((i) => i.to === path)?.label ?? d.title;
}

/** What a panel's filter narrows the rows to, in words: `containing "vite", this context only`. */
export function filterWords(d: Dataset, panel: Panel): string {
  const f: PanelFilter = panel.filter ?? {};
  const g = f.value != null || f.others ? groupFieldOf(d, panel) : undefined;
  return [
    f.text ? `containing "${f.text}"` : "",
    f.contextOnly ? "this context only" : "",
    f.day ? `on ${fmt.day(f.day)}` : "",
    f.value != null ? `${g?.label ?? "value"} is ${f.value}` : "",
    f.others ? `${g?.label ?? "value"} outside the top five` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** Says what a picked day or value narrowed the panel to, with the way back to the chart. */
function Picked({ label, onClear, clear }: { label: string; onClear: () => void; clear: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 border-b border-hair px-4 py-1 text-xs text-mute">
      <span>{label}</span>
      <button type="button" onClick={onClear} className="underline decoration-mute/60 underline-offset-2 hover:text-act hover:decoration-act">
        {clear}
      </button>
    </div>
  );
}

export function TableShow({ dataset: d, panel, rows, viewId, onChange, contextName }: ShowProps) {
  const fields = tableFields(d, panel);
  const columns = fields.map((f, i) => fieldColumn(d, f, i === 0));
  const f = panel.filter ?? {};
  const group = groupFieldOf(d, panel);
  return (
    <>
      {panel.show === "byDay" && f.day ? (
        <Picked label={`Rows on ${fmt.day(f.day)}`} clear="Clear day" onClear={() => onChange({ ...panel, filter: { ...f, day: undefined } })} />
      ) : null}
      {panel.show === "share" && f.value != null ? (
        <Picked label={`${group?.label ?? "Value"}: ${f.value}`} clear="Clear" onClear={() => onChange({ ...panel, filter: { ...f, value: undefined } })} />
      ) : null}
      {panel.show === "share" && f.value == null && f.others ? (
        <Picked label={`${group?.label ?? "Value"}: ${OTHERS.toLowerCase()}, outside the top five`} clear="Clear" onClear={() => onChange({ ...panel, filter: { ...f, others: undefined } })} />
      ) : null}
      {panel.show === "count" && f.rows ? (
        <Picked
          label={`The ${rows.length.toLocaleString()} ${rows.length === 1 ? "row" : "rows"} counted${narrowed(f) ? `, ${filterWords(d, panel)}` : ""}`}
          clear="Back to the count"
          onClear={() => onChange({ ...panel, filter: { ...f, rows: undefined } })}
        />
      ) : null}
      <DataTable
        id={`view:${viewId}:${panel.id}`}
        rows={rows}
        columns={columns}
        rowKey={(r) => d.rowKey(r)}
        rowTo={d.detailTo ? (r) => d.detailTo?.(r) : undefined}
        tone={d.tone ? (r) => d.tone?.(r) : undefined}
        // No projectOf: `rows` are already narrowed to the header context by `panelRows`, and the panel's note says so.
        empty={emptyOf(d, panel, contextName)}
      />
    </>
  );
}

export function CountShow({ dataset: d, panel, rows, readAt, onChange }: ShowProps) {
  // With a filter the list screen would show more rows than this counts, so the counted rows are shown here first.
  const filter = narrowed(panel.filter) ? filterWords(d, panel) : "";
  const label = `${d.title}: ${rows.length}${filter ? `, ${filter}` : ""}, read ${readAt ? fmt.ago(readAt) : "now"}`;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <tbody>
          <tr aria-label={label} className="border-b border-hair">
            <th scope="row" className="px-4 py-1.5 text-left font-semibold whitespace-nowrap">
              {d.title}
            </th>
            {/* The filter's words wrap, so a long filter does not push the links off a narrow window. */}
            {filter ? <td className="min-w-24 px-2 py-1.5 text-xs text-mute">{filter}</td> : null}
            <td className="px-2 py-1.5 text-right font-bold tabular-nums">{rows.length.toLocaleString()}</td>
            <td className="px-2 py-1.5 text-xs whitespace-nowrap text-mute">read {readAt ? fmt.ago(readAt) : "now"}</td>
            <td className="px-4 py-1.5 text-right">
              <span className="inline-flex flex-wrap items-baseline justify-end gap-x-3 gap-y-1 whitespace-nowrap">
                {filter ? (
                  <button
                    type="button"
                    onClick={() => onChange({ ...panel, filter: { ...panel.filter, rows: true } })}
                    className="font-semibold text-act underline decoration-act/40 underline-offset-2 hover:decoration-act"
                  >
                    Show these rows
                  </button>
                ) : null}
                <Go to={d.listTo}>{`Open ${listName(d)}`}</Go>
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function ByDayShow({ dataset: d, panel, rows, onChange }: ShowProps) {
  if (!d.dateField) return null;
  const m = measureOf(d, panel);
  const days = lastDays(rows, d.dateField, 30, new Date(), m);
  const inRange = days.reduce((n, x) => n + x.count, 0);
  if (!inRange) return <Empty title={`No ${d.title.toLowerCase()} in the last 30 days`} body={d.about} />;
  const label = measureLabel(m);
  const format = m ? (n: number) => showAmount(n, m) : undefined;
  const sum = days.reduce((n, x) => n + x.amount, 0);
  return (
    <div>
      <Bars data={days} series={[{ key: "amount", label }]} format={format} height={180} label={`${label} by day, last 30 days`} onPick={(row) => onChange({ ...panel, filter: { ...panel.filter, day: String(row.day) } })} />
      <p className="px-4 pb-2 text-xs text-mute">
        {m ? `${label} by day: ${showAmount(sum, m)} over ${inRange.toLocaleString()} of ${rows.length.toLocaleString()} rows` : `Rows by day: ${inRange.toLocaleString()} of ${rows.length.toLocaleString()} rows`} in the last 30 days. Pick a bar to see that day's rows.
      </p>
    </div>
  );
}

export function ShareShow({ dataset: d, panel, rows, viewId, onChange }: ShowProps) {
  const g = groupFieldOf(d, panel);
  if (!g) return null;
  const m = measureOf(d, panel);
  const label = measureLabel(m);
  const format = m ? (n: number) => showAmount(n, m) : undefined;
  type Share = { value: string; count: number };
  // Largest first by what is drawn: the measure when there is one, else the row count.
  const { groups, own } = shareGroups(d, panel, rows);
  const table: Share[] = groups.map((x) => ({ value: x.value, count: x.amount }));
  const total = table.reduce((n, x) => n + x.count, 0) || 1;
  const top = table.slice(0, own).map((x) => ({ name: x.value, value: x.count }));
  const rest = table.slice(own).reduce((n, x) => n + x.count, 0);
  const slices = own < table.length ? [...top, { name: OTHERS, value: rest }] : top;
  const choose = (value: string) => onChange({ ...panel, groupBy: g.key, filter: { ...panel.filter, value, others: undefined } });
  // "All others" is every group past the top five: the panel turns into the table of their rows.
  const chooseOthers = () => onChange({ ...panel, groupBy: g.key, filter: { ...panel.filter, value: undefined, others: true } });
  return (
    <div className="@container">
      <div className="grid grid-cols-1 @xl:grid-cols-2">
        <Donut data={slices} height={200} format={format} label={`${label} by ${g.label}`} onPick={(name) => (name === OTHERS && own < table.length ? chooseOthers() : choose(name))} />
        <DataTable<Share> id={`view:${viewId}:${panel.id}:share`}
          rows={table}
          rowKey={(r) => r.value}
          onRowClick={(r) => choose(r.value)}
          searchable={false}
          columns={[
            { key: "value", header: g.label, value: (r) => r.value, cell: (r) => <span className="font-bold">{r.value}</span> },
            { key: "count", header: label, align: "right", value: (r) => r.count, cell: (r) => <span className="tabular-nums">{showAmount(r.count, m)}</span> },
            { key: "share", header: "Share", align: "right", value: (r) => r.count / total, cell: (r) => `${Math.round((r.count / total) * 100)}%` },
          ]}
          empty={{ title: "No rows to group", body: d.about }}
        />
      </div>
    </div>
  );
}

export function ListShow({ dataset: d, panel, rows, viewId, contextName }: ShowProps) {
  const limit = panel.limit ?? DEFAULT_LIMIT;
  const shown = rows.slice(0, limit);
  const name = fieldColumn(d, nameFieldOf(d), true);
  const columns: Column<AnyRow>[] = [name];
  if (d.detailTo) {
    columns.push({
      key: "suggested",
      header: "Suggested",
      plain: true,
      cell: (r) => {
        const to = d.detailTo?.(r);
        return to ? <ActionButton action={{ label: "Open", kind: "nav", to, subject: String(fieldValue(r, nameFieldOf(d)) ?? "") }} /> : null;
      },
    });
  }
  return (
    <>
      <DataTable id={`view:${viewId}:${panel.id}:list`} rows={shown} columns={columns} rowKey={(r) => d.rowKey(r)} rowTo={d.detailTo ? (r) => d.detailTo?.(r) : undefined} tone={d.tone ? (r) => d.tone?.(r) : undefined} searchable={false} empty={emptyOf(d, panel, contextName)} />
      {rows.length > shown.length ? (
        <p className="px-4 py-1 text-xs text-mute">
          The first {shown.length} of {rows.length.toLocaleString()}. <Go to={d.listTo}>See them all</Go>
        </p>
      ) : null}
    </>
  );
}

/** Draws a panel the way it is set to, or as the table of a picked day or value. */
export function Presentation(props: ShowProps) {
  // A saved panel may ask for a chart its data cannot draw (a field was renamed): it shows as a table.
  switch (showBlocked(props.dataset, props.panel.show) ? "table" : drawnAs(props.panel)) {
    case "count":
      return <CountShow {...props} />;
    case "byDay":
      return <ByDayShow {...props} />;
    case "share":
      return <ShareShow {...props} />;
    case "list":
      return <ListShow {...props} />;
    default:
      return <TableShow {...props} />;
  }
}
