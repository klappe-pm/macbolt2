import { ActionButton, Actions, DataTable, Go, Loading, Problem, Section, fmt, type Column } from "@/components/bolt";
import {
  Blank, Chips, FilterBar, HookLine, Notes, ProjectName, STATE_WORD, StateCell, agentTo, costBlank, costsPending, otherNotes, ready, setupTo, stopAction, useAgents, useFilters,
} from "./shared";
import { START } from "./start";
import type { AgentRow, AgentState } from "./types";

type Show = "all" | AgentState | "subagents";

const SHOW: Show[] = ["all", "running", "waiting", "idle", "finished", "subagents"];
const CHIP_WORD: Record<Show, string> = { all: "All", ...STATE_WORD, subagents: "Subagents" };

const shown = (r: AgentRow, show: Show) => (show === "all" ? true : show === "subagents" ? r.kind === "subagent" : r.state === show);

/** Columns left out while no row shown has a value for them. */
const OPTIONAL = new Set(["parent", "setup", "lastTool", "model"]);

function columns(rows: AgentRow[], titles: Map<string, string>, pending: boolean): Column<AgentRow>[] {
  const all: Column<AgentRow>[] = [
    {
      key: "agent",
      header: "Agent",
      value: (r) => r.title || r.agentType || "Untitled session",
      cell: (r) =>
        r.kind === "subagent" ? (
          <span className="block pl-4">
            <Go to={agentTo(r.id)}>{r.agentType || r.title || "Agent"}</Go>
          </span>
        ) : (
          <Go to={agentTo(r.id)} className="font-bold">
            {r.title || "Untitled session"}
          </Go>
        ),
    },
    { key: "suggested", header: "Suggested", plain: true, value: (r) => r.suggested?.label, cell: (r) => (r.suggested ? <ActionButton action={ready(r.suggested, r.title)} /> : null) },
    { key: "state", header: "State", value: (r) => STATE_WORD[r.state], cell: (r) => <StateCell row={r} /> },
    {
      key: "parent",
      header: "Parent",
      value: (r) => (r.parent ? titles.get(r.parent) ?? r.parent : null),
      cell: (r) => (r.parent ? <Go to={agentTo(r.parent)}>{`↳ ${titles.get(r.parent) || "Its session"}`}</Go> : null),
    },
    { key: "project", header: "Project", value: (r) => r.projectName, cell: (r) => <ProjectName project={r.project} name={r.projectName} known={r.projectKnown} /> },
    { key: "since", header: "Since", value: (r) => r.since, cell: (r) => (r.since ? <span title={fmt.dateTime(r.since)}>{fmt.ago(r.since)}</span> : null) },
    {
      key: "lastEvent",
      header: "Last event",
      value: (r) => r.lastEventAt,
      cell: (r) => (r.lastEventAt ? <span title={r.lastEvent ? `${r.lastEvent}, ${fmt.dateTime(r.lastEventAt)}` : fmt.dateTime(r.lastEventAt)}>{fmt.ago(r.lastEventAt)}</span> : null),
    },
    { key: "lastTool", header: "Last tool", value: (r) => r.lastTool, mono: true },
    // These three come only from hook events: without them MacBolt does not know, so it shows a blank, not 0.
    { key: "toolCalls", header: "Tool calls", value: (r) => (r.hooked ? r.toolCalls : null), align: "right", cell: (r) => (r.hooked ? r.toolCalls : <Blank title={UNHOOKED} />) },
    {
      key: "failures",
      header: "Failures",
      value: (r) => (r.hooked ? r.failures : null),
      align: "right",
      cell: (r) => (!r.hooked ? <Blank title={UNHOOKED} /> : r.failures > 0 ? <span className="font-semibold text-stop">{r.failures} failed</span> : <span>0</span>),
    },
    { key: "subagents", header: "Subagents", value: (r) => (r.hooked ? r.subagents : null), align: "right", cell: (r) => (r.hooked ? r.subagents : <Blank title={UNHOOKED} />) },
    {
      key: "cost",
      header: "Cost today",
      value: (r) => r.costToday,
      align: "right",
      cell: (r) => (r.costToday != null ? fmt.money(r.costToday) : <Blank title={costBlank(r, pending)} />),
    },
    { key: "runtime", header: "Runtime", value: (r) => r.runtime },
    { key: "model", header: "Model", value: (r) => r.model, mono: true },
    { key: "setup", header: "Setup", value: (r) => r.setup, cell: (r) => (r.setup ? <Go to={setupTo(r.setup)}>{r.setup}</Go> : null) },
    {
      key: "actions",
      header: "Stop",
      plain: true,
      cell: (r) => {
        const stop = stopAction(r);
        return stop ? <Actions actions={[stop]} /> : null;
      },
    },
  ];
  return all.filter((c) => !OPTIONAL.has(c.key) || rows.some((r) => c.value?.(r) != null && c.value(r) !== ""));
}


const UNHOOKED = "Not known: this session has sent no hook events. Install the hook on the Hooks tab to count tool calls, failures and subagents.";

export function AgentsTab() {
  const q = useAgents();
  const filters = useFilters();
  const raw = filters.get("state");
  const show: Show = SHOW.includes(raw as Show) ? (raw as Show) : "all";
  if (q.isLoading) return <Loading what="Reading live sessions, processes and hook events" />;
  if (q.error || !q.data) return <Problem title="The agents could not be read" error={q.error} retry={() => q.refetch()} />;
  const d = q.data;
  const rows = d.rows ?? [];
  const titles = new Map(rows.filter((r) => r.kind === "session").map((r) => [r.id, r.title]));
  const visible = rows.filter((r) => shown(r, show));
  const pending = costsPending(d.notes);
  const count = (s: Show) => rows.filter((r) => shown(r, s)).length;
  return (
    <>
      <HookLine hooks={d.hooks} />
      <Notes notes={otherNotes(d.notes)} />
      <FilterBar>
        <Chips<Show>
          label="Show"
          value={show}
          options={SHOW.map((s) => ({ value: s, label: CHIP_WORD[s], count: count(s) }))}
          onChange={(v) => filters.set({ state: v === "all" ? null : v })}
        />
      </FilterBar>
      <Section title="Live agents" note={`read ${fmt.ago(d.readAt)}`}>
        <DataTable
          id="agents"
          rows={visible}
          columns={columns(visible, titles, pending)}
          rowKey={(r) => r.id}
          rowTo={(r) => agentTo(r.id)}
          tone={(r) => (r.tone === "none" ? undefined : r.tone)}
          projectOf={(r) => r.project}
          empty={
            rows.length && show !== "all"
              ? { title: show === "subagents" ? "No subagent is running" : `No agent is ${CHIP_WORD[show].toLowerCase()}`, action: { label: "Show all agents", kind: "nav", to: "/agents" } }
              : {
                  title: "No agent is running. Start one from a setup.",
                  body: (
                    <>
                      Claude Code and Codex sessions show up here while they run, with their subagents.
                      <br />
                      Status is read from MacBolt's hook once it is installed, and from each process until then.
                    </>
                  ),
                  action: START,
                }
          }
        />
      </Section>
    </>
  );
}
