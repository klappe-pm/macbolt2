import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ActionButton, DataTable, Empty, Go, Loading, Mono, Page, Problem, Section, Tag, fmt, useCall, useRunAction, useUi, type ActionDef, type Column } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Chips, DAY_TABS, Due, FilterBar, KIND_WORD, ProjectCell, SELECT_CLASS, SourceLink, When, itemTone, todayIso, todoActions, todoSuggested, todoTo, useFilters, useInContext } from "./shared";
import type { Todo, TodoKind, TodoList } from "./types";

type KindFilter = "all" | TodoKind;
type WhenFilter = "any" | "dated" | "late";

const PRIORITY_ORDER: Record<string, number> = { P0: 0, Urgent: 0, P1: 1, High: 1, P2: 2, P3: 3 };

const columns: Column<Todo>[] = [
  { key: "text", header: "To-do", value: (t) => t.text, cell: (t) => <Go to={todoTo(t.id)}>{t.text}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (t) => <ActionButton action={todoSuggested(t)} /> },
  { key: "project", header: "Project", value: (t) => t.projectName, cell: (t) => <ProjectCell project={t.project} name={t.projectName} /> },
  { key: "kind", header: "Kind", value: (t) => KIND_WORD[t.kind] },
  {
    key: "priority",
    header: "Priority",
    value: (t) => (t.priority ? (PRIORITY_ORDER[t.priority] ?? 4) : null),
    cell: (t) => (t.priority ? <Tag tone={PRIORITY_ORDER[t.priority] === 0 ? "stop" : PRIORITY_ORDER[t.priority] === 1 ? "warn" : "none"}>{t.priority}</Tag> : <span className="text-mute/60">–</span>),
  },
  { key: "due", header: "Due", hideBlank: true, value: (t) => t.due, cell: (t) => <Due due={t.due} done={t.done} /> },
  { key: "owner", header: "Owner", hideBlank: true, value: (t) => t.owner },
  // The list knows when a file was saved and when an issue was opened; the line's own age comes with the detail (git blame).
  { key: "modified", header: "File saved", hideBlank: true, value: (t) => (t.kind === "issue" ? null : t.modified), cell: (t) => <When iso={t.kind === "issue" ? null : t.modified} /> },
  { key: "opened", header: "Opened", hideBlank: true, value: (t) => (t.kind === "issue" ? t.age : null), cell: (t) => <When iso={t.kind === "issue" ? t.age : null} /> },
  { key: "source", header: "Source", value: (t) => t.source, cell: (t) => <SourceLink source={t.source} action={todoActions(t).open} /> },
];

const projectOfTodo = (t: Todo) => t.project;

/** One line into the project's TODO.md. The core shows the exact line it would add before writing it. */
function AddTodo({ projects }: { projects: TodoList["projects"] }) {
  const run = useRunAction();
  const context = useUi((s) => s.context);
  const [project, setProject] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  // Start on the header's project when it is a single one.
  useEffect(() => {
    if (!project && context?.projects.length === 1 && projects.some((p) => p.project === context.projects[0])) setProject(context.projects[0]);
  }, [context, projects, project]);

  if (projects.length === 0)
    return (
      <Empty
        title="No project to write a to-do into"
        body="A to-do goes into a project's TODO.md, and MacBolt found no project folders. Add one under Projects first."
        action={{ label: "Go to projects", kind: "nav", to: "/projects", tone: "primary" }}
      />
    );

  const reason = !project && !text.trim() ? "Choose a project and write what needs doing" : !project ? "Choose a project" : !text.trim() ? "Write what needs doing" : busy ? "Adding it" : null;
  const ready = reason == null;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    const result = await run({ label: "Add to-do", kind: "change", cmd: "todos.add", args: { project, text: text.trim() }, refresh: ["todos", "calendar"] });
    setBusy(false);
    if (result?.done && result.ok !== false) setText("");
  };
  const button = (
    <Button type="submit" size="xs" disabled={!ready} className="border border-act bg-act font-semibold text-act-on hover:bg-act/85">
      Add to-do
    </Button>
  );

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2 border-b border-hair px-4 py-1.5" aria-label="Add a to-do">
      <label className="flex items-center gap-1.5 text-xs text-mute">
        Project
        <select className={SELECT_CLASS} value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project for the new to-do">
          <option value="">Choose a project</option>
          {projects.map((p) => (
            <option key={p.project} value={p.project}>
              {p.projectName}
            </option>
          ))}
        </select>
      </label>
      <Input
        className="h-7 min-w-48 flex-1"
        placeholder="What needs doing"
        aria-label="New to-do"
        maxLength={300}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {/* While the button is disabled, the reason is a tooltip on it (the same element stays, so focus is not lost). */}
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={reason ? 0 : -1} aria-label={reason ? `Add to-do: ${reason}` : undefined}>
            {button}
          </span>
        </TooltipTrigger>
        {reason ? <TooltipContent>{reason}</TooltipContent> : null}
      </Tooltip>
      <span className="text-xs text-mute">
        Goes into the project's <Mono>TODO.md</Mono>
      </span>
    </form>
  );
}

/** Asks GitHub again for the assigned issues. Previewed by the core; not destructive. */
const REFRESH: ActionDef = { label: "Refresh", kind: "change", cmd: "todos.refresh", refresh: ["todos", "calendar"] };

export function TodosScreen() {
  const filters = useFilters();
  const allCode = filters.get("code") === "all";
  const q = useCall<TodoList>("todos.list", allCode ? { allCode: true } : {});
  // The address can hold anything (an old link, a typo): only a known value filters.
  const rawKind = filters.get("kind");
  const kind: KindFilter = rawKind === "task" || rawKind === "code" || rawKind === "issue" ? rawKind : "all";
  const rawWhen = filters.get("when");
  const when: WhenFilter = rawWhen === "dated" || rawWhen === "late" ? rawWhen : "any";
  const project = filters.get("project");
  const inContext = useInContext();
  const today = todayIso();

  // The rows the table can show: the address filters and the header context, so the counts agree with it.
  const scoped = useMemo(() => (q.data?.items ?? []).filter((t) => (!project || t.project === project) && inContext(t.project)), [q.data, project, inContext]);
  const byKind = useMemo(() => scoped.filter((t) => kind === "all" || t.kind === kind), [scoped, kind]);
  const rows = useMemo(() => byKind.filter((t) => (when === "any" ? true : when === "dated" ? !!t.due : !!t.due && t.due < today)), [byKind, when, today]);
  const n = useMemo(
    () => ({
      all: scoped.length,
      task: scoped.filter((t) => t.kind === "task").length,
      code: scoped.filter((t) => t.kind === "code").length,
      issue: scoped.filter((t) => t.kind === "issue").length,
      dated: byKind.filter((t) => !!t.due).length,
      late: byKind.filter((t) => !!t.due && t.due < today).length,
    }),
    [scoped, byKind, today],
  );

  if (q.isLoading)
    return (
      <Page title="To-dos" tabs={DAY_TABS}>
        <Loading what={allCode ? "Reading every code comment, task files and issues" : "Reading task files, code comments and issues"} />
      </Page>
    );
  if (q.error || !q.data)
    return (
      <Page title="To-dos" tabs={DAY_TABS}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  const data = q.data;
  const more = data.notListed.reduce((sum, p) => sum + p.codeComments, 0);
  const projectRow = project ? data.projects.find((p) => p.project === project) : undefined;

  return (
    <Page
      title="To-dos"
      sub="Open boxes in task files, TODO comments in your code and GitHub issues assigned to you."
      tabs={DAY_TABS}
      actions={[{ label: "Calendar", kind: "nav", to: "/calendar" }]}
    >
      <Section title="Add a to-do">
        <AddTodo projects={data.projects} />
      </Section>
      <Section title="To-dos" note={`${n.all} open`}>
        <FilterBar>
          <Chips<KindFilter>
            label="Kind"
            value={kind}
            onChange={(v) => filters.set({ kind: v === "all" ? null : v })}
            options={[
              { value: "all", label: "All", count: n.all },
              { value: "task", label: "Task files", count: n.task },
              { value: "code", label: "Code comments", count: n.code },
              { value: "issue", label: "Issues", count: n.issue },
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
          {projectRow ? (
            <span className="text-xs text-mute">
              Only {projectRow.projectName} ·{" "}
              <button type="button" className="underline" onClick={() => filters.set({ project: null, code: null })}>
                show every project
              </button>
            </span>
          ) : null}
          {data.github.available ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-mute" role="status">
              GitHub read <When iso={data.github.fetchedAt} />
              <ActionButton action={REFRESH} />
            </span>
          ) : (
            <span className="text-xs" role="status">
              <Tag tone="warn">GitHub issues are not shown</Tag>{" "}
              <span className="text-mute">
                {data.github.reason}
                {data.github.fix ? (
                  <>
                    . To fix it: <Mono>{data.github.fix}</Mono>
                  </>
                ) : null}
              </span>
            </span>
          )}
        </FilterBar>
        <DataTable
          id="todos.items"
          rows={rows}
          columns={columns}
          rowKey={(t) => t.id}
          rowTo={(t) => todoTo(t.id)}
          projectOf={projectOfTodo}
          tone={(t) => itemTone(t)}
          empty={
            kind === "all" && when === "any" && !project
              ? { title: "Nothing to do", body: `MacBolt reads ${data.reads}. Add the first one with the form above.` }
              : {
                  title: when === "late" ? "Nothing is late" : when === "dated" ? "Nothing here has a date" : `No ${kind === "all" ? "" : `${KIND_WORD[kind].toLowerCase()} `}to-dos${projectRow ? ` in ${projectRow.projectName}` : ""}`,
                  body: kind === "issue" && !data.github.available ? data.github.reason : "Other kinds, times or projects may have some.",
                  action: { label: "Show all to-dos", kind: "nav", to: "/todos" },
                }
          }
        />
        {more > 0 ? (
          <p className="px-4 py-1.5 text-xs text-mute">
            The first {data.codeCap} code comments of each project are listed. Not listed:{" "}
            {data.notListed.map((p, k) => (
              <span key={p.project}>
                {k > 0 ? ", " : ""}
                <Go to={`/todos?kind=code&code=all&project=${fmt.enc(p.project)}`}>
                  {p.codeComments} in {p.projectName}
                </Go>
              </span>
            ))}
            .
          </p>
        ) : null}
        {allCode ? (
          <p className="px-4 py-1.5 text-xs text-mute" role="status">
            Every code comment was listed, up to {data.codeCap} a project. <Go to="/todos?kind=code">List the first few only</Go>
          </p>
        ) : null}
      </Section>
    </Page>
  );
}
