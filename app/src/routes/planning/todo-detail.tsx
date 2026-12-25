import { useParams } from "react-router-dom";
import { ActionButton, CodeEditor, DataTable, FieldTable, Go, Loading, Mono, Page, Problem, Section, Split, Tag, fmt, useCall, useRunAction, type ActionDef, type Column, type FieldRow } from "@/components/bolt";
import { DAY_TABS, Due, HistoryBlock, KIND_WORD, changeRows, dayLabel, itemTone, projectTo, todoActions, todoSuggested, todoTo } from "./shared";
import type { Todo, TodoComment, TodoDetail } from "./types";

const siblingColumns = (current: string): Column<Todo>[] => [
  {
    key: "text",
    header: "To-do",
    value: (t) => t.text,
    cell: (t) => (t.id === current ? <span>{t.text} <span className="font-normal text-mute">· this one</span></span> : <Go to={todoTo(t.id)}>{t.text}</Go>),
  },
  { key: "suggested", header: "Suggested", plain: true, cell: (t) => <ActionButton action={todoSuggested(t)} /> },
  { key: "state", header: "State", value: (t) => (t.done ? "Done" : "Open") },
  { key: "priority", header: "Priority", hideBlank: true, value: (t) => t.priority },
  { key: "due", header: "Due", hideBlank: true, value: (t) => t.due, cell: (t) => <Due due={t.due} done={t.done} /> },
  { key: "line", header: "Line", value: (t) => t.line, align: "right", mono: true },
];

const commentColumns: Column<TodoComment>[] = [
  { key: "text", header: "Comment", value: (c) => c.text.replace(/^#+\s*/, "") },
  { key: "author", header: "By", value: (c) => c.author },
  { key: "when", header: "When", value: (c) => c.when, cell: (c) => fmt.dateTime(c.when) },
];

export function TodoDetailScreen() {
  const id = fmt.dec(useParams().id);
  const run = useRunAction();
  const q = useCall<TodoDetail>("todos.get", { id });
  const crumbs = [{ to: "/todos", label: "To-dos" }];

  if (q.isLoading)
    return (
      <Page title="To-do" crumbs={crumbs} tabs={DAY_TABS}>
        <Loading what="Reading the to-do" />
      </Page>
    );
  if (q.error || !q.data)
    return (
      <Page title="To-do" crumbs={crumbs} tabs={DAY_TABS} actions={[{ label: "Back to to-dos", kind: "nav", to: "/todos" }]}>
        <Problem title="This to-do could not be read" error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  if (!q.data.available || !q.data.item)
    return (
      <Page title="To-do" crumbs={crumbs} tabs={DAY_TABS} actions={[{ label: "Back to to-dos", kind: "nav", to: "/todos" }]}>
        <div className="p-4" role="status">
          <Tag tone="warn">GitHub could not be read</Tag>
          <p className="mt-1 text-mute">
            {q.data.reason ?? "The issue could not be fetched."}
            {q.data.fix ? (
              <>
                {" "}
                To fix it: <Mono>{q.data.fix}</Mono>
              </>
            ) : null}
          </p>
        </div>
      </Page>
    );

  const d = q.data;
  const todo = d.item;
  const { complete, open } = todoActions(todo);
  const actions: ActionDef[] = complete ? [complete, open] : [open];
  const isIssue = todo.kind === "issue";

  const fields: FieldRow[] = [
    { field: "To-do", value: todo.text, source: todo.source, action: open },
    {
      field: "State",
      value: todo.done ? "Done" : "Open",
      source: isIssue ? "GitHub" : todo.kind === "task" ? "checkbox" : "comment in code",
      action: complete,
    },
    { field: "Kind", value: KIND_WORD[todo.kind], source: todo.marker ?? undefined },
    {
      field: "Project",
      value: todo.project ? <Go to={projectTo(todo.project)}>{todo.projectName}</Go> : `${todo.projectName} (not on this Mac)`,
      source: isIssue ? todo.repo : undefined,
    },
    { field: "Priority", value: todo.priority ?? "Not marked" },
    { field: "Due", value: <Due due={todo.due} done={todo.done} />, source: todo.due ?? "no date written" },
    { field: "Owner", value: todo.owner ?? "Nobody named" },
  ];
  if (todo.blockedBy) fields.push({ field: "Blocked by", value: todo.blockedBy });
  if (todo.section) fields.push({ field: isIssue ? "Labels" : todo.kind === "task" ? "Section" : "Marker", value: todo.section });
  if (isIssue) {
    if (todo.milestone) fields.push({ field: "Milestone", value: todo.milestone });
    if (todo.author) fields.push({ field: "Opened by", value: todo.author });
    fields.push({ field: "Opened", value: todo.age ? `${fmt.ago(todo.age)} (${fmt.dateTime(todo.age)})` : "Unknown", source: todo.url ?? undefined });
    if (todo.modified) fields.push({ field: "Last activity", value: fmt.ago(todo.modified) });
  } else {
    fields.push({ field: "File", value: <Mono>{todo.file}</Mono>, source: `line ${todo.line}`, action: open });
    fields.push(...changeRows(d.lineChange, todo.modified, todo.rel));
  }

  return (
    <Page title={todo.text} sub={`${todo.projectName} · ${KIND_WORD[todo.kind]} · ${todo.source}`} crumbs={crumbs} tabs={DAY_TABS} actions={actions}>
      <Split
        main={
          <>
            <Section title="To-do">
              <FieldTable rows={fields} />
            </Section>
            {d.siblings.length > 1 ? (
              <Section title={todo.kind === "code" ? "Comments in the same file" : "Same section"} note={`${d.siblings.length} to-dos`}>
                <DataTable rows={d.siblings} columns={siblingColumns(todo.id)} rowKey={(t) => t.id} rowTo={(t) => todoTo(t.id)} tone={(t) => itemTone(t)} />
              </Section>
            ) : null}
            {isIssue ? (
              <Section title="Comments" note={`${d.comments.length}`}>
                <DataTable
                  rows={d.comments}
                  columns={commentColumns}
                  rowKey={(c) => `${c.when}${c.author}`}
                  onRowClick={() => void run(open)}
                  empty={{ title: "No comments on this issue yet", action: open }}
                />
              </Section>
            ) : null}
          </>
        }
        side={
          <>
            <Section
              title={isIssue ? "Issue text" : todo.kind === "code" ? "The code around it" : "The file around it"}
              note={isIssue ? todo.source : `${todo.rel} lines ${d.context.startLine} to ${d.context.endLine}`}
              actions={[open]}
            >
              {d.context.text ? (
                <CodeEditor value={d.context.text} language={todo.kind === "code" ? "text" : "markdown"} readOnly height="320px" />
              ) : (
                <p className="px-4 py-2 text-mute">This issue has no description.</p>
              )}
            </Section>
            <Section
              title={isIssue ? "Activity by day" : "File changes by day"}
              note={isIssue ? (d.history.days.length ? `since ${dayLabel(d.history.days[0].day)}` : undefined) : d.history.tracked ? `${d.history.commits.length} ${d.history.commits.length === 1 ? "commit" : "commits"}` : undefined}
            >
              {d.history.days.length ? (
                <HistoryBlock history={d.history} unit={isIssue ? "events" : "commits"} project={todo.project} />
              ) : (
                <p className="px-4 py-2 text-mute">{isIssue ? "No activity recorded." : `${todo.rel} has no commits yet, so there is no history to chart.`}</p>
              )}
            </Section>
          </>
        }
      />
    </Page>
  );
}
