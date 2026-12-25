import { useId } from "react";
import { ActionButton, DataTable, Go, Loading, Page, Problem, Section, fmt, useCall, type Column, type TabDef } from "@/components/bolt";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { inContext, useUi } from "@/lib/store";
import { Chips, FilterBar, useFilters } from "@/routes/planning/shared";
import { filled } from "../filled";
import { Notes, ProjectLink, ReportPath, openReport, reportTo, sourceSuggested, whenText } from "./parts";
import { SourcesTable } from "./sources";
import type { ReportRow, ReportSource, ReportsList } from "./types";

const columns: Column<ReportRow>[] = [
  { key: "title", header: "Title", value: (r) => r.title, cell: (r) => <Go to={reportTo(r)} className="line-clamp-2">{r.title}</Go> },
  { key: "suggested", header: "Suggested", value: () => "Open", cell: (r) => <ActionButton action={openReport(r)} />, plain: true },
  { key: "kind", header: "Kind", value: (r) => r.kind },
  { key: "project", header: "Project", value: (r) => r.projectName, cell: (r) => <ProjectLink row={r} /> },
  { key: "when", header: "When", value: (r) => r.when, cell: (r) => <span title={r.when}>{whenText(r.when)}</span> },
  { key: "size", header: "Size", value: (r) => r.size, cell: (r) => fmt.bytes(r.size), align: "right" },
  { key: "producer", header: "Producer", value: (r) => r.producer },
  { key: "path", header: "Path", value: (r) => r.path, cell: (r) => <ReportPath report={r} /> },
];

/** The heading of the reports that belong to no project: the drift ledger, the session sandbox log. */
export const NO_PROJECT = "Not tied to a project";

export interface ProjectGroup {
  key: string;
  title: string;
  project: string | null;
  rows: ReportRow[];
}

/**
 * The rows in one group per project, projects by name and the reports of no project last, each group's
 * rows newest first. A group with no rows is not made, so no section is left empty.
 */
export function byProject(rows: ReportRow[]): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();
  for (const r of rows) {
    const key = r.project ?? "";
    const g = groups.get(key) ?? { key, title: r.project ? (r.projectName ?? r.project) : NO_PROJECT, project: r.project, rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  const all = [...groups.values()];
  for (const g of all) g.rows.sort((a, b) => (a.when < b.when ? 1 : a.when > b.when ? -1 : 0));
  return all.sort((a, b) => (!a.project ? 1 : !b.project ? -1 : a.title.localeCompare(b.title)));
}

const NOTE = "A report is a file. These are read from disk each time; nothing here is sent anywhere.";

/** The empty state for the kind picked: a writer not in place says so, with its fix. */
function emptyFor(kind: string | null, source: ReportSource | undefined, total: number) {
  if (kind && source && source.state !== "ok") {
    return {
      title: source.state === "not deployed" ? `No ${kind.toLowerCase()} files: the hook that writes them is not deployed` : `No ${kind.toLowerCase()} files yet`,
      body: [source.note, source.fix].filter(Boolean).join(" "),
      action: sourceSuggested(source),
    };
  }
  if (kind) return { title: `No ${kind.toLowerCase()} files`, body: "None of this kind were found this time.", action: { label: "Show every kind", kind: "nav" as const, to: "/reports" } };
  if (total === 0) {
    return {
      title: "No reports on this Mac yet",
      body: "Run a command marked as a report in the command library and its output is saved as a dated file in the project's reports folder. The Sources tab says which other writers are in place.",
      action: { label: "Open Commands", kind: "nav" as const, to: "/commands" },
    };
  }
  return { title: "No reports to show", body: "Every report was filtered out." };
}

/** The reports of the kind picked, one section per project, each the same table without its Project column. */
function ByProject({ rows, empty }: { rows: ReportRow[]; empty: ReturnType<typeof emptyFor> }) {
  const context = useUi((s) => s.context);
  const filterToContext = useUi((s) => s.filterToContext);
  // The header context is applied before grouping, so a project outside it gets no empty section; how many it hides is said.
  const inScope = rows.filter((r) => inContext(r.project, context, filterToContext));
  const hidden = rows.length - inScope.length;
  const groups = byProject(inScope);
  const groupColumns = columns.filter((c) => c.key !== "project");
  const hiddenNote =
    context && hidden > 0 ? (
      <p className="border-b border-hair px-4 py-1.5 text-xs text-mute">
        Showing {context.name} only · {hidden} {hidden === 1 ? "report" : "reports"} in other projects hidden by the header's context
      </p>
    ) : null;
  if (!groups.length) {
    const none = hidden > 0 && context ? { title: `No reports in ${context.name}`, body: `${hidden} ${hidden === 1 ? "report is" : "reports are"} in other projects; the header's context hides them.` } : empty;
    return (
      <Section title="By project">
        {hiddenNote}
        <DataTable id="reports:by-project" rows={[] as ReportRow[]} columns={groupColumns} rowKey={(r) => r.id} empty={none} />
      </Section>
    );
  }
  return (
    <>
      {hiddenNote}
      {groups.map((g) => (
        <Section key={g.key} title={g.title} note={`${g.rows.length} ${g.rows.length === 1 ? "report" : "reports"} · newest first`}>
          {/* Its own id: the flat list's remembered search and sort are not the sections'. */}
          <DataTable id="reports:by-project" rows={g.rows} columns={filled(g.rows, groupColumns)} rowKey={(r) => r.id} rowTo={reportTo} initialSort={{ key: "when", desc: true }} searchable={false} />
        </Section>
      ))}
    </>
  );
}

export function ReportsScreen() {
  const q = useCall<ReportsList>("reports.list");
  const filters = useFilters();
  const view = filters.get("view") === "sources" ? "sources" : "reports";
  const kind = filters.get("kind");
  const grouped = filters.get("group") === "project";
  const switchId = useId();
  const data = q.data;
  const rows = data?.reports ?? [];
  const sources = data?.sources ?? [];

  const tabs: TabDef[] = [
    { to: "/reports", label: "Reports", count: data ? rows.length : undefined },
    { to: "/reports?view=sources", label: "Sources", count: data ? sources.length : undefined },
  ];

  // Every kind the core reads, files or not, so a kind with none can be picked and say why.
  const counts = new Map<string, number>();
  for (const s of sources) counts.set(s.kind, 0);
  for (const r of rows) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
  const shown = kind ? rows.filter((r) => r.kind === kind) : rows;

  return (
    <Page
      title="Reports"
      sub="Every dated report on this Mac: your commands' saved output, the drift ledger, hook logs and hand-written notes."
      tabs={tabs}
    >
      <p className="border-b border-hair px-4 py-1.5 text-xs text-mute">{NOTE}</p>
      {q.isLoading ? (
        <Loading what="Reading report folders" />
      ) : q.error || !data ? (
        <Problem title="The report folders could not be read" error={q.error} retry={() => q.refetch()} />
      ) : (
        <>
          <Notes notes={data.notes} />
          {view === "sources" ? (
            <SourcesTable sources={sources} />
          ) : (
            <>
              <FilterBar>
                <Chips<string>
                  label="Kind"
                  value={kind ?? ""}
                  options={[{ value: "", label: "All kinds", count: rows.length }, ...[...counts.entries()].map(([k, n]) => ({ value: k, label: k, count: n }))]}
                  onChange={(v) => filters.set({ kind: v || null })}
                />
                <div className="flex items-center gap-1.5">
                  <Switch id={switchId} size="sm" checked={grouped} onCheckedChange={(on) => filters.set({ group: on ? "project" : null })} />
                  <Label htmlFor={switchId} className="text-xs font-normal text-mute">
                    Group by project
                  </Label>
                </div>
              </FilterBar>
              {grouped ? (
                <>
                  {/* The flat list says this in its note; grouped, no one note covers every section. */}
                  {data.total !== rows.length ? (
                    <p className="border-b border-hair px-4 py-1.5 text-xs text-mute">
                      {rows.length} of {data.total} files listed
                    </p>
                  ) : null}
                  <ByProject rows={shown} empty={emptyFor(kind, sources.find((s) => s.kind === kind), rows.length)} />
                </>
              ) : (
                <Section
                  title={kind ?? "All reports"}
                  note={
                    <>
                      {data.total !== rows.length ? `${rows.length} of ${data.total} files · ` : null}
                      newest first
                    </>
                  }
                >
                  <DataTable
                    id="reports"
                    rows={shown}
                    columns={filled(shown, columns)}
                    rowKey={(r) => r.id}
                    rowTo={reportTo}
                    projectOf={(r) => r.project}
                    initialSort={{ key: "when", desc: true }}
                    empty={emptyFor(kind, sources.find((s) => s.kind === kind), rows.length)}
                  />
                </Section>
              )}
            </>
          )}
        </>
      )}
    </Page>
  );
}
