import { useParams } from "react-router-dom";
import { CodeEditor, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Source, fmt, useCall, type FieldRow } from "@/components/bolt";
import { Blank, ProjectName, ResultCell, agentTo, clock, localDay, shortId } from "./shared";
import type { AgentsList, EventAnswer, EventGone, EventRow } from "./types";

/** The timeline on the event's day, filtered to its session. */
const timelineAt = (e: EventRow) => `/agents?view=timeline&session=${fmt.enc(e.sessionId)}&day=${e.day}`;

function eventRows(e: EventRow, a: EventAnswer, agent: string, agentName: string): FieldRow[] {
  const source = a.line ? `${a.file}:${a.line}` : a.file;
  return [
    { field: "Time", value: <span title={e.receivedAt}>{`${fmt.dateTime(e.receivedAt)} (${clock(e.receivedAt)})`}</span>, source: "receivedAt, written by MacBolt's hook" },
    { field: "Event", value: e.event, source: "hook_event_name" },
    { field: "Tool", value: e.tool ? <Mono>{e.tool}</Mono> : <Blank />, source: e.tool ? "tool_name" : undefined },
    { field: "Result", value: e.ok && e.event !== "PostToolUse" ? <span className="font-normal text-mute">No result for this event</span> : <ResultCell ok={e.ok} event={e.event} />, source: "hook_event_name" },
    { field: "Took", value: e.durationMs != null ? `${e.durationMs.toLocaleString()} ms` : <Blank />, source: e.durationMs != null ? "duration_ms" : undefined },
    { field: "Detail", value: e.detail ? <Mono className="break-all whitespace-pre-wrap">{e.detail}</Mono> : <Blank />, source: e.detail ? "one line, redacted by the core" : undefined },
    {
      field: "Agent",
      value: <Go to={agentTo(e.agent)}>{e.agent === agent ? agentName : e.agentType || shortId(e.agent)}</Go>,
      source: e.agentType ? `the ${e.agentType} subagent` : "session_id",
    },
    { field: "Project", value: <ProjectName project={e.project} name={e.projectName} known={e.projectKnown} />, source: "cwd" },
    { field: "Folder", value: e.cwd ? <Mono className="break-all">{e.cwd}</Mono> : "Not known", source: "cwd" },
    {
      field: "Written to",
      value: a.line ? `Line ${a.line.toLocaleString()}` : "A line near the end",
      source: a.partial ? <span>{`${a.file}: only the end of this very large file was read, so the line number is not known`}</span> : source,
    },
  ];
}

/** Says what the raw view leaves out, in plain words. */
function scrubNote(a: EventAnswer): string {
  const parts = ["read-only", "anything that looks like a key is hidden"];
  if (a.leftOut.length) parts.push(`${a.leftOut.join(", ")} left out`);
  if (a.cut.length) parts.push(`${a.cut.join(", ")} cut to one line`);
  return parts.join(" · ");
}

/** One event of an agent's trail: its fields, and the line the hook wrote as the core lets the page show it. */
export function AgentEventScreen() {
  const params = useParams();
  const id = fmt.dec(params.id);
  const seq = fmt.dec(params.seq);
  // An event does not change once written: read once.
  const q = useCall<EventAnswer | EventGone>("agents.event", { id: seq, agent: id }, { staleTime: Infinity });
  // Only to name the agent in the way back: read once, not polled.
  const list = useCall<AgentsList>("agents.list", {}, { staleTime: 5 * 60_000, refetchOnWindowFocus: false });
  const row = list.data?.rows.find((r) => r.id === id);
  const agentName = row ? (row.kind === "subagent" ? row.agentType || row.title || "Subagent" : row.title || "Untitled session") : shortId(id);
  const crumbs = [
    { to: "/agents", label: "Agents" },
    { to: agentTo(id), label: agentName },
  ];

  if (q.isLoading) {
    return (
      <Page title="Event" crumbs={crumbs}>
        <Loading what="Reading the event" />
      </Page>
    );
  }
  if (q.data && q.data.available === false) {
    const day = seq.split(":")[0];
    return (
      <Page title="Event" crumbs={crumbs}>
        <Empty
          title="This event could not be found"
          body={
            <>
              {q.data.reason} The day's events are on the{" "}
              <Go to={`/agents?view=timeline&session=${fmt.enc(id.split("/")[0])}${/^\d{4}-\d{2}-\d{2}$/.test(day) && day !== localDay(new Date()) ? `&day=${day}` : ""}`}>timeline</Go>.
            </>
          }
          action={{ label: "Back to the agent", kind: "nav", to: agentTo(id) }}
        />
      </Page>
    );
  }
  if (q.error || !q.data) {
    return (
      <Page title="Event" crumbs={crumbs}>
        <Problem title="This event could not be read" error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }

  const a = q.data;
  const e = a.row;
  return (
    <Page
      title={e.tool ? `${e.event} · ${e.tool}` : e.event}
      sub={`${clock(e.receivedAt)} on ${fmt.day(e.day)}, from ${agentName}.`}
      crumbs={crumbs}
      actions={[
        { label: "Back to the trail", kind: "nav", to: agentTo(id) },
        { label: "Open on the timeline", kind: "nav", to: timelineAt(e) },
      ]}
    >
      <Section title="Event" note={a.line ? <Source value={`${a.file}:${a.line}`} /> : a.file}>
        <FieldTable rows={eventRows(e, a, id, agentName)} />
      </Section>
      <Section title="As the hook wrote it" note={scrubNote(a)}>
        <CodeEditor value={a.raw} language="json" readOnly height="420px" label="The event as JSON, read-only" />
      </Section>
    </Page>
  );
}
