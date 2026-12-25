import { useParams, useSearchParams } from "react-router-dom";
import {
  ActionButton, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Source, Split, fmt, useCall, useRunAction,
  type ActionDef, type Column, type FieldRow,
} from "@/components/bolt";
import {
  Blank, Clipped, HOOKS_TAB, Notes, ProjectName, ResultCell, STATE_WORD, StateCell, agentTo, clock, costBlank, costsPending, eventTo, eventTone, otherNotes, ready, resultWord, sessionTo, setupTo, shortId, stopAction, useAgents, localDay,
} from "./shared";
import type { AgentDetail, AgentGone, AgentRow, AgentState, ConfigSummary, EventRow, LoadedFile, LoadedFiles } from "./types";

const crumbsBase = [{ to: "/agents", label: "Agents" }];

/** The Configuration screen for each kind `config.summary` counts. Literal paths, so every link is checked. */
const KIND_TO: Record<string, string> = {
  skills: "/config",
  commands: "/config",
  rules: "/config/rules",
  hooks: "/config/hooks",
  mcp: "/config/mcp",
  agents: "/config/agents",
  agentfiles: "/config/agents",
  permissions: "/config/permissions",
  runtimes: "/config/runtimes",
  models: "/config/models",
  plugins: "/config/plugins",
};

const live = (s: string | undefined) => s === "running" || s === "waiting";

/** The timeline filtered to a session, on the day it was last heard from when that is not today. */
function timelineOf(session: string, lastEventAt: string | null): string {
  const day = localDay(lastEventAt);
  const today = localDay(new Date());
  return `/agents?view=timeline&session=${fmt.enc(session)}${day && day !== today ? `&day=${day}` : ""}`;
}

/** The trail's columns. Every row opens that event; an event from one of its subagents also links that agent. */
function trailColumns(id: string): Column<EventRow>[] {
  return [
    { key: "when", header: "When", value: (e) => e.receivedAt, cell: (e) => (
        <span title={fmt.dateTime(e.receivedAt)}>
          <Go to={eventTo(id, e.id)} className="font-mono">
            {clock(e.receivedAt)}
          </Go>
        </span>
      ),
    },
    {
      key: "event",
      header: "Event",
      value: (e) => e.event,
      cell: (e) =>
        e.agent !== id ? (
          <>
            {e.event}{" "}
            <span className="text-xs text-mute">
              from <Go to={agentTo(e.agent)}>{e.agentType || "a subagent"}</Go>
            </span>
          </>
        ) : (
          e.event
        ),
    },
    { key: "tool", header: "Tool", value: (e) => e.tool, mono: true, cell: (e) => e.tool ?? <Blank /> },
    { key: "detail", header: "Detail", value: (e) => e.detail, cell: (e) => <Clipped text={e.detail} /> },
    { key: "took", header: "Took (ms)", value: (e) => e.durationMs, align: "right", cell: (e) => (e.durationMs != null ? e.durationMs.toLocaleString() : <Blank />) },
    { key: "result", header: "Result", value: (e) => resultWord(e.ok, e.event), cell: (e) => <ResultCell ok={e.ok} event={e.event} /> },
  ];
}

/** The command an agent's record is read with: the source of a value no event, process or transcript gave. */
const AGENT_CMD = "agents.get";
const NO_EVENTS = "No hook events heard";

function sessionRows(r: AgentRow, d: AgentDetail, parentTitle: string | null): FieldRow[] {
  const pending = costsPending(d.notes);
  const transcript = d.transcript ?? r.transcript;
  // Where the core read each value: "hook event <day>:<line>", "process <pid>" or the transcript file.
  const from = (k: keyof NonNullable<AgentRow["sources"]>) => r.sources?.[k] ?? undefined;
  return [
    { field: "Status", value: <StateCell row={r} />, source: r.hooked ? "hook events" : r.pid ? `process ${r.pid}` : (transcript ?? "sessions.list") },
    ...(r.kind === "subagent" && r.parent
      ? [{ field: "Started by", value: <Go to={agentTo(r.parent)}>{parentTitle || shortId(r.parent)}</Go>, source: from("since") ?? "SubagentStart event" }]
      : []),
    { field: "Project", value: <ProjectName project={r.project} name={r.projectName} known={r.projectKnown} />, source: from("project") ?? AGENT_CMD },
    { field: "Folder", value: !r.cwd ? "Not known" : r.projectKnown ? <Source value={r.cwd} className="font-mono text-xs break-all" /> : <Mono className="break-all">{r.cwd}</Mono>, source: from("cwd") ?? AGENT_CMD },
    { field: "Runtime", value: r.runtime, source: r.entrypoint ? `opened in ${r.entrypoint}` : r.pid ? `process ${r.pid}` : AGENT_CMD },
    ...(r.agentType ? [{ field: "Agent type", value: r.agentType, source: from("agentType") ?? AGENT_CMD }] : []),
    { field: "Model", value: r.model ? <Mono>{r.model}</Mono> : "Not known", source: from("model") ?? AGENT_CMD },
    { field: "Permission mode", value: r.permissionMode || "Not known", source: from("permissionMode") ?? AGENT_CMD },
    { field: "Started", value: r.since ? fmt.dateTime(r.since) : "Not known", source: from("since") ?? AGENT_CMD },
    { field: "Last event", value: r.lastEventAt ? <span title={fmt.dateTime(r.lastEventAt)}>{fmt.ago(r.lastEventAt)}</span> : "None heard", source: r.lastEvent ? `${r.lastEvent} hook event` : r.hooked ? "hook events" : AGENT_CMD },
    { field: "Tool calls", value: r.toolCalls, source: r.hooked ? "hook events today" : NO_EVENTS },
    { field: "Failures", value: r.failures > 0 ? <span className="text-stop">{r.failures} failed</span> : "None", source: r.hooked ? "hook events today" : NO_EVENTS },
    { field: "Cost today", value: r.costToday != null ? fmt.money(r.costToday) : <span className="font-normal text-mute">{costBlank(r, pending)}</span>, source: "usage index" },
    { field: "Setup", value: r.setup ? <Go to={setupTo(r.setup)}>{r.setup}</Go> : "None recorded", source: r.setup ? "sessions.list" : "MacBolt records the setup of sessions it starts" },
    { field: "Transcript", value: transcript ? <Source value={transcript} className="font-mono text-xs break-all" /> : "Not known", source: transcript ? "Claude Code's transcript file" : AGENT_CMD },
  ];
}

function configRows(c: ConfigSummary): FieldRow[] {
  const out: FieldRow[] = [];
  if (c.sourceRoot) out.push({ field: "Source tree", value: <Mono className="break-all">{c.sourceRoot}</Mono>, source: c.sourceRoot, action: { label: "Open Configuration", kind: "nav", to: "/config" } });
  if (c.matrixFile) out.push({ field: "Delivery matrix", value: <Mono className="break-all">{c.matrixFile}</Mono>, source: c.matrixFile });
  for (const k of c.kinds ?? []) {
    const to = KIND_TO[k.kind];
    out.push({
      key: k.kind,
      field: `${k.label}s`,
      value: k.total,
      source: c.sourceRoot,
      action: to ? { label: "Show", kind: "nav", to, subject: `${k.label}s` } : undefined,
    });
  }
  if (c.pending != null) out.push({ field: "Waiting to sync", value: c.pending, source: c.engine ?? "config.summary", action: { label: "Review sync", kind: "nav", to: "/config/sync" } });
  if (c.branch) out.push({ field: "Source branch", value: <Mono>{c.branch}</Mono>, source: c.sourceRoot });
  return out;
}

const SCOPE_TITLE: Record<LoadedFile["scope"], string> = {
  folder: "The session's folder",
  repository: "Its repository root",
  user: "Yours, for every project",
  managed: "Set for this Mac by an administrator",
};

/** A file path: a link that opens it when it exists and MacBolt may open it, plain text otherwise. */
function filePath(f: LoadedFile) {
  if (f.opens) return f.path;
  return <span className={f.exists ? undefined : "text-mute/70"}>{f.path}</span>;
}

/** The files the runtime reads at start, grouped by where they live, each marked there or not. */
function LoadedFilesTable({ files }: { files: LoadedFiles }) {
  const scopes = (["folder", "repository", "user", "managed"] as const).filter((s) => files.files.some((f) => f.scope === s));
  return (
    <>
      {scopes.map((scope) => (
        <div key={scope}>
          <h3 className="border-b border-hair px-4 py-1 text-xs font-semibold break-words text-mute">
            {SCOPE_TITLE[scope]}
            {scope === "folder" ? <span className="font-normal"> · {files.folder}</span> : scope === "repository" && files.root ? <span className="font-normal"> · {files.root}</span> : null}
          </h3>
          <FieldTable
            rows={files.files
              .filter((f) => f.scope === scope)
              .map((f) => ({
                key: f.path,
                field: f.path.endsWith(`/.claude/${f.file}`) ? `.claude/${f.file}` : f.file,
                value: (
                  <>
                    {f.exists ? "There" : <span className="font-normal text-mute">Not there</span>}
                    <span className="block text-xs font-normal text-mute">{f.about}</span>
                  </>
                ),
                source: filePath(f),
              }))}
          />
        </div>
      ))}
    </>
  );
}

/** One agent a session started, as the table beside the graph lists it. */
interface SubRow {
  id: string;
  label: string;
  state: string;
  tool: string | null;
  tone: AgentRow["tone"];
}

/** The core draws a subagent's box detail as "state · last tool"; the table gives each its own column. */
function fromNode(n: { id: string; label: string; detail?: string; tone?: AgentRow["tone"] }): SubRow {
  const [state, ...tool] = (n.detail ?? "").split(" · ");
  return { id: n.id, label: n.label, state, tool: tool.join(" · ") || null, tone: n.tone ?? "none" };
}

/**
 * The agents a session started: the core's tree as a chart, and the same agents as a table for the keyboard.
 * The core draws at most 23 boxes and folds the rest into a "more" box; the running ones past that come from
 * `agents.list`, and the finished ones are on the session's timeline, which the table says and links to.
 */
function Started({ d, sessionId }: { d: AgentDetail; sessionId: string }) {
  const run = useRunAction();
  const root = d.tree.nodes[0]?.id;
  const more = d.tree.nodes.find((n) => n.id === "more");
  const list = useAgents(Boolean(more));
  const drawn = d.tree.nodes.filter((n) => n.id !== root && n.id !== "more").map(fromNode);
  const seen = new Set(drawn.map((s) => s.id));
  const extra: SubRow[] = more
    ? (list.data?.rows ?? [])
        .filter((r) => r.kind === "subagent" && r.parent === sessionId && !seen.has(r.id))
        .map((r) => ({ id: r.id, label: r.agentType || r.title || "Agent", state: r.state, tool: r.lastTool, tone: r.tone }))
    : [];
  const subs = [...drawn, ...extra];
  const timeline = timelineOf(sessionId, d.row.lastEventAt);
  if (!subs.length) return <Empty title="It has not started any subagent today" body="Subagents appear here from the hook's SubagentStart events." />;
  const rows = Math.min(6, d.tree.nodes.length - 1);
  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="min-w-0 border-b border-hair xl:border-r">
        <Flow
          nodes={d.tree.nodes.map((n) => (n.id === "more" ? { ...n, detail: "Pick to see them on the timeline" } : n))}
          edges={d.tree.edges}
          height={rows * 76 + 40}
          onPick={(id) => {
            if (id === root) return;
            if (id === "more") return void run({ label: "Open its timeline", kind: "nav", to: timeline });
            void run({ label: "Open agent", kind: "nav", to: agentTo(id) });
          }}
        />
      </div>
      <div className="min-w-0">
        <DataTable
          id="agent-subagents"
          rows={subs}
          rowKey={(s) => s.id}
          rowTo={(s) => agentTo(s.id)}
          tone={(s) => (s.tone === "none" ? undefined : s.tone)}
          columns={[
            { key: "agent", header: "Agent", value: (s) => s.label, cell: (s) => <Go to={agentTo(s.id)}>{s.label}</Go> },
            { key: "state", header: "State", value: (s) => STATE_WORD[s.state as AgentState] ?? s.state, cell: (s) => (s.state ? <StateCell row={{ state: s.state as AgentState, tone: s.tone }} /> : <Blank />) },
            { key: "tool", header: "Last tool", value: (s) => s.tool, mono: true, cell: (s) => s.tool ?? <Blank /> },
          ]}
        />
        {more ? (
          <p className="border-b border-hair px-4 py-2 text-xs text-mute">
            {more.label} {more.label.startsWith("1 ") ? "is" : "are"} not drawn.{" "}
            {list.isLoading ? "Reading the running ones… " : extra.length ? `The ${extra.length} still running are listed above. ` : null}
            Every one it started today, finished ones included, is on <Go to={timeline}>its timeline</Go>.
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function AgentDetailScreen() {
  const { id: raw } = useParams();
  const id = fmt.dec(raw);
  const [params] = useSearchParams();
  const newest = params.get("order") === "newest";
  const q = useCall<AgentDetail | AgentGone>("agents.get", { id }, { refetchInterval: (query) => {
    const data = query.state.data;
    return data && data.available !== false && live(data.row?.state) ? 5_000 : 30_000;
  } });
  const sessionId = id.split("/")[0];

  if (q.isLoading) {
    return (
      <Page title={shortId(id)} crumbs={crumbsBase}>
        <Loading what="Reading the agent's events" />
      </Page>
    );
  }
  if (q.data && q.data.available === false) {
    const gone = q.data;
    return (
      <Page title={shortId(id)} crumbs={crumbsBase} sub="Not live, and not heard from today.">
        <Empty
          title="This agent is no longer running"
          body={
            <>
              {gone.reason} Agents lists the sessions live or heard from today. If the hook heard from it on an earlier day, those events are on the{" "}
              <Go to={`/agents?view=timeline&session=${fmt.enc(sessionId)}`}>timeline</Go>, a day at a time.
              {gone.sessionTo ? (
                <>
                  {" "}Its transcript is on <Go to={gone.sessionTo}>its session in Sessions</Go>.
                </>
              ) : null}
            </>
          }
          action={{ label: "Back to Agents", kind: "nav", to: "/agents" }}
        />
      </Page>
    );
  }
  if (q.error || !q.data) {
    return (
      <Page title={shortId(id)} crumbs={crumbsBase}>
        <Problem title="This agent could not be read" error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }

  const d = q.data;
  const r = d.row;
  const parentTitle = r.parent ? (d.tree.nodes[0]?.id === r.parent ? d.tree.nodes[0].label : null) : null;
  const title = r.kind === "subagent" ? r.agentType || r.title || "Subagent" : r.title || "Untitled session";
  const crumbs = r.kind === "subagent" && r.parent ? [...crumbsBase, { to: agentTo(r.parent), label: parentTitle || shortId(r.parent) }] : crumbsBase;

  const actions: ActionDef[] = [];
  if (r.suggested) actions.push(ready(r.suggested, title));
  const stop = stopAction(r);
  if (stop) actions.push(stop);
  actions.push({ label: "Open session", kind: "nav", to: sessionTo(sessionId) });

  const events = newest ? [...d.events].reverse() : d.events;
  const here = agentTo(id);
  const order: ActionDef = newest
    ? { label: "Newest first", kind: "nav", to: here, current: true }
    : { label: "Newest first", kind: "nav", to: `/agents/${fmt.enc(id)}?order=newest` };

  return (
    <Page
      title={title}
      sub={`${[r.kind === "subagent" ? "Subagent" : r.runtime, r.projectName ? `in ${r.projectName}` : null].filter(Boolean).join(" ")}${r.since ? `, since ${fmt.ago(r.since)}` : ""}.`}
      crumbs={crumbs}
      actions={actions}
    >
      <Notes notes={otherNotes(d.notes)} />
      <Split
        main={
          <>
            <Section
              title="Event trail"
              note={
                <>
                  {d.eventsTruncated ? `the last ${d.events.length} of ${d.eventsTotal} today` : `${d.eventsTotal} today`} · {newest ? "newest first" : "oldest first"}
                  <ActionButton action={order} />
                </>
              }
            >
              <DataTable
                id="agent-events"
                rows={events}
                columns={trailColumns(id)}
                rowKey={(e) => e.id}
                rowTo={(e) => eventTo(id, e.id)}
                tone={eventTone}
                empty={
                  r.hooked
                    ? {
                        title: "No event from this agent today",
                        body: "The trail holds today's events. Earlier ones are on the timeline, a day at a time.",
                        action: { label: "Open its timeline", kind: "nav", to: timelineOf(sessionId, r.lastEventAt) },
                      }
                    : {
                        title: "No hook events for this session",
                        body: "MacBolt's hook has not heard from it, so its state is read from its process and transcript. Install the hook to see each tool call here.",
                        action: { label: "Open the Hooks tab", kind: "nav", to: HOOKS_TAB },
                      }
                }
              />
            </Section>
            {r.kind === "session" ? (
              <Section title="Agents it started" note={r.subagents > 0 ? `${r.subagents} today` : undefined}>
                <Started d={d} sessionId={sessionId} />
              </Section>
            ) : null}
            <Section title="Loaded configuration" note={d.files?.note ?? "the files a runtime reads at start for the session's folder"}>
              {d.files && d.files.available !== false ? (
                <LoadedFilesTable files={d.files} />
              ) : (
                <Empty title="No folder is known for this session" body="The files Claude Code reads at start depend on the folder it runs in, and MacBolt has not heard which one this is." />
              )}
            </Section>
            <Section title="Runtime configuration on this Mac" note="what every session on this Mac loads; it has no per-project scope">
              {d.configuration && d.configuration.available !== false ? (
                <FieldTable rows={configRows(d.configuration)} />
              ) : (
                <Empty
                  title="The loaded configuration could not be read"
                  body={d.configuration?.reason ?? "MacBolt reads it from the agent-runtime-config source tree."}
                  action={{ label: "Open Configuration", kind: "nav", to: "/config" }}
                />
              )}
            </Section>
          </>
        }
        side={
          <Section title="Session" note={r.hooked ? "from hook events" : "from its process and transcript"}>
            <FieldTable rows={sessionRows(r, d, parentTitle)} />
          </Section>
        }
      />
    </Page>
  );
}
