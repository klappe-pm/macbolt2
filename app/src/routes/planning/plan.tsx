import { useMemo } from "react";
import { ActionButton, DataTable, Empty, Go, Loading, Page, Problem, Section, Split, fmt, useCall, type Column } from "@/components/bolt";
import { Chips, DAY_TABS, Due, FilterBar, PlanStatusCell, ProjectCell, SELECT_CLASS, itemTone, planSuggested, planTo, useFilters } from "./shared";
import type { PlanFileRow, PlanItem, PlanList, PlanProjectRow } from "./types";

type Show = "open" | "doing" | "blocked" | "done" | "all";

const STATUS_ORDER = { "in progress": 0, blocked: 1, open: 2, done: 3 } as const;

const columns: Column<PlanItem>[] = [
  { key: "text", header: "Item", value: (i) => i.text, cell: (i) => <Go to={planTo(i.id)}>{i.text}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (i) => <ActionButton action={planSuggested(i)} /> },
  { key: "status", header: "Status", value: (i) => STATUS_ORDER[i.status], cell: (i) => <PlanStatusCell status={i.status} /> },
  { key: "project", header: "Project", value: (i) => i.projectName, cell: (i) => <ProjectCell project={i.project} name={i.projectName} /> },
  { key: "section", header: "Section", hideBlank: true, value: (i) => i.section },
  { key: "order", header: "Order", value: (i) => i.order, align: "right" },
  { key: "ref", header: "Ref", hideBlank: true, value: (i) => i.label, mono: true },
  { key: "due", header: "Due", hideBlank: true, value: (i) => i.due, cell: (i) => <Due due={i.due} done={i.done} /> },
  { key: "blockedBy", header: "Blocked by", hideBlank: true, value: (i) => i.blockedBy },
  { key: "owner", header: "Owner", hideBlank: true, value: (i) => i.owner },
  { key: "modified", header: "File saved", value: (i) => i.modified, cell: (i) => fmt.ago(i.modified) },
  { key: "source", header: "Source", value: (i) => i.source, mono: true },
];

const projectColumns: Column<PlanProjectRow>[] = [
  { key: "name", header: "Project", value: (p) => p.projectName },
  { key: "open", header: "Open", value: (p) => p.open, align: "right" },
  { key: "blocked", header: "Blocked", value: (p) => p.blocked, align: "right" },
  { key: "done", header: "Done", value: (p) => p.done, align: "right" },
  { key: "modified", header: "Saved", value: (p) => p.modified, cell: (p) => fmt.ago(p.modified) },
];

const fileColumns: Column<PlanFileRow>[] = [
  { key: "rel", header: "File", value: (f) => f.rel, mono: true },
  { key: "project", header: "Project", value: (f) => f.projectName, cell: (f) => <ProjectCell project={f.project} name={f.projectName} /> },
  { key: "open", header: "Open", value: (f) => f.open, align: "right" },
  { key: "done", header: "Done", value: (f) => f.done, align: "right" },
  { key: "modified", header: "Saved", value: (f) => f.modified, cell: (f) => fmt.ago(f.modified) },
];

const projectOfItem = (i: PlanItem) => i.project;
const projectOfRow = (p: { project: string }) => p.project;

export function PlanScreen() {
  const q = useCall<PlanList>("plan.list");
  const filters = useFilters();
  const show = (filters.get("show") as Show | null) ?? "open";
  const project = filters.get("project");
  const file = filters.get("file");

  const scoped = useMemo(
    () => (q.data?.items ?? []).filter((i) => (!project || i.project === project) && (!file || i.path === file)),
    [q.data, project, file],
  );
  const rows = useMemo(
    () =>
      scoped.filter((i) => (show === "all" ? true : show === "done" ? i.done : show === "blocked" ? i.status === "blocked" : show === "doing" ? i.status === "in progress" : !i.done)),
    [scoped, show],
  );
  const n = useMemo(
    () => ({
      open: scoped.filter((i) => !i.done).length,
      doing: scoped.filter((i) => i.status === "in progress").length,
      blocked: scoped.filter((i) => i.status === "blocked").length,
      done: scoped.filter((i) => i.done).length,
    }),
    [scoped],
  );

  if (q.isLoading)
    return (
      <Page title="Plan" tabs={DAY_TABS}>
        <Loading what="Reading plan files" />
      </Page>
    );
  if (q.error || !q.data)
    return (
      <Page title="Plan" tabs={DAY_TABS}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  const data = q.data;
  const fileRow = file ? data.files.find((f) => f.path === file) : undefined;
  // A project whose plan files hold no items says nothing here; its files are still listed below.
  const withItems = data.projects.filter((p) => p.open + p.done > 0);
  const twice = new Set(withItems.map((p) => p.projectName).filter((n, i, all) => all.indexOf(n) !== i));
  const named = withItems.map((p) => (twice.has(p.projectName) ? { ...p, projectName: p.project.split("/").slice(-2).join("/") } : p));
  const skipped = data.projects.filter((p) => p.skippedFiles > 0);

  return (
    <Page
      title="Plan"
      sub="Plan items read from each project's plan files. Ticking a box saves to the file."
      tabs={DAY_TABS}
      actions={[{ label: "To-dos", kind: "nav", to: "/todos" }]}
    >
      {data.items.length === 0 ? (
        <Empty
          title="No plan items found"
          body={`MacBolt reads ${data.reads} in every project. Add a PLAN.md with checkboxes (- [ ] Step) to a project and its items show here.`}
          action={{ label: "Go to projects", kind: "nav", to: "/projects", tone: "primary" }}
        />
      ) : (
        <Split
          main={
            <Section
              title="Plan items"
              note="In progress first, then blocked, newest plan file first"
            >
              <FilterBar>
                <Chips<Show>
                  label="Show"
                  value={show}
                  onChange={(v) => filters.set({ show: v === "open" ? null : v })}
                  options={[
                    { value: "open", label: "Open", count: n.open },
                    { value: "doing", label: "In progress", count: n.doing },
                    { value: "blocked", label: "Blocked", count: n.blocked },
                    { value: "done", label: "Done", count: n.done },
                    { value: "all", label: "All", count: scoped.length },
                  ]}
                />
                <label className="flex items-center gap-1.5 text-xs text-mute">
                  Project
                  <select
                    className={SELECT_CLASS}
                    value={project ?? ""}
                    onChange={(e) => filters.set({ project: e.target.value || null, file: null })}
                  >
                    <option value="">All projects</option>
                    {named.map((p) => (
                      <option key={p.project} value={p.project}>
                        {p.projectName} ({p.open} open)
                      </option>
                    ))}
                  </select>
                </label>
                {fileRow ? (
                  <span className="text-xs text-mute">
                    Only <span className="font-mono">{fileRow.rel}</span> ·{" "}
                    <button type="button" className="underline" onClick={() => filters.set({ file: null })}>
                      show every file
                    </button>
                  </span>
                ) : null}
              </FilterBar>
              <DataTable
                rows={rows}
                columns={columns}
                rowKey={(i) => i.id}
                rowTo={(i) => planTo(i.id)}
                projectOf={projectOfItem}
                tone={(i) => itemTone(i)}
                empty={{
                  title: `No ${show === "all" ? "" : show === "doing" ? "started " : `${show} `}items here`,
                  body: "Other items may be under a different filter above.",
                  action: show === "all" ? undefined : { label: "Show all items", kind: "nav", to: "/plan?show=all" },
                }}
              />
            </Section>
          }
          side={
            <>
              <Section title="By project" note={`${named.length} with plan items`}>
                <DataTable
                  rows={named}
                  columns={projectColumns}
                  rowKey={(p) => p.project}
                  rowTo={(p) => `/plan?project=${fmt.enc(p.project)}`}
                  projectOf={projectOfRow}
                  searchable={false}
                  initialSort={{ key: "open", desc: true }}
                />
                {skipped.length ? (
                  <p className="px-4 py-1.5 text-xs text-mute">
                    Only the {data.folderCap} most recently saved files of a plans folder are read. Not read:{" "}
                    {skipped.map((p) => `${p.skippedFiles} in ${p.projectName}`).join(", ")}.
                  </p>
                ) : null}
              </Section>
              <Section title="Plan files" note={`${data.files.length} read`}>
                <DataTable
                  rows={data.files}
                  columns={fileColumns}
                  rowKey={(f) => f.path}
                  rowTo={(f) => `/plan?show=all&file=${fmt.enc(f.path)}`}
                  projectOf={projectOfRow}
                  initialSort={{ key: "modified", desc: true }}
                />
              </Section>
            </>
          }
        />
      )}
    </Page>
  );
}
