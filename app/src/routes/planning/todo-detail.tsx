import { useParams } from "react-router-dom";
import { ActionButton, CodeEditor, DataTable, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Split, fmt, useCall, useRunAction, type ActionDef, type Column, type FieldRow } from "@/components/bolt";
import { DAY_TABS, Due, HistoryBlock, KIND_WORD, SourceLink, When, changeRows, dayLabel, itemTone, projectTo, todoActions, todoSuggested, todoTo } from "./shared";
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
  // The router has already decoded the param once; decoding again would change a path holding "%41".
  const id = useParams().id ?? "";
  const run = useRunAction();
  const q = useCall<TodoDetail>("todos.get", { id });
  const crumbs = [{ to: "/todos", label: "To-dos" }];
  const back: ActionDef = { label: "Back to to-dos", kind: "nav", to: "/todos" };

  if (q.isLoading)
    return (
      <Page title="To-do" crumbs={crumbs} tabs={DAY_TABS}>
        <Loading what="Reading the to-do" />
      </Page>
    );
  if (q.error || !q.data)
    return (
      <Page title="To-do" crumbs={crumbs} tabs={DAY_TABS} actions={[back]}>
        <Problem title="This to-do could not be read" error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  if (!q.data.available || !q.data.item)
    // GitHub could not be asked: a state with its fix, not an error.
    return (
      <Page title="To-do" crumbs={crumbs} tabs={DAY_TABS} actions={[back]}>
        <Empty
          title={q.data.reason ?? "GitHub could not be read"}
          body={
            q.data.fix ? (
              <>
                To fix it: <Mono>{q.data.fix}</Mono>
              </>
            ) : (
              "The issue could not be fetched."
            )
          }
          action={back}
        />
      </Page>
    );

  const d = q.data;
  const todo = d.item;
  const { complete, open } = todoActions(todo);
  const actions: ActionDef[] = complete ? [complete, open] : [open];
  const isIssue = todo.kind === "issue";
  // Where each value was read: the line in the file (the link opens it there), or the issue on GitHub.
  const at = <SourceLink source={todo.source} action={open} />;
  const issueCmd = isIssue ? `gh issue view ${todo.number} -R ${todo.repo}` : undefined;
  const from = isIssue ? issueCmd : at;

  const fields: FieldRow[] = [
    { field: "To-do", value: todo.text, source: from, action: open },
    {
      field: "State",
      value: todo.done ? "Done" : "Open",
      source: isIssue ? issueCmd : todo.kind === "task" ? at : "comment in code",
      action: complete,
    },
    { field: "Kind", value: KIND_WORD[todo.kind], source: todo.marker ? `${todo.marker} at ${todo.source}` : from },
    {
      field: "Project",
      value: todo.project ? <Go to={projectTo(todo.project)}>{todo.projectName}</Go> : `${todo.projectName} (not on this Mac)`,
      source: isIssue ? todo.repo : todo.project ?? undefined,
    },
    { field: "Priority", value: todo.priority ?? "Not marked", source: todo.priority ? from : undefined },
    { field: "Due", value: <Due due={todo.due} done={todo.done} />, source: todo.due ? from : "no date written" },
    { field: "Owner", value: todo.owner ?? "Nobody named", source: todo.owner ? from : undefined },
  ];
  if (todo.blockedBy) fields.push({ field: "Blocked by", value: todo.blockedBy, source: from });
  if (todo.section) fields.push({ field: isIssue ? "Labels" : todo.kind === "task" ? "Section" : "Marker", value: todo.section, source: from });
  if (isIssue) {
    if (todo.milestone) fields.push({ field: "Milestone", value: todo.milestone, source: issueCmd });
    if (todo.author) fields.push({ field: "Opened by", value: todo.author, source: issueCmd });
    fields.push({ field: "Opened", value: <When iso={todo.age} />, source: issueCmd });
    if (todo.modified) fields.push({ field: "Last activity", value: <When iso={todo.modified} />, source: issueCmd });
    if (todo.url) fields.push({ field: "On GitHub", value: <SourceLink source={todo.url} action={open} />, source: issueCmd, action: open });
  } else {
    fields.push({ field: "File", value: <Mono>{todo.file}</Mono>, source: at, action: open });
    fields.push(...changeRows(d.lineChange, todo.modified, todo.rel));
  }

  /** Each comment opens at its own place on the issue page; one without an address opens the issue. */
  const openComment = (c: TodoComment): ActionDef => (c.url ? { ...open, label: "Open comment", args: { id: todo.id, url: c.url } } : open);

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
                <DataTable id="todo.siblings" rows={d.siblings} columns={siblingColumns(todo.id)} rowKey={(t) => t.id} rowTo={(t) => (t.id === todo.id ? undefined : todoTo(t.id))} tone={(t) => itemTone(t)} />
              </Section>
            ) : null}
            {isIssue ? (
              <Section title="Comments" note={`${d.comments.length} · a row opens the comment on GitHub`}>
                <DataTable id="todo.comments"
                  rows={d.comments}
                  columns={commentColumns}
                  rowKey={(c) => c.url ?? `${c.when}${c.author}`}
                  onRowClick={(c) => void run(openComment(c))}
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
                <HistoryBlock id="todo.history" history={d.history} unit={isIssue ? "events" : "commits"} project={todo.project} />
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
