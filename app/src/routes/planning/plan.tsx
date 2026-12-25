import { useMemo } from "react";
import { ActionButton, DataTable, Empty, Go, Loading, Page, Problem, Section, Split, fmt, useCall, type Column } from "@/components/bolt";
import {
  Chips, CountLink, DAY_TABS, Due, FilterBar, PlanStatusCell, ProjectCell, SELECT_CLASS, SourceLink, When, itemTone, planActions, planSuggested, planTo, todayIso, useFilters, useInContext,
} from "./shared";
import type { PlanFileRow, PlanItem, PlanList, PlanProjectRow } from "./types";

type Show = "open" | "doing" | "blocked" | "done" | "all";
type WhenFilter = "any" | "dated" | "late";

const STATUS_ORDER = { "in progress": 0, blocked: 1, open: 2, done: 3 } as const;

/** `&files=all` while the wider read is on, so a link from it lands on a list that still holds the row. */
const keep = (all: boolean) => (all ? "&files=all" : "");
/** The plan list filtered to one file; `show` narrows it further by status. */
const fileTo = (path: string, show: Show = "all", all = false) => `/plan?show=${show}&file=${fmt.enc(path)}${keep(all)}`;
const projectTo = (project: string, show?: Show, all = false) => `/plan?project=${fmt.enc(project)}${show ? `&show=${show}` : ""}${keep(all)}`;

/** The columns, with every link carrying the wider read when it is on. */
function itemColumns(all: boolean): Column<PlanItem>[] {
  return [
    { key: "text", header: "Item", value: (i) => i.text, cell: (i) => <Go to={planTo(i.id)}>{i.text}</Go> },
    { key: "suggested", header: "Suggested", plain: true, cell: (i) => <ActionButton action={planSuggested(i)} /> },
    { key: "status", header: "Status", value: (i) => STATUS_ORDER[i.status], cell: (i) => <PlanStatusCell status={i.status} /> },
    { key: "project", header: "Project", value: (i) => i.projectName, cell: (i) => <ProjectCell project={i.project} name={i.projectName} /> },
    { key: "section", header: "Section", hideBlank: true, value: (i) => i.section, cell: (i) => (i.section ? <Go to={fileTo(i.path, "all", all)}>{i.section}</Go> : null) },
    { key: "order", header: "Order", value: (i) => i.order, align: "right" },
    { key: "ref", header: "Ref", hideBlank: true, value: (i) => i.label, mono: true },
    { key: "due", header: "Due", hideBlank: true, value: (i) => i.due, cell: (i) => <Due due={i.due} done={i.done} /> },
    { key: "blockedBy", header: "Blocked by", hideBlank: true, value: (i) => i.blockedBy },
    { key: "owner", header: "Owner", hideBlank: true, value: (i) => i.owner },
    { key: "modified", header: "File saved", value: (i) => i.modified, cell: (i) => <When iso={i.modified} /> },
    { key: "source", header: "Source", value: (i) => i.source, cell: (i) => <SourceLink source={i.source} action={planActions(i).open} /> },
  ];
}

function projectColumns(all: boolean): Column<PlanProjectRow>[] {
  return [
    { key: "name", header: "Project", value: (p) => p.projectName },
    { key: "open", header: "Open", value: (p) => p.open, align: "right", cell: (p) => <CountLink n={p.open} to={projectTo(p.project, "open", all)} /> },
    { key: "blocked", header: "Blocked", value: (p) => p.blocked, align: "right", cell: (p) => <CountLink n={p.blocked} to={projectTo(p.project, "blocked", all)} /> },
    { key: "done", header: "Done", value: (p) => p.done, align: "right", cell: (p) => <CountLink n={p.done} to={projectTo(p.project, "done", all)} /> },
    { key: "modified", header: "Saved", value: (p) => p.modified, cell: (p) => <When iso={p.modified} /> },
  ];
}

function fileColumns(all: boolean): Column<PlanFileRow>[] {
  return [
    { key: "rel", header: "File", value: (f) => f.rel, mono: true },
    { key: "project", header: "Project", value: (f) => f.projectName, cell: (f) => <ProjectCell project={f.project} name={f.projectName} /> },
    { key: "open", header: "Open", value: (f) => f.open, align: "right", cell: (f) => <CountLink n={f.open} to={fileTo(f.path, "open", all)} /> },
    { key: "done", header: "Done", value: (f) => f.done, align: "right", cell: (f) => <CountLink n={f.done} to={fileTo(f.path, "done", all)} /> },
    { key: "modified", header: "Saved", value: (f) => f.modified, cell: (f) => <When iso={f.modified} /> },
  ];
}

const projectOfItem = (i: PlanItem) => i.project;
const projectOfRow = (p: { project: string }) => p.project;

const SHOW_WORD: Record<Show, string> = { open: "open", doing: "started", blocked: "blocked", done: "done", all: "" };

export function PlanScreen() {
  const filters = useFilters();
  const allFiles = filters.get("files") === "all";
  const q = useCall<PlanList>("plan.list", allFiles ? { allFiles: true } : {});
  // The address can hold anything (an old link, a typo): only a known value filters.
  const rawShow = filters.get("show");
  const show: Show = rawShow === "doing" || rawShow === "blocked" || rawShow === "done" || rawShow === "all" ? rawShow : "open";
  const rawWhen = filters.get("when");
  const when: WhenFilter = rawWhen === "dated" || rawWhen === "late" ? rawWhen : "any";
  const project = filters.get("project");
  const file = filters.get("file");
  const inContext = useInContext();
  const today = todayIso();
  const columns = useMemo(() => itemColumns(allFiles), [allFiles]);
  const byProjectColumns = useMemo(() => projectColumns(allFiles), [allFiles]);
  const planFileColumns = useMemo(() => fileColumns(allFiles), [allFiles]);

  // The same rows the table shows: the address filters and the header context, so the counts above agree with it.
  const scoped = useMemo(
    () => (q.data?.items ?? []).filter((i) => (!project || i.project === project) && (!file || i.path === file) && inContext(i.project)),
    [q.data, project, file, inContext],
  );
  const byStatus = useMemo(
    () => scoped.filter((i) => (show === "all" ? true : show === "done" ? i.done : show === "blocked" ? i.status === "blocked" : show === "doing" ? i.status === "in progress" : !i.done)),
    [scoped, show],
  );
  const rows = useMemo(
    () => byStatus.filter((i) => (when === "any" ? true : when === "dated" ? !!i.due : !i.done && !!i.due && i.due < today)),
    [byStatus, when, today],
  );
  const n = useMemo(
    () => ({
      open: scoped.filter((i) => !i.done).length,
      doing: scoped.filter((i) => i.status === "in progress").length,
      blocked: scoped.filter((i) => i.status === "blocked").length,
      done: scoped.filter((i) => i.done).length,
      dated: byStatus.filter((i) => !!i.due).length,
      late: byStatus.filter((i) => !i.done && !!i.due && i.due < today).length,
    }),
    [scoped, byStatus, today],
  );

  if (q.isLoading)
    return (
      <Page title="Plan" tabs={DAY_TABS}>
        <Loading what={allFiles ? "Reading every plan file" : "Reading plan files"} />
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
  // A link from a record can name a file the capped read left out: offer the wider read of its project before saying "No items".
  const unreadFile = file && !fileRow && !allFiles ? file : null;
  const unreadProject = unreadFile ? (data.projects.find((p) => p.skippedFiles > 0 && unreadFile.startsWith(`${p.project}/`)) ?? null) : null;
  const widerTo = unreadFile ? `/plan?show=${show}${when === "any" ? "" : `&when=${when}`}${project ? `&project=${fmt.enc(project)}` : ""}&file=${fmt.enc(unreadFile)}&files=all` : "/plan";
  // A project whose plan files hold no items says nothing here; its files are still listed below.
  const withItems = data.projects.filter((p) => p.open + p.done > 0);
  const twice = new Set(withItems.map((p) => p.projectName).filter((n, i, all) => all.indexOf(n) !== i));
  const named = withItems.map((p) => (twice.has(p.projectName) ? { ...p, projectName: p.project.split("/").slice(-2).join("/") } : p));
  const skipped = data.projects.filter((p) => p.skippedFiles > 0);
  // A project with plan files but no items can still be picked by a link: name it, or the select would say "All projects" over an empty table.
  const pickedEmpty = project && !named.some((p) => p.project === project) ? (data.projects.find((p) => p.project === project) ?? null) : null;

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
                <Chips<WhenFilter>
                  label="When"
                  value={when}
                  onChange={(v) => filters.set({ when: v === "any" ? null : v })}
                  options={[
                    { value: "any", label: "Any time" },
                    { value: "dated", label: "With a date", count: n.dated },
                    { value: "late", label: "Late", count: n.late },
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
                    {project && !named.some((p) => p.project === project) ? (
                      <option value={project}>{pickedEmpty ? `${pickedEmpty.projectName} (no items)` : `${project.split("/").pop()} (no plan files)`}</option>
                    ) : null}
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
              {unreadFile ? (
                <p className="border-b border-hair px-4 py-1.5 text-xs text-mute" role="status">
                  <span className="font-mono">{unreadFile.replace(/^.*\//, "")}</span>{" "}
                  {unreadProject ? (
                    <>
                      was not read: only the {data.folderCap} most recently saved files of a project's plans folders are. <Go to={widerTo}>Read every file in {unreadProject.projectName}</Go>
                    </>
                  ) : (
                    "is not a plan file MacBolt read."
                  )}
                  {" · "}
                  <button type="button" className="underline" onClick={() => filters.set({ file: null })}>
                    show every file
                  </button>
                </p>
              ) : null}
              <DataTable
                id="plan.items"
                rows={rows}
                columns={columns}
                rowKey={(i) => i.id}
                rowTo={(i) => planTo(i.id)}
                projectOf={projectOfItem}
                tone={(i) => itemTone(i)}
                empty={{
                  title: `No ${SHOW_WORD[show] ? `${SHOW_WORD[show]} ` : ""}items${when === "late" ? " are late" : when === "dated" ? " have a date" : " here"}`,
                  body: "Other items may be under a different filter above.",
                  action: show === "all" && when === "any" ? undefined : { label: "Show all items", kind: "nav", to: `/plan?show=all${keep(allFiles)}` },
                }}
              />
            </Section>
          }
          side={
            <>
              <Section title="By project" note={`${named.length} with plan items`}>
                <DataTable id="plan.byProject"
                  rows={named}
                  columns={byProjectColumns}
                  rowKey={(p) => p.project}
                  rowTo={(p) => projectTo(p.project, undefined, allFiles)}
                  projectOf={projectOfRow}
                  searchable={false}
                  initialSort={{ key: "open", desc: true }}
                />
                {skipped.length ? (
                  <p className="px-4 py-1.5 text-xs text-mute">
                    Only the {data.folderCap} most recently saved files of a project's plans folders are read. Not read:{" "}
                    {skipped.map((p, k) => (
                      <span key={p.project}>
                        {k > 0 ? ", " : ""}
                        <Go to={`/plan?files=all&project=${fmt.enc(p.project)}`}>
                          {p.skippedFiles} in {p.projectName}
                        </Go>
                      </span>
                    ))}
                    .
                  </p>
                ) : null}
                {allFiles ? (
                  <p className="px-4 py-1.5 text-xs text-mute" role="status">
                    Every file of each project's plans folders was read, up to {data.folderCap} a project.{" "}
                    <Go to="/plan">Read the newest only</Go>
                  </p>
                ) : null}
              </Section>
              <Section title="Plan files" note={`${data.files.length} read`}>
                <DataTable id="plan.files"
                  rows={data.files}
                  columns={planFileColumns}
                  rowKey={(f) => f.path}
                  rowTo={(f) => fileTo(f.path, "all", allFiles)}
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
