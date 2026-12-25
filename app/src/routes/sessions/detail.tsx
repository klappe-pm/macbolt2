import { useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { keepPreviousData } from "@tanstack/react-query";
import {
  ActionButton, Bars, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Split, Tag, fmt, useCall,
  type ActionDef, type Column, type FieldRow,
} from "@/components/bolt";
import { Prose } from "@/components/bolt/markdown";
import { cn } from "@/lib/utils";
import { ProjectCell, StatusCell, agentPath, dash, needsAnswer, openInEditor, promptPath, pullPath, sessionPath, setupPath, statusNote, suggestedAction } from "./shared";
import { Timeline, narrowArgs, spanOf, useNarrow } from "./timeline";
import type { FileTouched, SessionDetail, SessionDetailRow, SessionPrompt, Subagent, ToolCount } from "./types";

function openAction(id: string, label: string, what: string, value?: string, project?: string | null): ActionDef {
  return { label, kind: "launch", cmd: "sessions.open", args: { id, what, value }, project: project ?? undefined };
}

/** "Start new like this": same folder, runtime, model and permission mode, nothing typed yet. */
function likeAction(s: SessionDetailRow): ActionDef {
  return {
    label: "Start new like this",
    kind: "launch",
    cmd: "sessions.new",
    args: { project: s.like.project, runtime: s.like.runtime, model: s.like.model, permissionMode: s.like.permissionMode },
    project: s.project ?? undefined,
    refresh: ["sessions"],
    disabled: !s.canResume,
    reason: s.resumeNote || undefined,
  };
}

function saveAsSetup(s: SessionDetailRow): ActionDef {
  const q = new URLSearchParams({
    name: s.projectName ? `${s.projectName} sessions` : "",
    runtime: s.like.runtime,
    model: s.like.model,
    permissionMode: s.like.permissionMode,
    project: s.like.project,
  });
  return { label: "Save as a setup", kind: "nav", to: `/setups/new?${q.toString()}` };
}

/**
 * The session's facts, each with where it was read from. Most come from the transcript; a string source
 * that is a path is a link `FieldTable` opens in the editor.
 */
export function fields(s: SessionDetailRow): FieldRow[] {
  const transcript = s.file;
  // Claude Code writes a small status file for each open session; Codex has nothing like it.
  const stateFile = s.pid && s.liveState && s.runtime === "Claude Code" ? `~/.claude/sessions/${s.pid}.json` : null;
  const process = stateFile ?? "the process list";
  return [
    {
      field: "Status",
      value: (
        <span className="flex flex-wrap items-baseline gap-2">
          <StatusCell session={s} />
          {statusNote(s) ? <span className="font-normal text-mute">{statusNote(s)}</span> : null}
        </span>
      ),
      source: s.pid ? process : "no process has it open",
      action: suggestedAction(s),
    },
    ...(s.pid ? [{ field: "Process", value: <Mono>{String(s.pid)}</Mono>, source: process }] : []),
    { field: "Project", value: <ProjectCell path={s.project} name={s.projectName} known={s.projectKnown} />, source: "the folder, matched against your projects" },
    { field: "Folder", value: <Mono>{s.cwd || "unknown"}</Mono>, source: transcript, action: s.cwd ? openAction(s.id, "Show folder", "folder", undefined, s.project) : undefined },
    { field: "Runtime", value: s.version ? `${s.runtime} ${s.version}` : s.runtime, source: transcript },
    { field: "Model", value: s.models.length ? <Mono>{s.models.join(", ")}</Mono> : dash, source: transcript },
    { field: "Permission mode", value: s.permissionMode || dash, source: transcript },
    { field: "Branch", value: s.branch ? <Mono>{s.branch}</Mono> : dash, source: transcript },
    { field: "Started", value: fmt.dateTime(s.started), source: transcript },
    { field: "Last active", value: s.lastActive ? <span title={fmt.ago(s.lastActive)}>{fmt.dateTime(s.lastActive)}</span> : dash, source: transcript },
    { field: "Length", value: <span title="From the transcript's first entry to its last">{fmt.duration(s.durationSecs)}</span>, source: transcript },
    { field: "Agent working", value: s.activeSecs ? <span title="The turn durations the runtime recorded, added up">{fmt.duration(s.activeSecs)}</span> : dash, source: transcript },
    { field: "Prompts", value: s.turns.toLocaleString(), source: transcript },
    { field: "Replies", value: s.replies.toLocaleString(), source: transcript },
    { field: "Tokens in", value: s.tokensIn.toLocaleString(), source: transcript },
    { field: "Tokens from cache", value: s.tokensCached.toLocaleString(), source: transcript },
    { field: "Tokens out", value: s.tokensOut.toLocaleString(), source: transcript },
    ...(s.openedIn ? [{ field: "Opened in", value: s.openedIn, source: process }] : []),
    // A trace, not a record the runtime kept: the first session of this runtime to start in the folder after MacBolt launched the setup.
    ...(s.setup ? [{ field: "Traced to setup", value: <Go to={setupPath(s.setup)}>{s.setup}</Go>, source: "launches.jsonl in MacBolt's data folder: the first session to start in that folder after the launch" }] : []),
    { field: "Transcript", value: <Mono className="break-all">{s.file}</Mono>, source: "sessions.get", action: openInEditor(s.file, undefined, "Open transcript") },
    { field: "Transcript size", value: fmt.bytes(s.bytes), source: "file size", action: openAction(s.id, "Show in Finder", "transcript", undefined, s.project) },
    { field: "Resume command", value: <Mono className="break-all">{s.resumeCommand}</Mono>, source: "sessions.resume" },
  ];
}

const toolColumns: Column<ToolCount>[] = [
  { key: "name", header: "Tool", value: (t) => t.name, mono: true },
  { key: "count", header: "Times", value: (t) => t.count, align: "right" },
  { key: "last", header: "Last used", value: (t) => t.last, cell: (t) => fmt.dateTime(t.last) },
];

/** Poll a live session's record: its status, the question it waits on and the last reply change by the minute. */
export function liveInterval(data: SessionDetail | undefined): number | false {
  return data?.found && data.session?.pid ? 15_000 : false;
}

/**
 * Keyed on the address, so moving to another session (a Codex helper thread, say) never shows the
 * previous record, or its picked prompt, under the new address while the new one loads.
 */
export function SessionScreen() {
  const id = fmt.dec(useParams().id);
  return <SessionRecord key={id} id={id} />;
}

function SessionRecord({ id }: { id: string }) {
  const navigate = useNavigate();
  const [narrow, setNarrow] = useNarrow();
  const [picked, setPicked] = useState<number | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const q = useCall<SessionDetail>("sessions.get", { id, ...narrowArgs(narrow) }, { placeholderData: keepPreviousData, refetchInterval: (q) => liveInterval(q.state.data) });
  const crumbs = [{ to: "/sessions", label: "Sessions" }];

  if (q.isLoading) return <Page title="Session" crumbs={crumbs}><Loading what="Reading the transcript" /></Page>;
  if (q.error) return <Page title="Session" crumbs={crumbs}><Problem error={q.error} retry={() => q.refetch()} /></Page>;
  const d = q.data;
  if (!d || !d.found) {
    return (
      <Page title="Session not found" crumbs={crumbs}>
        <Empty title="This session is not on this Mac" body={d?.reason} action={{ label: "Back to sessions", kind: "nav", to: "/sessions" }} />
      </Page>
    );
  }
  const s = d.session;
  const shown = picked == null ? null : d.prompts.find((p) => p.n === picked) ?? null;
  const codex = s.runtime === "Codex";
  /** Where an agent's record is: a Codex helper is a session of its own; a Claude Code agent has its own log. */
  const agentTo = (a: Subagent) => (codex ? sessionPath(a.id) : a.file ? agentPath(s.id, a.id) : undefined);

  const promptColumns: Column<SessionPrompt>[] = [
    { key: "n", header: "#", value: (p) => p.n, align: "right" },
    {
      key: "text",
      header: "Prompt",
      value: (p) => p.full,
      cell: (p) => (
        <>
          {p.text}
          {p.n === picked ? <Tag tone="act" className="ml-1.5">Shown below</Tag> : null}
        </>
      ),
    },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      cell: (p) => (
        <ActionButton
          action={{
            label: "Use again",
            kind: "launch",
            cmd: "sessions.new",
            // A reference, not the text: `full` is capped and has keys hidden, so the core reads the prompt from the transcript.
            args: { ...s.like, fromSession: s.id, promptN: p.n },
            project: s.project ?? undefined,
            refresh: ["sessions"],
            disabled: !s.canResume || p.reusable === false,
            reason: !s.canResume ? s.resumeNote || undefined : p.reusable === false ? "This prompt is longer than 60,000 characters, too long to pass on the command line." : undefined,
          }}
        />
      ),
    },
    { key: "time", header: "Time", value: (p) => p.time, cell: (p) => fmt.dateTime(p.time) },
    { key: "words", header: "Words", value: (p) => p.words, align: "right" },
  ];
  const fileColumns: Column<FileTouched>[] = [
    { key: "path", header: "File", value: (f) => f.path, mono: true },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      cell: (f) => <ActionButton action={{ ...openAction(s.id, "Show file", "file", f.full, s.project), disabled: !f.exists, reason: f.exists ? undefined : "This file no longer exists." }} />,
    },
    { key: "edits", header: "Edits", value: (f) => f.edits, align: "right" },
    { key: "writes", header: "Writes", value: (f) => f.writes, align: "right" },
    { key: "where", header: "Where", value: (f) => (f.inProject ? "In the project" : "Outside it") },
    { key: "first", header: "First", value: (f) => f.first, cell: (f) => fmt.dateTime(f.first) },
    { key: "last", header: "Last", value: (f) => f.last, cell: (f) => fmt.dateTime(f.last) },
  ];
  const agentColumns: Column<Subagent>[] = [
    { key: "description", header: "Agent", value: (a) => a.description || a.type },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      cell: (a) => {
        const to = agentTo(a);
        return <ActionButton action={{ label: "Open", kind: "nav", to, disabled: !to, reason: to ? undefined : "This agent left no log on disk." }} />;
      },
    },
    { key: "type", header: "Type", value: (a) => a.type },
    { key: "state", header: "State", value: (a) => (a.finished == null ? "" : a.finished ? "Finished" : "Not finished") },
    { key: "model", header: "Model", value: (a) => a.model, mono: true },
    { key: "started", header: "Started", value: (a) => a.started, cell: (a) => fmt.dateTime(a.started) },
    { key: "lastActive", header: "Last active", value: (a) => a.lastActive, cell: (a) => fmt.dateTime(a.lastActive) },
    { key: "by", header: "Started by", value: (a) => a.startedBy },
    { key: "size", header: "Log", value: (a) => a.bytes, cell: (a) => fmt.bytes(a.bytes), align: "right" },
  ];

  const main = (
    <>
      <div ref={top}>
        <Section title="Session" note={<Mono>{s.id}</Mono>}>
          <FieldTable rows={fields(s)} />
        </Section>
      </div>

      <Section title={d.activity.unit === "hour" ? "Activity by hour" : "Activity by day"} note="Prompts you sent and tools the agent ran · click a bar to see that time in the timeline">
        {d.activity.rows.length ? (
          <>
            <Bars
              data={d.activity.rows}
              xKey={d.activity.unit}
              series={[
                { key: "prompts", label: "Prompts" },
                { key: "tools", label: "Tool calls" },
              ]}
              stacked={false}
              height={160}
              onPick={(row) => {
                const span = spanOf(d.activity.unit, row);
                if (span) setNarrow(span);
              }}
            />
            <Bars
              data={d.activity.rows}
              xKey={d.activity.unit}
              series={[{ key: "tokensOut", label: "Tokens out" }]}
              format={fmt.count}
              height={120}
              onPick={(row) => {
                const span = spanOf(d.activity.unit, row);
                if (span) setNarrow(span);
              }}
            />
          </>
        ) : (
          <Empty title="Nothing with a time was recorded in this transcript" />
        )}
      </Section>

      <Section title="Prompts" note={`${d.prompts.length} in order · click one to read it in full`}>
        <DataTable id="session.prompts"
          rows={d.prompts}
          columns={promptColumns}
          rowKey={(p) => String(p.n)}
          onRowClick={(p) => setPicked(p.n === picked ? null : p.n)}
          tone={(p) => (p.n === picked ? "act" : undefined)}
          empty={{ title: "No prompts were typed in this session" }}
        />
        {shown ? (
          <div className="border-b border-hair bg-tint px-4 py-2" role="region" aria-label={`Prompt ${shown.n} in full`}>
            <div className="mb-1 flex flex-wrap items-center gap-3 text-xs text-mute">
              <span>
                Prompt {shown.n} · {fmt.dateTime(shown.time)} · {shown.words} words
              </span>
              {shown.historyId ? <Go to={promptPath(shown.historyId)}>Open in prompt history</Go> : null}
            </div>
            <pre className="max-h-72 overflow-auto font-sans text-sm whitespace-pre-wrap">{shown.full}</pre>
          </div>
        ) : null}
      </Section>

      <Section title="Files touched" note={`${d.files.length} edited or written · click a file to see its edits in the timeline`}>
        <DataTable id="session.files" rows={d.files} columns={fileColumns} rowKey={(f) => f.full} onRowClick={(f) => setNarrow({ role: "Tool", q: f.full.split("/").pop() ?? f.path })} empty={{ title: "This session did not edit or write any file" }} />
      </Section>

      <Section title="Timeline" note="Each entry opens the transcript at its line">
        <Timeline t={d.timeline} file={s.file} narrow={narrow} set={setNarrow} />
      </Section>
    </>
  );

  const side = (
    <>
      <Section title={needsAnswer(s) ? "Waiting on your answer" : "Last reply"} note={s.lastReplyTime ? fmt.ago(s.lastReplyTime) : undefined}>
        {s.lastReply ? (
          <div className={cn("max-h-96 overflow-auto border-b border-hair px-4 py-2", needsAnswer(s) && "bg-act-soft/60")} tabIndex={0} role="region" aria-label="Last reply">
            <Prose text={s.lastReply} />
          </div>
        ) : (
          <Empty title="The agent has not written a reply yet" />
        )}
      </Section>

      <Section title="Tools used" note="Click a tool to see its calls in the timeline">
        <DataTable id="session.tools" rows={d.tools} columns={toolColumns} rowKey={(x) => x.name} onRowClick={(x) => setNarrow({ role: "", q: "", tool: x.name })} searchable={false} empty={{ title: "No tools were used" }} />
      </Section>

      <Section title="Agents it started" note={d.subagents.length ? `${d.subagents.length} · click one on the map or in the table to open it` : undefined}>
        {d.subagents.length ? (
          <>
            <Flow
              nodes={d.flow.nodes}
              edges={d.flow.edges}
              height={Math.min(420, 140 + Math.min(d.subagents.length, 6) * 50)}
              onPick={(node) => {
                if (node === "session") {
                  top.current?.scrollIntoView({ block: "start" });
                  return;
                }
                const n = Number(node.replace(/^agent-/, ""));
                const a = node.startsWith("agent-") ? d.subagents[n] : undefined;
                const to = a ? agentTo(a) : undefined;
                if (to) navigate(to);
              }}
            />
            <DataTable id="session.subagents" rows={d.subagents} columns={agentColumns} rowKey={(a) => `${a.id}:${a.started ?? ""}`} rowTo={agentTo} tone={(a) => (a.finished === false ? "go" : undefined)} />
          </>
        ) : (
          <Empty title="This session did not start any other agent" />
        )}
      </Section>

      {d.pullRequests.length ? (
        <Section title="Pull requests it linked" note={`${d.pullRequests.length}`}>
          <DataTable id="session.pulls"
            rows={d.pullRequests}
            columns={[
              { key: "number", header: "Pull request", value: (p) => p.number, cell: (p) => (p.repository ? <Go to={pullPath(p.repository, p.number)}>#{p.number}</Go> : `#${p.number}`) },
              { key: "suggested", header: "Suggested", plain: true, cell: (p) => <ActionButton action={openAction(s.id, "Open on GitHub", "pr", p.url, s.project)} /> },
              { key: "repository", header: "Repository", value: (p) => p.repository, mono: true },
              { key: "time", header: "Linked", value: (p) => p.time, cell: (p) => fmt.dateTime(p.time) },
            ]}
            rowKey={(p) => p.url}
            rowTo={(p) => (p.repository ? pullPath(p.repository, p.number) : undefined)}
            searchable={false}
          />
        </Section>
      ) : null}
    </>
  );

  return (
    <Page
      title={s.title}
      sub={`${s.runtime} session in ${s.projectName || "an unknown folder"}, ${fmt.ago(s.lastActive) || "time unknown"}.`}
      crumbs={crumbs}
      actions={[{ ...suggestedAction(s), tone: s.status === "ended" ? "primary" : suggestedAction(s).tone }, likeAction(s), saveAsSetup(s)]}
    >
      <Split main={main} side={side} />
    </Page>
  );
}
