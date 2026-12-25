import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ActionButton, Bars, DataTable, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Split, fmt, useCall,
  type ActionDef, type Column, type FieldRow,
} from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { filled } from "../filled";
import { ProjectCell, StatusCell, TABS, dash, everyDay, promptPath, reuseAction, sessionPath, suggestedAction } from "./shared";
import type { PromptDetail, PromptList, PromptRow } from "./types";

/** The local calendar day of a time, as YYYY-MM-DD. */
function localDay(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A slash command on its own (model, exit): an order to the runtime, not a prompt worth sending again. */
const bareCommand = (p: PromptRow) => /^\/[\w:-]+$/.test(p.full.trim());

function SessionLink({ p }: { p: PromptRow }) {
  if (!p.sessionId) return dash;
  if (!p.sessionKnown) return <span className="text-mute" title="Its transcript is no longer on this Mac">Transcript gone</span>;
  return <Go to={sessionPath(p.sessionId)}>{p.sessionTitle || "Session"}</Go>;
}

const columns: Column<PromptRow>[] = [
  // Search looks through the whole prompt; the cell shows its first line.
  { key: "text", header: "Prompt", value: (p) => p.full, cell: (p) => p.text },
  { key: "suggested", header: "Suggested", plain: true, cell: (p) => <ActionButton action={reuseAction(p)} /> },
  { key: "time", header: "Time", value: (p) => p.time, cell: (p) => fmt.dateTime(p.time) },
  { key: "project", header: "Project", value: (p) => p.projectName, cell: (p) => <ProjectCell path={p.project} name={p.projectName} known={p.projectKnown} /> },
  { key: "session", header: "Session", value: (p) => p.sessionTitle ?? "", cell: (p) => <SessionLink p={p} /> },
  { key: "runtime", header: "Runtime", value: (p) => p.runtime },
  { key: "words", header: "Words", value: (p) => p.words, align: "right" },
  { key: "pastes", header: "Pasted", value: (p) => p.pastes || null, align: "right" },
];

export function PromptsScreen() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const day = params.get("day") ?? "";
  const q = useCall<PromptList>("prompts.list");
  const data = q.data;
  const [commands, setCommands] = useState(false);
  const inRange = useMemo(() => {
    const all = data?.prompts ?? [];
    return day ? all.filter((p) => localDay(p.time) === day) : all;
  }, [data, day]);
  const bare = useMemo(() => inRange.filter(bareCommand).length, [inRange]);
  const rows = useMemo(() => (commands ? inRange : inRange.filter((p) => !bareCommand(p))), [inRange, commands]);

  return (
    <Page title="Prompt history" sub="Every prompt you have sent, newest first. Find one and use it again in a new session." tabs={TABS}>
      <Section
        title="Prompts"
        note={
          data && data.available !== false ? (
            <>
              <span>
                {rows.length} {rows.length === 1 ? "prompt" : "prompts"}
                {day ? ` on ${fmt.day(day)}` : ""}
                {day ? (
                  <>
                    {" · "}
                    <Link className="underline" to="/prompts">
                      show every day
                    </Link>
                  </>
                ) : null}
              </span>
              {bare ? (
                <Button size="xs" variant="outline" aria-pressed={commands} onClick={() => setCommands(!commands)}>
                  {commands ? "Hide" : "Show"} {bare} bare {bare === 1 ? "command" : "commands"}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        {q.isLoading ? (
          <Loading what="Reading prompt history" />
        ) : q.error ? (
          <Problem error={q.error} retry={() => q.refetch()} />
        ) : data?.available === false ? (
          <Empty title={data.reason ?? "No prompt history was found"} body={data.fix} />
        ) : (
          <DataTable
            rows={rows}
            columns={filled(rows, columns)}
            rowKey={(p) => p.id}
            rowTo={(p) => promptPath(p.id)}
            projectOf={(p) => p.project}
            searchable
            empty={{ title: day ? `No prompts on ${fmt.day(day)}` : "No prompts yet", body: "Prompts you send in Claude Code or Codex show up here." }}
          />
        )}
      </Section>

      {data && data.available !== false && data.byDay.length > 0 ? (
        <Section title="Prompts by day" note="Click a day to see only its prompts">
          <Bars data={everyDay(data.byDay, { prompts: 0 }).slice(-60)} series={[{ key: "prompts", label: "Prompts" }]} height={150} onPick={(row) => navigate(`/prompts?day=${String(row.day)}`)} />
        </Section>
      ) : null}

      {data?.sources ? (
        <Section title="Where this comes from">
          <FieldTable rows={data.sources.map((s) => ({ field: s.runtime, value: s.exists ? `${s.prompts} prompts` : "No history file", source: s.file }))} />
        </Section>
      ) : null}
    </Page>
  );
}

const sameColumns: Column<PromptRow>[] = [
  { key: "text", header: "Prompt", value: (p) => p.full, cell: (p) => p.text },
  { key: "time", header: "Time", value: (p) => p.time, cell: (p) => fmt.dateTime(p.time) },
  { key: "words", header: "Words", value: (p) => p.words, align: "right" },
];

/** The page shows the whole prompt just below, so its title is only the start of it. */
const shortTitle = (text: string) => (text.length > 70 ? `${text.slice(0, 70).replace(/\s+\S*$/, "")}…` : text);

export function PromptScreen() {
  const id = fmt.dec(useParams().id);
  const q = useCall<PromptDetail>("prompts.get", { id });
  const crumbs = [{ to: "/prompts", label: "Prompt history" }];

  if (q.isLoading) return <Page title="Prompt" crumbs={crumbs}><Loading what="Reading prompt history" /></Page>;
  if (q.error) return <Page title="Prompt" crumbs={crumbs}><Problem error={q.error} retry={() => q.refetch()} /></Page>;
  const d = q.data;
  if (!d || !d.found) {
    return (
      <Page title="Prompt not found" crumbs={crumbs}>
        <Empty title="This prompt is not in the history" body={d?.reason} action={{ label: "Back to prompt history", kind: "nav", to: "/prompts" }} />
      </Page>
    );
  }
  const p = d.prompt;
  const inContext: ActionDef = {
    label: "Use in the current context",
    kind: "launch",
    cmd: "prompts.reuse",
    args: { id: p.id, inContext: true },
    refresh: ["sessions", "prompts"],
  };
  const rows: FieldRow[] = [
    { field: "Sent", value: p.time ? `${fmt.dateTime(p.time)} (${fmt.ago(p.time)})` : dash },
    { field: "Project", value: <ProjectCell path={p.project} name={p.projectName} known={p.projectKnown} /> },
    { field: "Folder", value: p.folder ? <><Mono>{p.folder}</Mono>{p.folderExists ? null : <span className="ml-1.5 font-normal text-mute">no longer on this Mac</span>}</> : dash },
    { field: "Runtime", value: p.runtime },
    {
      field: "Session",
      value: <SessionLink p={p} />,
      action: d.session ? suggestedAction(d.session) : undefined,
    },
    ...(d.session ? [{ field: "Session status", value: <StatusCell session={d.session} /> }] : []),
    { field: "Length", value: `${p.words} words${p.pastes ? `, ${p.pastes} pasted block${p.pastes === 1 ? "" : "s"}` : ""}` },
    { field: "Read from", value: <Mono>{p.source}</Mono> },
  ];

  const main = (
    <>
      <Section title="Prompt in full" note="Anything that looks like a key is hidden here">
        <pre className="max-h-[32rem] overflow-auto border-b border-hair px-4 py-2 font-sans text-sm whitespace-pre-wrap">{p.fullText}</pre>
      </Section>
      <Section title="Sent in the same session" note={`${d.sameSession.length} in the order you sent them`}>
        <DataTable
          rows={d.sameSession}
          columns={sameColumns}
          rowKey={(r) => r.id}
          rowTo={(r) => (r.id === p.id ? undefined : promptPath(r.id))}
          tone={(r) => (r.id === p.id ? "act" : undefined)}
          searchable={false}
          empty={{ title: "No other prompt was recorded for this session" }}
        />
      </Section>
    </>
  );

  return (
    <Page
      title={shortTitle(p.text)}
      sub="One prompt from your history. Use again starts a new session with it as the first message."
      crumbs={crumbs}
      actions={[{ ...reuseAction(p, `Use again in ${p.projectName || "its folder"}`), tone: "primary" }, inContext]}
    >
      <Split
        main={main}
        side={
          <Section title="About this prompt">
            <FieldTable rows={rows} />
          </Section>
        }
      />
    </Page>
  );
}
