import { useId, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ActionButton,
  DataTable,
  Empty,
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
  type WorkContext,
} from "@/components/bolt";
import { filled } from "../filled";
import { FileSource, NEW, Pick, commandPath, dayOf, lastPart, openFile, projectPath, runsInLabel, suggested } from "./parts";
import type { Command, CommandList } from "./types";

const dash = <span className="text-mute/60">–</span>;

/** The views of the list besides a category: filters that live in the address, so a count can link to its rows. */
export const SHOW = {
  danger: { label: "ask first", matches: (c: Command) => c.danger, none: "None of these asks first." },
  blanks: { label: "need a value", matches: (c: Command) => c.asksFor.length > 0, none: "None of these needs a value." },
  used: { label: "used from here", matches: (c: Command) => c.timesUsed > 0, none: "None has been run from this app yet." },
} as const;
export type Show = keyof typeof SHOW;

/** The address of the list with a category and a view, leaving out what is not set. */
export function listPath(category: string, show: Show | null): string {
  const q = new URLSearchParams();
  if (category) q.set("category", category);
  if (show) q.set("show", show);
  const s = q.toString();
  return s ? `/commands?${s}` : "/commands";
}

export function commandColumns(context: WorkContext | null, short = false): Column<Command>[] {
  const all: Column<Command>[] = [
    { key: "title", header: "Command", value: (c) => c.title, cell: (c) => <Go to={commandPath(c.id)}>{c.title}</Go> },
    { key: "suggested", header: "Suggested", plain: true, cell: (c) => <ActionButton action={suggested(c)} /> },
    {
      key: "problem",
      header: "Problem",
      hideBlank: true,
      value: (c) => (c.blankProblem ? "Blanks unsafe" : ""),
      cell: (c) =>
        c.blankProblem ? (
          <Tag tone="warn">
            <span title={c.blankProblem}>Blanks unsafe</span>
          </Tag>
        ) : (
          dash
        ),
    },
    { key: "category", header: "Category", value: (c) => c.category, cell: (c) => <Go to={listPath(c.category, null)}>{c.category}</Go> },
    { key: "runsIn", header: "Runs in", value: (c) => runsInLabel(c, context) },
    { key: "text", header: "Text", value: (c) => c.command, mono: true },
    // The time links to that day's runs on the command's screen.
    { key: "lastUsed", header: "Last used", value: (c) => c.lastUsed ?? "", cell: (c) => (c.lastUsed ? <Go to={`${commandPath(c.id)}?day=${fmt.enc(dayOf(c.lastUsed))}`}>{fmt.ago(c.lastUsed)}</Go> : dash) },
    {
      key: "lastProject",
      header: "Last ran in",
      hideBlank: true,
      value: (c) => (c.lastProject ? lastPart(c.lastProject) : ""),
      cell: (c) => (c.lastProject ? <Go to={projectPath(c.lastProject)}>{lastPart(c.lastProject)}</Go> : dash),
    },
    { key: "used", header: "Used", value: (c) => c.timesUsed || "", align: "right", cell: (c) => (c.timesUsed ? c.timesUsed : dash) },
    { key: "danger", header: "Before it runs", value: (c) => (c.danger ? "Asks first" : ""), cell: (c) => (c.danger ? <Tag tone="stop">Asks first</Tag> : dash) },
    { key: "asks", header: "Asks for", value: (c) => c.asksFor.join(", ") },
    { key: "report", header: "Report", value: (c) => (c.report ? "Yes" : "") },
  ];
  return short ? all.filter((c) => !["category", "asks", "report", "lastProject"].includes(c.key)) : all;
}

export const importAction = (missing: number): ActionDef => ({
  label: missing === 1 ? "Import 1 default command" : `Import ${missing} default commands`,
  kind: "change",
  cmd: "commands.import",
});

export function CommandsList() {
  const q = useCall<CommandList>("commands.list");
  const context = useUi((s) => s.context);
  const [params, setParams] = useSearchParams();
  const pickId = useId();
  const data = q.data;
  const category = params.get("category") ?? "";
  const asked = params.get("show");
  const show: Show | null = asked && asked in SHOW ? (asked as Show) : null;
  // The rows of the category, then the view's rows within it. Counts are over the category, so each one
  // names exactly the rows its link shows.
  const inCategory = useMemo(() => (data?.commands ?? []).filter((c) => !category || c.category === category), [data, category]);
  const rows = useMemo(() => (show ? inCategory.filter(SHOW[show].matches) : inCategory), [inCategory, show]);
  const columns = useMemo(() => filled(rows, commandColumns(context)), [rows, context]);
  const add: ActionDef = { label: "Add a command", kind: "nav", to: category ? `${commandPath(NEW)}?category=${fmt.enc(category)}` : commandPath(NEW), tone: "primary" };
  const actions: ActionDef[] = data?.available ? [add, ...(data.defaultsMissing > 0 ? [importAction(data.defaultsMissing)] : [])] : [];
  const count = (s: Show) => inCategory.filter(SHOW[s].matches).length;
  const title = `${category || "All commands"}${show ? `: ${SHOW[show].label}` : ""}`;

  return (
    <Page title="Commands" sub="Your saved commands. Run one in the project you are working on, or open it to change it." actions={actions}>
      {q.isLoading ? (
        <Loading what="Reading your commands" />
      ) : q.error || !data ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : !data.available ? (
        <Empty
          title={data.reason ?? "Your commands could not be read"}
          body={
            <>
              {data.fix} <Mono>{data.file}</Mono>
            </>
          }
          action={data.canImport ? { ...importAction(data.defaultsMissing), tone: "primary" } : openFile(data.file, "Open commands.json")}
        />
      ) : data.commands.length === 0 ? (
        <Empty title="No saved commands yet" body="Save the commands you type most, then run them from here in any project." action={add} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hair px-4 py-1">
            <label htmlFor={pickId} className="text-mute">
              Category
            </label>
            <Pick
              label="Category"
              id={pickId}
              value={category}
              options={[{ value: "", label: `All (${data.counts.all})` }, ...data.categories.map((c) => ({ value: c.name, label: `${c.name} (${c.count})` }))]}
              onChange={(v) => setParams({ ...(v ? { category: v } : {}), ...(show ? { show } : {}) }, { replace: true })}
            />
            <span className="flex-1" />
            <span className="text-xs text-mute">
              {(Object.keys(SHOW) as Show[]).map((s, i) => (
                <span key={s}>
                  {i ? " · " : ""}
                  <Go to={listPath(category, show === s ? null : s)} className={show === s ? "font-semibold text-foreground" : undefined}>
                    {count(s)} {SHOW[s].label}
                  </Go>
                </span>
              ))}
            </span>
          </div>
          <Section
            title={title}
            note={
              <span className="inline-flex flex-wrap items-center gap-1">
                {category || show ? `${rows.length} of ${data.counts.all}` : data.counts.all} · kept in <FileSource path={data.file} />
                {show ? <Go to={listPath(category, null)}>Show all</Go> : null}
              </span>
            }
          >
            <DataTable
              id="commands"
              rows={rows}
              columns={columns}
              rowKey={(c) => c.id}
              rowTo={(c) => commandPath(c.id)}
              tone={(c) => (c.danger ? "stop" : c.blankProblem ? "warn" : undefined)}
              projectOf={(c) => c.project}
              searchable
              empty={{
                title: show ? `No commands ${SHOW[show].label}${category ? ` in ${category}` : ""}` : `No commands in ${category}`,
                body: show ? SHOW[show].none : "Pick another category above.",
                action: { label: "Show all commands", kind: "nav", to: "/commands" },
              }}
            />
          </Section>
        </>
      )}
    </Page>
  );
}
