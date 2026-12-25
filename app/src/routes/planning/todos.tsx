import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ActionButton, DataTable, Go, Loading, Mono, Page, Problem, Section, Tag, fmt, useCall, useRunAction, useUi, type Column } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Chips, DAY_TABS, Due, FilterBar, KIND_WORD, ProjectCell, SELECT_CLASS, itemTone, todoSuggested, todoTo, useFilters } from "./shared";
import type { Todo, TodoKind, TodoList } from "./types";

type KindFilter = "all" | TodoKind;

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
  { key: "age", header: "Written", value: (t) => t.age, cell: (t) => (t.age ? fmt.ago(t.age) : <span className="text-mute/60">–</span>) },
  { key: "source", header: "Source", value: (t) => t.source, mono: true },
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

  const ready = !!project && text.trim().length > 0 && !busy;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    const result = await run({ label: "Add to-do", kind: "change", cmd: "todos.add", args: { project, text: text.trim() }, refresh: ["todos", "calendar"] });
    setBusy(false);
    if (result?.done && result.ok !== false) setText("");
  };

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
      <Button type="submit" size="xs" disabled={!ready} className="border border-act bg-act font-semibold text-act-on hover:bg-act/85">
        Add to-do
      </Button>
      <span className="text-xs text-mute">
        Goes into the project's <Mono>TODO.md</Mono>
      </span>
    </form>
  );
}

export function TodosScreen() {
  const q = useCall<TodoList>("todos.list");
  const filters = useFilters();
  const kind = (filters.get("kind") as KindFilter | null) ?? "all";
  const rows = useMemo(() => (q.data?.items ?? []).filter((t) => kind === "all" || t.kind === kind), [q.data, kind]);

  if (q.isLoading)
    return (
      <Page title="To-dos" tabs={DAY_TABS}>
        <Loading what="Reading task files, code comments and issues" />
      </Page>
    );
  if (q.error || !q.data)
    return (
      <Page title="To-dos" tabs={DAY_TABS}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  const data = q.data;
  const c = data.counts;
  const more = data.notListed.reduce((sum, p) => sum + p.codeComments, 0);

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
      <Section title="To-dos" note={`${c.all} open · ${c.due} with a date${c.overdue ? ` · ${c.overdue} late` : ""}`}>
        <FilterBar>
          <Chips<KindFilter>
            label="Kind"
            value={kind}
            onChange={(v) => filters.set({ kind: v === "all" ? null : v })}
            options={[
              { value: "all", label: "All", count: c.all },
              { value: "task", label: "Task files", count: c.task },
              { value: "code", label: "Code comments", count: c.code },
              { value: "issue", label: "Issues", count: c.issue },
            ]}
          />
          {!data.github.available ? (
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
          ) : null}
        </FilterBar>
        <DataTable
          rows={rows}
          columns={columns}
          rowKey={(t) => t.id}
          rowTo={(t) => todoTo(t.id)}
          projectOf={projectOfTodo}
          tone={(t) => itemTone(t)}
          empty={
            kind === "all"
              ? { title: "Nothing to do", body: `MacBolt reads ${data.reads}. Add the first one with the form above.` }
              : {
                  title: `No ${KIND_WORD[kind].toLowerCase()} to-dos`,
                  body: kind === "issue" && !data.github.available ? data.github.reason : "Other kinds may have some.",
                  action: { label: "Show all to-dos", kind: "nav", to: "/todos" },
                }
          }
        />
        {more > 0 ? (
          <p className="px-4 py-1.5 text-xs text-mute">
            The first {data.codeCap} code comments of each project are listed. Not listed:{" "}
            {data.notListed.map((p) => `${p.codeComments} in ${p.projectName}`).join(", ")}.
          </p>
        ) : null}
      </Section>
    </Page>
  );
}
