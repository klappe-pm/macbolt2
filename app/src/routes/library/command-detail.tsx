import { useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  ActionButton,
  Bars,
  CodeEditor,
  DataTable,
  DiffView,
  Empty,
  FieldTable,
  Go,
  Loading,
  Mono,
  Page,
  Problem,
  Section,
  Tag,
  fmt,
  useCall,
  useUi,
  type ActionDef,
  type Column,
  type FieldRow,
} from "@/components/bolt";
import { filled } from "../filled";
import { commandColumns } from "./commands-list";
import { NEW, Pick, commandPath, projectPath, runAction, runsInLabel } from "./parts";
import type { CommandDetail, CommandDraft, CommandList, CommandRun } from "./types";

interface ProjectRow {
  id: string;
  name: string;
}

/** A day such as "2026-12-24" read at noon, so the label is that day in every time zone. */
const dayLabel = (day: string) => fmt.day(`${day}T12:00`);

const fileName = (path: string) => path.split("/").pop();

/** Tall enough for the text and one more line, so a one-line command does not sit in an empty box. */
const editorHeight = (text: string) => `${Math.min(320, (text.split("\n").length + 1) * 20 + 16)}px`;

const crumbs = [{ to: "/commands", label: "Commands" }];

function draftOf(c: CommandDetail): CommandDraft {
  return { id: c.id, title: c.title, category: c.category, command: c.command, danger: c.danger, runsIn: c.runsIn === "project" ? (c.project ?? "context") : c.runsIn };
}

const same = (a: CommandDraft, b: CommandDraft) =>
  a.title.trim() === b.title.trim() && a.category.trim() === b.category.trim() && a.command.trim() === b.command.trim() && a.danger === b.danger && a.runsIn === b.runsIn;

/** Why a draft cannot be saved yet, in plain words. */
function missing(d: CommandDraft): string | undefined {
  if (!d.title.trim()) return "Give the command a name.";
  if (!d.category.trim()) return "Give the command a category.";
  if (!d.command.trim()) return "Type the command text.";
  return undefined;
}

/** The editable rows shared by the detail screen and the form for a new command. */
function useDraftRows(draft: CommandDraft, set: (patch: Partial<CommandDraft>) => void, categories: string[]): FieldRow[] {
  const projects = useCall<{ projects: ProjectRow[] }>("projects.list", {}, { staleTime: 60_000 });
  const places = useMemo(() => {
    const list = [
      { value: "context", label: "The project in the header" },
      { value: "home", label: "Home folder" },
      ...(projects.data?.projects ?? []).map((p) => ({ value: p.id, label: `Always in ${p.name}` })),
    ];
    if (!list.some((o) => o.value === draft.runsIn)) list.push({ value: draft.runsIn, label: `Always in ${draft.runsIn}` });
    return list;
  }, [projects.data, draft.runsIn]);
  return [
    {
      field: "Name",
      value: <Input aria-label="Name" className="h-7 w-96 max-w-full" value={draft.title} onChange={(e) => set({ title: e.target.value })} />,
    },
    {
      field: "Category",
      value: (
        <>
          <Input aria-label="Category" list="command-categories" className="h-7 w-64 max-w-full" value={draft.category} onChange={(e) => set({ category: e.target.value })} />
          <datalist id="command-categories">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </>
      ),
    },
    { field: "Runs in", value: <Pick label="Runs in" value={draft.runsIn} options={places} onChange={(v) => set({ runsIn: v })} /> },
    {
      field: "Ask before running",
      value: (
        <span className="inline-flex items-center gap-2 font-normal">
          <Switch aria-label="Ask before running" checked={draft.danger} onCheckedChange={(on) => set({ danger: on })} />
          {draft.danger ? "Yes: it is shown for a yes or no before it runs" : "No: it runs at once"}
        </span>
      ),
    },
  ];
}

const historyColumns: Column<CommandRun & { n: number }>[] = [
  { key: "at", header: "When", value: (r) => r.at, cell: (r) => fmt.dateTime(r.at) },
  { key: "ago", header: "Ago", value: (r) => r.at, cell: (r) => fmt.ago(r.at) },
  {
    key: "project",
    header: "Ran in",
    value: (r) => r.projectName ?? "",
    cell: (r) => (r.project && r.projectName ? <Go to={projectPath(r.project)}>{r.projectName}</Go> : "Home folder"),
  },
  { key: "text", header: "Ran", value: (r) => r.text, mono: true },
  { key: "folder", header: "Folder", value: (r) => r.project ?? "", mono: true },
];

function Detail({ id }: { id: string }) {
  const q = useCall<CommandDetail>("commands.get", { id });
  const context = useUi((s) => s.context);
  const navigate = useNavigate();
  const [edit, setEdit] = useState<CommandDraft | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const data = q.data;
  const saved = data ? draftOf(data) : null;
  const draft = edit ?? saved ?? { title: "", category: "", command: "", danger: false, runsIn: "context" };
  const dirty = !!saved && !same(draft, saved);
  const rows = useDraftRows(draft, (patch) => setEdit({ ...draft, ...patch }), data?.categories ?? []);
  const siblingColumns = useMemo(() => filled(data?.siblings ?? [], commandColumns(context, true)), [data, context]);
  const gone = q.error?.message.includes("No saved command");

  if (q.isLoading) {
    return (
      <Page title="Command" crumbs={crumbs}>
        <Loading what="Reading the command" />
      </Page>
    );
  }
  if (gone) {
    return (
      <Page title="Command" crumbs={crumbs}>
        <Empty
          title="This command is not in your library"
          body="It was removed or renamed. Its run history is still kept by its text."
          action={{ label: "Back to commands", kind: "nav", to: "/commands" }}
        />
      </Page>
    );
  }
  if (q.error || !data || !saved) {
    return (
      <Page title="Command" crumbs={crumbs}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }

  const unfilled = data.asksFor.filter((name) => !values[name]?.trim());
  const run: ActionDef = {
    ...runAction(data, data.asksFor.length ? values : undefined),
    disabled: dirty || !!data.blankProblem || unfilled.length > 0,
    reason: dirty ? "Save or discard your changes first." : data.blankProblem ? "Its blanks cannot be filled safely. Change the text first." : `Fill in ${unfilled.join(", ")} below first.`,
  };
  const remove: ActionDef = { label: "Delete", kind: "change", cmd: "commands.delete", args: { id: data.id }, tone: "stop" };
  const save: ActionDef = {
    label: "Save",
    kind: "change",
    cmd: "commands.save",
    args: { command: { ...draft, id: data.id } },
    tone: dirty ? "primary" : "plain",
    disabled: !dirty || !!missing(draft),
    reason: missing(draft) ?? "Nothing has changed.",
  };
  const facts: FieldRow[] = [
    ...rows,
    { field: "Runs next in", value: runsInLabel(data, context), source: data.runsIn === "context" ? "the header" : undefined },
    { field: "Asks for", value: data.asksFor.length ? data.asksFor.join(", ") : "Nothing", source: "<blanks> in the text" },
    { field: "Report", value: data.report ? "Yes: what it prints is saved in the project it runs in, in the reports folder" : "No" },
    { field: "Last used", value: data.lastUsed ? `${fmt.dateTime(data.lastUsed)} (${fmt.ago(data.lastUsed)})` : "Not run from here yet", source: fileName(data.usageFile) },
    { field: "Used", value: data.timesUsed === 1 ? "1 time" : `${data.timesUsed} times`, source: fileName(data.usageFile) },
    ...(data.firstUsed ? [{ field: "First used", value: fmt.dateTime(data.firstUsed), source: fileName(data.usageFile) }] : []),
    {
      field: "File",
      value: <Mono>{data.file}</Mono>,
      source: data.categoryPath,
      action: { label: "Open commands.json", kind: "launch", cmd: "settings.openDoc", args: { which: "commandsFile" } },
    },
  ];
  const history = data.history.map((r, n) => ({ ...r, n }));
  const differs = data.inDefaults && data.defaultCommand != null && data.defaultCommand.trim() !== data.command.trim();

  return (
    <Page
      title={
        <>
          {data.title} {data.danger ? <Tag tone="stop">Asks first</Tag> : null}
        </>
      }
      sub={`${data.categoryPath} · ${data.runsIn === "context" && !context ? "asks which project to run in" : `runs in ${runsInLabel(data, context)}`}`}
      crumbs={crumbs}
      actions={[run, remove]}
    >
      {data.blankProblem ? (
        <div className="border-b border-hair px-4 py-1.5 text-xs text-warn" role="note">
          {data.blankProblem}
        </div>
      ) : null}
      {data.asksFor.length && !data.blankProblem ? (
        <Section title="Fill in" note="Each value is passed as one quoted word, so it cannot add a second command">
          <FieldTable
            rows={data.asksFor.map((name) => ({
              field: name,
              value: (
                <Input
                  aria-label={name}
                  className="h-7 w-96 max-w-full font-mono text-xs"
                  value={values[name] ?? ""}
                  onChange={(e) => setValues({ ...values, [name]: e.target.value })}
                />
              ),
            }))}
          />
        </Section>
      ) : null}
      <Section
        title="Command text"
        note={
          <span className="inline-flex items-center gap-2">
            {dirty ? <Tag tone="warn">Not saved</Tag> : null}
            <ActionButton
              action={save}
              onDone={(result) => {
                setEdit(null);
                const next = typeof result.id === "string" ? result.id : data.id;
                if (next !== data.id) navigate(commandPath(next), { replace: true });
              }}
            />
            {dirty ? (
              <button className="underline" onClick={() => setEdit(null)}>
                Discard changes
              </button>
            ) : null}
          </span>
        }
      >
        <CodeEditor value={draft.command} onChange={(command) => setEdit({ ...draft, command })} language="text" height={editorHeight(draft.command)} />
      </Section>
      <Section title="Details">
        <FieldTable rows={facts} />
      </Section>
      {differs ? (
        <Section title="Differs from the default" note="Yours on the left, the command MacBolt ships with on the right">
          <DiffView left={data.command} right={data.defaultCommand ?? ""} leftLabel="Yours" rightLabel="Default" language="text" height={160} />
        </Section>
      ) : null}
      <Section title="Runs by day" note={data.timesUsed ? `${data.timesUsed} in all, the last 30 days shown` : undefined}>
        {history.length ? (
          <>
            <Bars data={data.byDay} series={[{ key: "runs", label: "Runs" }]} height={140} formatX={dayLabel} />
            <DataTable
              rows={history}
              columns={historyColumns}
              rowKey={(r) => `${r.at}-${r.n}`}
              rowTo={(r) => (r.project && r.projectName ? projectPath(r.project) : undefined)}
            />
          </>
        ) : (
          <Empty title="Not run from here yet" body="Each run from this app is kept here with the project it ran in." />
        )}
      </Section>
      {data.siblings.length ? (
        <Section title={`More in ${data.category}`} note={`${data.siblings.length} other commands`}>
          <DataTable rows={data.siblings} columns={siblingColumns} rowKey={(c) => c.id} rowTo={(c) => commandPath(c.id)} tone={(c) => (c.danger ? "stop" : undefined)} searchable={false} />
        </Section>
      ) : null}
    </Page>
  );
}

function NewCommand() {
  const list = useCall<CommandList>("commands.list");
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [draft, setDraft] = useState<CommandDraft>({ title: "", category: params.get("category") ?? "", command: "", danger: false, runsIn: "context" });
  const categories = useMemo(() => (list.data?.categories ?? []).map((c) => c.name), [list.data]);
  const rows = useDraftRows(draft, (patch) => setDraft({ ...draft, ...patch }), categories);
  const why = missing(draft);
  const add: ActionDef = {
    label: "Add command",
    kind: "change",
    cmd: "commands.save",
    args: { command: draft },
    tone: why ? "plain" : "primary",
    disabled: !!why,
    reason: why,
  };
  return (
    <Page title="Add a command" sub="Saved to your library, and shown in MacBolt for Mac too." crumbs={crumbs}>
      <Section title="Command text" note="Write <name> where a value should be asked for each time, such as git switch -c <branch>">
        <CodeEditor value={draft.command} onChange={(command) => setDraft({ ...draft, command })} language="text" height={editorHeight(draft.command)} />
      </Section>
      <Section
        title="Details"
        note={
          <span className="inline-flex items-center gap-2">
            {why}
            <ActionButton action={add} onDone={(result) => navigate(typeof result.id === "string" ? commandPath(result.id) : "/commands", { replace: true })} />
          </span>
        }
      >
        <FieldTable rows={rows} />
      </Section>
    </Page>
  );
}

export function CommandScreen() {
  const id = fmt.dec(useParams().id);
  return id === NEW ? <NewCommand /> : <Detail key={id} id={id} />;
}
