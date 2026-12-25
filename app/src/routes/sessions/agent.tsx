import { useParams } from "react-router-dom";
import { keepPreviousData } from "@tanstack/react-query";
import { ActionButton, Bars, DataTable, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Split, Tag, fmt, useCall, type Column, type FieldRow } from "@/components/bolt";
import { Prose } from "@/components/bolt/markdown";
import { ProjectCell, dash, openInEditor, sessionPath } from "./shared";
import { Timeline, narrowArgs, spanOf, useNarrow } from "./timeline";
import type { AgentDetail, FileTouched, ToolCount } from "./types";

const toolColumns: Column<ToolCount>[] = [
  { key: "name", header: "Tool", value: (t) => t.name, mono: true },
  { key: "count", header: "Times", value: (t) => t.count, align: "right" },
  { key: "last", header: "Last used", value: (t) => t.last, cell: (t) => fmt.dateTime(t.last) },
];

/** The files the agent touched. "Show file" is checked by the core against the agent's own log (`sessions.open {agent}`). */
const fileColumns = (sessionId: string, agentId: string, project: string | null): Column<FileTouched>[] => [
  { key: "path", header: "File", value: (f) => f.path, mono: true },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    cell: (f) => (
      <ActionButton
        action={{
          label: "Show file",
          kind: "launch",
          cmd: "sessions.open",
          args: { id: sessionId, what: "file", value: f.full, agent: agentId },
          project: project ?? undefined,
          disabled: !f.exists,
          reason: f.exists ? undefined : "This file no longer exists.",
        }}
      />
    ),
  },
  { key: "edits", header: "Edits", value: (f) => f.edits, align: "right" },
  { key: "writes", header: "Writes", value: (f) => f.writes, align: "right" },
  { key: "where", header: "Where", value: (f) => (f.inProject ? "In the project" : "Outside it") },
  { key: "exists", header: "Exists", value: (f) => (f.exists ? "Yes" : "No") },
  { key: "last", header: "Last", value: (f) => f.last, cell: (f) => fmt.dateTime(f.last) },
];

/** One agent a Claude Code session started, read from the agent's own log beside the transcript. */
export function AgentScreen() {
  const params = useParams();
  const id = fmt.dec(params.id);
  const agentId = fmt.dec(params.agent);
  // Keyed on the address, so another agent never shows this one's record while it loads.
  return <AgentRecord key={`${id}/${agentId}`} id={id} agentId={agentId} />;
}

function AgentRecord({ id, agentId }: { id: string; agentId: string }) {
  const [narrow, setNarrow] = useNarrow();
  const q = useCall<AgentDetail>("sessions.agent", { id, agent: agentId, ...narrowArgs(narrow) }, { placeholderData: keepPreviousData });
  const crumbs = [
    { to: "/sessions", label: "Sessions" },
    { to: sessionPath(id), label: "Session" },
  ];

  if (q.isLoading) return <Page title="Agent" crumbs={crumbs}><Loading what="Reading the agent's log" /></Page>;
  if (q.error) return <Page title="Agent" crumbs={crumbs}><Problem error={q.error} retry={() => q.refetch()} /></Page>;
  const d = q.data;
  if (!d || !d.found || !d.agent || !d.session || !d.summary || !d.timeline || !d.activity) {
    return (
      <Page title="Agent not found" crumbs={crumbs}>
        <Empty title="This agent left no log on this Mac" body={d?.reason} action={{ label: "Back to the session", kind: "nav", to: sessionPath(id) }} />
      </Page>
    );
  }
  const a = d.agent;
  const s = d.session;
  const m = d.summary;
  // String sources that are paths become links `FieldTable` opens in the editor.
  const transcript = s.file ?? "the session transcript";
  const log = a.file ?? transcript;
  // The small file beside the log says the agent's type, model and whether it finished.
  const meta = a.file ? a.file.replace(/\.jsonl$/, ".meta.json") : transcript;
  const title = a.description || a.type || "Agent";
  // The core says "This session" when the session's transcript holds the Agent call, else "Another agent".
  const byThis = a.startedBy !== "Another agent";

  const fields: FieldRow[] = [
    { field: "State", value: a.finished == null ? dash : a.finished ? <Tag tone="none">Finished</Tag> : <Tag tone="go">Not finished</Tag>, source: meta },
    { field: "Session", value: <Go to={sessionPath(s.id)}>{s.title}</Go>, source: transcript },
    {
      field: "Started by",
      value: byThis ? "The session itself" : "Another agent in this session",
      // "This session" comes from the Agent call in the transcript; "Another agent" from a log with no such call.
      source: byThis ? transcript : meta,
    },
    { field: "Project", value: <ProjectCell path={s.project} name={s.projectName} known={s.projectKnown} />, source: "the folder, matched against your projects" },
    { field: "Type", value: a.type || dash, source: meta },
    { field: "Model", value: m.models.length ? <Mono>{m.models.join(", ")}</Mono> : a.model ? <Mono>{a.model}</Mono> : dash, source: m.models.length ? log : meta },
    { field: "Started", value: fmt.dateTime(m.started ?? a.started), source: log },
    { field: "Last active", value: m.lastActive ? <span title={fmt.ago(m.lastActive)}>{fmt.dateTime(m.lastActive)}</span> : dash, source: log },
    { field: "Length", value: fmt.duration(m.durationSecs), source: log },
    { field: "Prompts", value: m.turns.toLocaleString(), source: log },
    { field: "Replies", value: m.replies.toLocaleString(), source: log },
    { field: "Tool calls", value: m.toolCalls.toLocaleString(), source: log },
    { field: "Files touched", value: m.filesTouched.toLocaleString(), source: log },
    { field: "Tokens in", value: m.tokensIn.toLocaleString(), source: log },
    { field: "Tokens from cache", value: m.tokensCached.toLocaleString(), source: log },
    { field: "Tokens out", value: m.tokensOut.toLocaleString(), source: log },
    ...(a.file
      ? [
          { field: "Log", value: <Mono className="break-all">{a.file}</Mono>, source: "sessions.agent", action: openInEditor(a.file, undefined, "Open log") },
          { field: "Log size", value: a.bytes != null ? fmt.bytes(a.bytes) : dash, source: "file size" },
        ]
      : []),
    { field: "Id", value: <Mono>{a.id}</Mono>, source: log },
  ];

  const main = (
    <>
      <Section title="Agent">
        <FieldTable rows={fields} />
      </Section>
      {m.firstPrompt ? (
        <Section title="What it was asked">
          <pre className="max-h-72 overflow-auto border-b border-hair px-4 py-2 font-sans text-sm whitespace-pre-wrap">{m.firstPrompt}</pre>
        </Section>
      ) : null}
      <Section title={d.activity.unit === "hour" ? "Activity by hour" : "Activity by day"} note="Click a bar to see that time in the timeline">
        {d.activity.rows.length ? (
          <Bars
            data={d.activity.rows}
            xKey={d.activity.unit}
            series={[
              { key: "prompts", label: "Prompts" },
              { key: "tools", label: "Tool calls" },
            ]}
            stacked={false}
            height={140}
            onPick={(row) => {
              const span = spanOf(d.activity!.unit, row);
              if (span) setNarrow(span);
            }}
          />
        ) : (
          <Empty title="Nothing with a time was recorded in this log" />
        )}
      </Section>
      <Section title="Timeline" note="Each entry opens the log at its line">
        <Timeline t={d.timeline} file={a.file ?? ""} narrow={narrow} set={setNarrow} />
      </Section>
    </>
  );

  const side = (
    <>
      <Section title={m.endedTurn ? "Last reply" : "Latest reply"} note={m.lastReplyTime ? fmt.ago(m.lastReplyTime) : undefined}>
        {m.lastReply ? (
          <div className="max-h-96 overflow-auto border-b border-hair px-4 py-2" tabIndex={0} role="region" aria-label="Last reply">
            <Prose text={m.lastReply} />
          </div>
        ) : (
          <Empty title="The agent has not written a reply yet" />
        )}
      </Section>
      <Section title="Tools used" note="Click a tool to see its calls in the timeline">
        <DataTable id="subagent.tools" rows={d.tools ?? []} columns={toolColumns} rowKey={(x) => x.name} onRowClick={(x) => setNarrow({ role: "", q: "", tool: x.name })} searchable={false} empty={{ title: "No tools were used" }} />
      </Section>
      <Section title="Files touched" note="Click a file to see its edits in the timeline">
        <DataTable id="subagent.files"
          rows={d.files ?? []}
          columns={fileColumns(s.id, a.id, s.project)}
          rowKey={(f) => f.full}
          onRowClick={(f) => setNarrow({ role: "Tool", q: f.full.split("/").pop() ?? f.path })}
          searchable={false}
          empty={{ title: "This agent did not edit or write any file" }}
        />
      </Section>
    </>
  );

  const started = a.started ? `, ${fmt.ago(a.started)}` : "";
  const sub = byThis ? `${a.type || "Agent"} started by “${s.title}”${started}.` : `${a.type || "Agent"} started by another agent in “${s.title}”${started}.`;

  return (
    <Page title={title} sub={sub} crumbs={crumbs}>
      <Split main={main} side={side} />
    </Page>
  );
}
