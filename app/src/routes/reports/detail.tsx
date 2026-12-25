import { useMemo } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import {
  ActionButton, CodeEditor, DataTable, Empty, FieldTable, Loading, Page, Problem, Section, Split, fmt, useCall,
  type Column, type FieldRow,
} from "@/components/bolt";
import { Prose } from "@/components/bolt/markdown";
import { ProjectLink, ReportPath, openReport, reportTo, revealReport, whenText, withoutFrontMatter } from "./parts";
import type { ReportDetail, ReportFormat } from "./types";

const crumbs = [{ to: "/reports", label: "Reports" }];
const FORMAT: Record<ReportFormat, string> = { markdown: "Markdown", json: "JSON", jsonl: "JSON lines", text: "Text" };
/** The most columns a JSON-lines table shows: the first keys met, in the order they come. */
const MAX_COLUMNS = 12;
/** A line that is not an object (a string, a number, a line that is not JSON) shows here. */
const LINE = "(line)";

type Line = { n: number; value: unknown };

const cellText = (v: unknown): string => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Columns from the union of the rows' keys, first 12. */
function lineColumns(rows: Line[]): Column<Line>[] {
  const keys: string[] = [];
  let plain = false;
  for (const { value } of rows) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const k of Object.keys(value)) if (!keys.includes(k)) keys.push(k);
    } else plain = true;
  }
  const all = plain ? [LINE, ...keys] : keys;
  return all.slice(0, MAX_COLUMNS).map((k) => ({
    key: k,
    header: k === LINE ? "Line" : k,
    value: ({ value }) => {
      if (k === LINE) return value && typeof value === "object" && !Array.isArray(value) ? "" : cellText(value);
      const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>)[k] : undefined;
      const text = cellText(v);
      return typeof v === "number" ? v : text;
    },
    mono: true,
  }));
}

/** Terminal colour and cursor codes, which a saved program log keeps and a page cannot draw. */
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** JSON as it is, laid out when it parses. */
function prettyJson(text: string, truncated: boolean): string {
  if (truncated) return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function Content({ d, raw }: { d: ReportDetail; raw: boolean }) {
  const lines = useMemo<Line[]>(() => (d.rows ?? []).map((value, i) => ({ n: i, value })), [d.rows]);
  const columns = useMemo(() => lineColumns(lines), [lines]);

  if (!d.text.trim()) {
    return <Empty title="This file is empty" body="It exists but holds no text yet." />;
  }
  if (d.format === "markdown") {
    return (
      <div className="max-w-[75ch] px-4 py-3">
        <Prose text={withoutFrontMatter(d.text)} />
      </div>
    );
  }
  if (d.format === "json") {
    return <CodeEditor value={prettyJson(d.text, d.truncated)} language="json" readOnly height="70vh" />;
  }
  if (d.format === "jsonl" && !raw) {
    return (
      <DataTable id="report.lines"
        rows={lines}
        columns={columns}
        rowKey={(l) => String(l.n)}
        empty={{ title: "No lines could be read", body: "The file has text but no line in its last part could be read." }}
      />
    );
  }
  return (
    <pre className="overflow-x-auto px-4 py-3 font-mono text-xs whitespace-pre-wrap break-words" aria-label="File text" tabIndex={0}>
      {d.text.replace(ANSI, "")}
    </pre>
  );
}

export function ReportDetailScreen() {
  const { id } = useParams();
  const path = fmt.dec(id);
  const [params] = useSearchParams();
  const raw = params.get("raw") === "1";
  const q = useCall<ReportDetail>("reports.get", { path });
  const d = q.data;
  const name = path.split("/").pop() || path;

  if (q.isLoading) {
    return (
      <Page title={name} crumbs={crumbs}>
        <Loading what="Reading the report" />
      </Page>
    );
  }
  if (q.error || !d) {
    return (
      <Page title={name} crumbs={crumbs}>
        <Problem title="This report could not be read" error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }

  const report = { id: d.id, title: d.title, path: d.path };
  // The file itself, by its name: the full path is the Path row's value, and the link's title.
  const source = <ReportPath report={report}>{d.path.split("/").pop()}</ReportPath>;
  const front = Object.entries(d.frontMatter ?? {});
  const dated = d.frontMatter?.["date-created"] ? "date-created in the front matter" : d.frontMatter?.date ? "date in the front matter" : "the file's modification time";

  const rows: FieldRow[] = [
    { field: "Kind", value: d.kind, source: "reports.list" },
    { field: "Project", value: <ProjectLink row={d} />, source: d.project ? "the known project the file is in" : undefined },
    { field: "Written", value: <span title={d.when}>{whenText(d.when)}</span>, source: dated },
    { field: "Size", value: fmt.bytes(d.size), source },
    { field: "Lines", value: d.lines.toLocaleString(), source },
    { field: "Format", value: FORMAT[d.format] ?? d.format, source: "the file's extension" },
    ...(d.producer ? [{ field: "Producer", value: d.producer, source: "reports.list" }] : []),
    { field: "Path", value: <ReportPath report={report} className="font-semibold break-all" />, source: "reports.list" },
  ];

  const shownRows = d.rows?.length ?? 0;
  const cut =
    d.format === "jsonl" && !raw && shownRows < d.lines
      ? `Showing the last ${shownRows.toLocaleString()} of ${d.lines.toLocaleString()} lines. Open it in the editor for the rest.`
      : d.truncated
        ? "Only the first 512 KB is shown. Open it in the editor for the rest."
        : null;

  const toggle =
    d.format === "jsonl"
      ? raw
        ? { label: "Show table", kind: "nav" as const, to: reportTo(d) }
        : { label: "Show raw", kind: "nav" as const, to: `${reportTo(d)}?raw=1` }
      : null;

  return (
    <Page
      title={d.title}
      sub={`${d.kind}${d.projectName ? ` in ${d.projectName}` : ""}, written ${whenText(d.when)}.`}
      crumbs={crumbs}
      actions={[{ ...openReport(report, "Open in editor"), tone: "primary" }, revealReport(report)]}
    >
      <Split
        id="/reports/:id"
        main={
          <Section
            title={d.format === "jsonl" && !raw ? "Lines" : "Content"}
            note={
              <>
                <span>{d.format === "jsonl" && !raw ? `${shownRows.toLocaleString()} read` : `${d.lines.toLocaleString()} lines`}</span>
                {toggle ? <ActionButton action={toggle} /> : null}
              </>
            }
          >
            {cut ? (
              <p className="border-b border-hair bg-warn-soft/70 px-4 py-1.5 text-xs text-warn-soft-on" role="note">
                {cut}
              </p>
            ) : null}
            <Content d={d} raw={raw} />
          </Section>
        }
        side={
          <>
            <Section title="Report">
              <FieldTable rows={rows} />
            </Section>
            {front.length ? (
              <Section title="Front matter" note={`${front.length} fields`}>
                <FieldTable rows={front.map(([k, v]) => ({ key: `fm-${k}`, field: k, value: v, source }))} />
              </Section>
            ) : null}
          </>
        }
      />
    </Page>
  );
}
