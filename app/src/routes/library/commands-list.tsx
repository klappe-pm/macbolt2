import { useMemo } from "react";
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
import { NEW, Pick, commandPath, runsInLabel, suggested } from "./parts";
import type { Command, CommandList } from "./types";

const dash = <span className="text-mute/60">–</span>;

export function commandColumns(context: WorkContext | null, short = false): Column<Command>[] {
  const all: Column<Command>[] = [
    { key: "title", header: "Command", value: (c) => c.title, cell: (c) => <Go to={commandPath(c.id)}>{c.title}</Go> },
    { key: "suggested", header: "Suggested", plain: true, cell: (c) => <ActionButton action={suggested(c)} /> },
    { key: "category", header: "Category", value: (c) => c.category },
    { key: "runsIn", header: "Runs in", value: (c) => runsInLabel(c, context) },
    { key: "text", header: "Text", value: (c) => c.command, mono: true },
    { key: "lastUsed", header: "Last used", value: (c) => c.lastUsed ?? "", cell: (c) => fmt.ago(c.lastUsed) || dash },
    { key: "used", header: "Used", value: (c) => c.timesUsed || "", align: "right", cell: (c) => (c.timesUsed ? c.timesUsed : dash) },
    { key: "danger", header: "Before it runs", value: (c) => (c.danger ? "Risky" : ""), cell: (c) => (c.danger ? <Tag tone="stop">Asks first</Tag> : dash) },
    { key: "asks", header: "Asks for", value: (c) => c.asksFor.join(", ") },
    { key: "report", header: "Report", value: (c) => (c.report ? "Yes" : "") },
  ];
  return short ? all.filter((c) => !["category", "asks", "report"].includes(c.key)) : all;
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
  const data = q.data;
  const category = params.get("category") ?? "";
  const rows = useMemo(() => (data?.commands ?? []).filter((c) => !category || c.category === category), [data, category]);
  const columns = useMemo(() => filled(rows, commandColumns(context)), [rows, context]);
  const add: ActionDef = { label: "Add a command", kind: "nav", to: category ? `${commandPath(NEW)}?category=${fmt.enc(category)}` : commandPath(NEW), tone: "primary" };
  const actions: ActionDef[] = data?.available ? [add, ...(data.defaultsMissing > 0 ? [importAction(data.defaultsMissing)] : [])] : [];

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
          action={
            data.canImport
              ? { ...importAction(data.defaultsMissing), tone: "primary" }
              : { label: "Open commands.json", kind: "launch", cmd: "settings.openDoc", args: { which: "commandsFile" } }
          }
        />
      ) : data.commands.length === 0 ? (
        <Empty title="No saved commands yet" body="Save the commands you type most, then run them from here in any project." action={add} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hair px-4 py-1">
            <label className="flex items-center gap-1.5 text-mute">
              Category
              <Pick
                label="Category"
                value={category}
                options={[{ value: "", label: `All (${data.counts.all})` }, ...data.categories.map((c) => ({ value: c.name, label: `${c.name} (${c.count})` }))]}
                onChange={(v) => setParams(v ? { category: v } : {}, { replace: true })}
              />
            </label>
            <span className="flex-1" />
            <span className="text-xs text-mute max-md:hidden">
              {data.counts.danger} ask first · {data.counts.blanks} need a value · {data.counts.used} used from here
            </span>
          </div>
          <Section
            title={category || "All commands"}
            note={
              <span>
                {category ? `${rows.length} of ${data.counts.all}` : data.counts.all} · kept in <Mono>{data.file}</Mono>
              </span>
            }
          >
            <DataTable
              rows={rows}
              columns={columns}
              rowKey={(c) => c.id}
              rowTo={(c) => commandPath(c.id)}
              tone={(c) => (c.danger ? "stop" : c.blankProblem ? "warn" : undefined)}
              searchable
              empty={{ title: `No commands in ${category}`, body: "Pick another category above.", action: { label: "Show all commands", kind: "nav", to: "/commands" } }}
            />
          </Section>
        </>
      )}
    </Page>
  );
}
