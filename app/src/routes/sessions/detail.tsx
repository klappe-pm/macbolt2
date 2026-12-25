import { useState } from "react";
import { useParams } from "react-router-dom";
import { keepPreviousData } from "@tanstack/react-query";
import {
  ActionButton, Bars, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Split, Tag, fmt, useCall,
  type ActionDef, type Column, type FieldRow,
} from "@/components/bolt";
import { Prose } from "@/components/bolt/markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ProjectCell, StatusCell, dash, promptPath, suggestedAction, useSettled } from "./shared";
import type { FileTouched, SessionDetail, SessionDetailRow, SessionPrompt, Subagent, TimelineEntry, ToolCount } from "./types";

const PAGE = 50;
const ROLES = ["", "You", "Agent", "Tool"] as const;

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

function fields(s: SessionDetailRow): FieldRow[] {
  // Everything without a source of its own is read from the transcript, which has its own row.
  return [
    { field: "Status", value: <StatusCell session={s} />, source: s.pid ? `process ${s.pid}` : "no process has it open", action: suggestedAction(s) },
    { field: "Project", value: <ProjectCell path={s.project} name={s.projectName} known={s.projectKnown} /> },
    { field: "Folder", value: <Mono>{s.cwd || "unknown"}</Mono>, action: s.cwd ? openAction(s.id, "Show folder", "folder", undefined, s.project) : undefined },
    { field: "Runtime", value: s.version ? `${s.runtime} ${s.version}` : s.runtime },
    { field: "Model", value: s.models.length ? <Mono>{s.models.join(", ")}</Mono> : dash },
    { field: "Permission mode", value: s.permissionMode || dash },
    { field: "Branch", value: s.branch ? <Mono>{s.branch}</Mono> : dash },
    { field: "Started", value: fmt.dateTime(s.started) },
    { field: "Last active", value: s.lastActive ? `${fmt.dateTime(s.lastActive)} (${fmt.ago(s.lastActive)})` : dash },
    { field: "Length", value: fmt.duration(s.durationSecs), source: "first entry to last" },
    { field: "Agent working", value: s.activeSecs ? fmt.duration(s.activeSecs) : dash },
    { field: "Turns", value: `${s.turns} prompts, ${s.replies} replies` },
    { field: "Tokens in", value: s.tokensIn.toLocaleString() },
    { field: "Tokens from cache", value: s.tokensCached.toLocaleString() },
    { field: "Tokens out", value: s.tokensOut.toLocaleString() },
    ...(s.openedIn ? [{ field: "Opened in", value: s.openedIn, source: "~/.claude/sessions" }] : []),
    { field: "Transcript", value: <><Mono className="break-all">{s.file}</Mono> <span className="font-normal text-mute">{fmt.bytes(s.bytes)}</span></>, action: openAction(s.id, "Show in Finder", "transcript", undefined, s.project) },
    { field: "Resume command", value: <Mono className="break-all">{s.resumeCommand}</Mono>, source: "what Resume runs" },
  ];
}

const toolColumns: Column<ToolCount>[] = [
  { key: "name", header: "Tool", value: (t) => t.name, mono: true },
  { key: "count", header: "Times", value: (t) => t.count, align: "right" },
  { key: "last", header: "Last used", value: (t) => t.last, cell: (t) => fmt.dateTime(t.last) },
];

const timelineColumns: Column<TimelineEntry>[] = [
  { key: "n", header: "#", value: (e) => e.n, align: "right", plain: true },
  { key: "time", header: "When", value: (e) => e.time, cell: (e) => fmt.dateTime(e.time), plain: true },
  { key: "role", header: "Who", value: (e) => e.role, plain: true, cell: (e) => <Tag tone={e.role === "You" ? "act" : "none"}>{e.role}</Tag> },
  { key: "text", header: "What", value: (e) => e.text, plain: true, cell: (e) => <span className={cn(e.role === "Tool" && "font-mono text-xs")}>{e.text}</span> },
];

export function SessionScreen() {
  const id = fmt.dec(useParams().id);
  const [offset, setOffset] = useState(0);
  const [role, setRole] = useState<(typeof ROLES)[number]>("");
  const [find, setFind] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const settledFind = useSettled(find);
  const q = useCall<SessionDetail>("sessions.get", { id, offset, limit: PAGE, role, q: settledFind }, { placeholderData: keepPreviousData });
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
  const filter = (nextRole: (typeof ROLES)[number], text: string) => {
    setRole(nextRole);
    setFind(text);
    setOffset(0);
  };
  const shown = picked == null ? null : d.prompts.find((p) => p.n === picked) ?? null;
  const t = d.timeline;

  const promptColumns: Column<SessionPrompt>[] = [
    { key: "n", header: "#", value: (p) => p.n, align: "right" },
    { key: "text", header: "Prompt", value: (p) => p.full, cell: (p) => p.text },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      cell: (p) => (
        <ActionButton
          action={{ label: "Use again", kind: "launch", cmd: "sessions.new", args: { ...s.like, prompt: p.full }, project: s.project ?? undefined, refresh: ["sessions"], disabled: !s.canResume, reason: s.resumeNote || undefined }}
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
      cell: (a) =>
        s.runtime === "Codex" ? (
          <Go to={`/sessions/${fmt.enc(a.id)}`}>Open</Go>
        ) : (
          <ActionButton action={{ ...openAction(s.id, "Show log", "agent", a.id, s.project), disabled: !a.file, reason: a.file ? undefined : "This agent left no log on disk." }} />
        ),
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
      <Section title="Session" note={<Mono>{s.id}</Mono>}>
        <FieldTable rows={fields(s)} />
      </Section>

      <Section title={d.activity.unit === "hour" ? "Activity by hour" : "Activity by day"} note="Prompts you sent and tools the agent ran">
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
            />
            <Bars data={d.activity.rows} xKey={d.activity.unit} series={[{ key: "tokensOut", label: "Tokens out" }]} format={fmt.count} height={120} />
          </>
        ) : (
          <Empty title="Nothing with a time was recorded in this transcript" />
        )}
      </Section>

      <Section title="Prompts" note={`${d.prompts.length} in order · click one to read it in full`}>
        <DataTable
          rows={d.prompts}
          columns={promptColumns}
          rowKey={(p) => String(p.n)}
          onRowClick={(p) => setPicked(p.n === picked ? null : p.n)}
          tone={(p) => (p.n === picked ? "act" : undefined)}
          empty={{ title: "No prompts were typed in this session" }}
        />
        {shown ? (
          <div className="border-b border-hair bg-tint px-4 py-2">
            <div className="mb-1 flex items-center gap-3 text-xs text-mute">
              <span>
                Prompt {shown.n} · {fmt.dateTime(shown.time)} · {shown.words} words
              </span>
              {shown.historyId ? <Go to={promptPath(shown.historyId)}>Open in prompt history</Go> : null}
            </div>
            <pre className="max-h-72 overflow-auto font-sans text-sm whitespace-pre-wrap">{shown.full}</pre>
          </div>
        ) : null}
      </Section>

      <Section title="Files touched" note={`${d.files.length} edited or written`}>
        <DataTable rows={d.files} columns={fileColumns} rowKey={(f) => f.full} onRowClick={(f) => filter("Tool", f.full.split("/").pop() ?? f.path)} empty={{ title: "This session did not edit or write any file" }} />
      </Section>

      <Section
        title="Timeline"
        note={
          <span className="flex flex-wrap items-center gap-2">
            {t.total === t.all ? `${t.all} entries, newest first` : `${t.total} of ${t.all} entries`}
            <span className="inline-flex" role="group" aria-label="Who">
              {ROLES.map((r) => (
                <Button
                  key={r || "all"}
                  size="xs"
                  variant="ghost"
                  aria-pressed={role === r}
                  className={cn("rounded-none px-1.5", role === r && "bg-rule text-background hover:bg-rule hover:text-background")}
                  onClick={() => filter(r, find)}
                >
                  {r || "All"}
                </Button>
              ))}
            </span>
            <Input
              aria-label="Find in the timeline"
              placeholder="Find"
              className="h-6 w-36 px-1.5 text-xs"
              value={find}
              onChange={(e) => filter(role, e.target.value)}
            />
          </span>
        }
      >
        <DataTable rows={t.entries} columns={timelineColumns} rowKey={(e) => String(e.n)} searchable={false} empty={{ title: find || role ? "Nothing in the timeline matches" : "The timeline is empty" }} />
        {t.total > PAGE ? (
          <div className="flex items-center gap-2 px-4 py-1.5 text-xs text-mute">
            {t.total ? `${offset + 1} to ${Math.min(offset + PAGE, t.total)} of ${t.total}` : null}
            <Button size="xs" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              Newer
            </Button>
            <Button size="xs" variant="outline" disabled={offset + PAGE >= t.total} onClick={() => setOffset(offset + PAGE)}>
              Older
            </Button>
          </div>
        ) : null}
      </Section>
    </>
  );

  const side = (
    <>
      <Section title={s.status === "waiting" ? "Waiting on this reply" : "Last reply"} note={s.lastReplyTime ? fmt.ago(s.lastReplyTime) : undefined}>
        {s.lastReply ? (
          <div className={cn("max-h-96 overflow-auto border-b border-hair px-4 py-2", s.status === "waiting" && "bg-act-soft/60")} tabIndex={0} aria-label="Last reply">
            <Prose text={s.lastReply} />
          </div>
        ) : (
          <Empty title="The agent has not written a reply yet" />
        )}
      </Section>

      <Section title="Tools used" note="Click a tool to see its calls in the timeline">
        <DataTable rows={d.tools} columns={toolColumns} rowKey={(x) => x.name} onRowClick={(x) => filter("Tool", x.name)} searchable={false} empty={{ title: "No tools were used" }} />
      </Section>

      <Section title="Agents it started" note={d.subagents.length ? `${d.subagents.length}` : undefined}>
        {d.subagents.length ? (
          <>
            <Flow nodes={d.flow.nodes} edges={d.flow.edges} height={Math.min(420, 140 + Math.min(d.subagents.length, 6) * 50)} />
            <DataTable rows={d.subagents} columns={agentColumns} rowKey={(a) => `${a.id}:${a.started ?? ""}`} />
          </>
        ) : (
          <Empty title="This session did not start any other agent" />
        )}
      </Section>

      {d.pullRequests.length ? (
        <Section title="Pull requests it linked" note={`${d.pullRequests.length}`}>
          <DataTable
            rows={d.pullRequests}
            columns={[
              { key: "number", header: "Pull request", value: (p) => p.number, cell: (p) => `#${p.number}` },
              { key: "suggested", header: "Suggested", plain: true, cell: (p) => <ActionButton action={openAction(s.id, "Open", "pr", p.url, s.project)} /> },
              { key: "repository", header: "Repository", value: (p) => p.repository, mono: true },
              { key: "time", header: "Linked", value: (p) => p.time, cell: (p) => fmt.dateTime(p.time) },
            ]}
            rowKey={(p) => p.url}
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
