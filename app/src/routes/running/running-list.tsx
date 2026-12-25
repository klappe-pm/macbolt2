import {
  ActionButton, Actions, DataTable, Go, Loading, Mono, Page, Problem, Section, Status, fmt, type ActionDef, type Column,
} from "@/components/bolt";
import { Chips, FilterBar, useFilters } from "@/routes/planning/shared";
import { filled } from "../filled";
import {
  AGENT_STATE, ProcLink, Problems, ProjectLink, oneOf, openFolder, openServer, others, percent, portText, procSubject, procTo, procTone, sessionTo, stopProc, suggestProc, useLive,
} from "./parts";
import type { Proc, RunningList } from "./types";

const details = (p: Proc): ActionDef => ({ label: "Details", kind: "nav", to: procTo(p), subject: procSubject(p) });

const project: Column<Proc> = { key: "project", header: "Project", value: (p) => p.projectName, cell: (p) => <ProjectLink project={p.project} name={p.projectName} /> };

/** Where a server answers. An agent's port is its editor connection, so agents do not show these. */
const address: Column<Proc>[] = [
  { key: "port", header: "Port", value: (p) => p.port, cell: (p) => (p.port ? <Mono>{portText(p.port)}</Mono> : null), align: "right" },
  {
    key: "reach",
    header: "Reach",
    value: (p) => p.reach,
    // The warning carries its word: "Your network" says what the amber means.
    cell: (p) => (p.reach ? p.exposed ? <Status tone="warn">{p.reach}</Status> : p.reach : null),
  },
];

/** Columns both tables share. */
const shared: Column<Proc>[] = [
  { key: "up", header: "Up", value: (p) => p.upSeconds, cell: (p) => fmt.duration(p.upSeconds), align: "right" },
  { key: "cpu", header: "CPU", value: (p) => p.cpu, cell: (p) => percent(p.cpu), align: "right" },
  { key: "memory", header: "Memory", value: (p) => p.memoryBytes, cell: (p) => fmt.bytes(p.memoryBytes), align: "right" },
  { key: "pid", header: "PID", value: (p) => p.pid, mono: true, align: "right" },
  {
    key: "startedBy",
    header: "Started by",
    // One value: the parent's name, linked to its record (which carries its pid).
    value: (p) => (p.parentAgentPid ? (p.parentAgentName ?? "Agent") : p.tty ? "A terminal" : ""),
    cell: (p) => (p.parentAgentPid ? <ProcLink pid={p.parentAgentPid}>{p.parentAgentName ?? "Agent"}</ProcLink> : p.tty ? "A terminal" : null),
  },
];

const tail: Column<Proc>[] = [
  { key: "folder", header: "Folder", value: (p) => p.cwdDisplay, mono: true },
  { key: "command", header: "Command", value: (p) => p.commandLine, mono: true },
];

const suggested: Column<Proc> = {
  key: "suggested",
  header: "Suggested",
  value: (p) => suggestProc(p).label,
  cell: (p) => <ActionButton action={suggestProc(p)} />,
  plain: true,
};

/** A server in no known project still has a folder: a terminal there is the way to find out what it is. */
const folderAction = (p: Proc): ActionDef[] => (!p.project && p.cwd ? [openFolder(p)] : []);

const serverColumns: Column<Proc>[] = [
  { key: "what", header: "What", value: (p) => p.name, cell: (p) => <Go to={procTo(p)}>{p.name}</Go> },
  suggested,
  project,
  ...address,
  ...shared,
  ...tail,
  {
    key: "actions",
    header: "",
    plain: true,
    cell: (p) => <Actions actions={others(suggestProc(p), [...(p.url ? [openServer(p)] : []), details(p), ...folderAction(p), stopProc(p)])} />,
  },
];

const agentColumns: Column<Proc>[] = [
  { key: "what", header: "What", value: (p) => p.name, cell: (p) => <Go to={procTo(p)}>{p.name}</Go> },
  suggested,
  {
    key: "state",
    header: "State",
    value: (p) => (p.session?.status ? (AGENT_STATE[p.session.status] ?? p.session.status) : null),
    cell: (p) => {
      const s = p.session?.status;
      return s ? <Status tone={s === "busy" || s === "shell" ? "go" : s === "idle" ? "act" : "none"}>{AGENT_STATE[s] ?? s}</Status> : <span className="text-mute/60">–</span>;
    },
  },
  // The session is a thing of its own, with its own screen: its name links there.
  { key: "session", header: "Session", value: (p) => p.session?.name ?? (p.session ? "Open it" : null), cell: (p) => (p.session ? <Go to={sessionTo(p.session.id)} className="line-clamp-2">{p.session.name || "Open it"}</Go> : null) },
  project,
  ...shared,
  { key: "terminal", header: "Terminal", value: (p) => p.tty, mono: true },
  ...tail,
  { key: "actions", header: "", plain: true, cell: (p) => <Actions actions={others(suggestProc(p), [details(p), ...folderAction(p), stopProc(p)])} /> },
];

const REACHES = ["all", "network"] as const;
type Reach = (typeof REACHES)[number];
const AGENT_SHOWS = ["all", "waiting", "working"] as const;
type AgentShow = (typeof AGENT_SHOWS)[number];

/** A link to this screen that keeps the ?project filter it was opened with. */
export const runningTo = (only: string | null, extra: Record<string, string> = {}) => {
  const q = new URLSearchParams(only ? { project: only, ...extra } : extra).toString();
  return q ? `/running?${q}` : "/running";
};

const reachOf = (p: Proc, reach: Reach) => reach === "all" || p.exposed;
const agentShown = (p: Proc, show: AgentShow) =>
  show === "all" || (show === "waiting" ? p.session?.status === "idle" : p.session?.status === "busy" || p.session?.status === "shell");

export function RunningScreen() {
  const q = useLive<RunningList>("running.list");
  const data = q.data;
  const filters = useFilters();
  const reach = oneOf(filters.get("reach"), REACHES, "all");
  const agentShow = oneOf(filters.get("agents"), AGENT_SHOWS, "all");
  // Today's counts link here with ?project=<path>: show that project's rows only, with a way back to all.
  const only = filters.get("project");
  const onlyName = only?.split("/").pop() ?? "";
  const everyProject: ActionDef = { label: "Every project", kind: "nav", to: "/running" };
  const servers = (data?.servers ?? []).filter((s) => !only || s.project === only);
  const agents = (data?.agents ?? []).filter((a) => !only || a.project === only);
  const exposed = servers.filter((s) => s.exposed).length;
  const waiting = agents.filter((a) => a.session?.status === "idle").length;
  const working = agents.filter((a) => a.session?.status === "busy" || a.session?.status === "shell").length;
  const shownServers = servers.filter((s) => reachOf(s, reach));
  const shownAgents = agents.filter((a) => agentShown(a, agentShow));
  return (
    <Page
      title="Running"
      sub={only ? `Local servers and coding agents in ${onlyName} only.` : "Local servers and coding agents running on this Mac now, each traced to the project that owns it."}
      actions={[
        ...(only ? [everyProject] : []),
        { label: "Containers", kind: "nav", to: "/containers" },
        { label: "Background jobs", kind: "nav", to: "/jobs" },
      ]}
    >
      {q.isLoading ? (
        <Loading what="Reading ports and processes" />
      ) : q.error || !data ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : (
        <>
          <Problems problems={data.problems} />
          <FilterBar>
            <Chips<Reach>
              label="Servers"
              value={reach}
              options={[
                { value: "all", label: "All servers", count: servers.length },
                { value: "network", label: "Reachable from your network", count: exposed },
              ]}
              onChange={(v) => filters.set({ reach: v === "all" ? null : v })}
            />
            <Chips<AgentShow>
              label="Agents"
              value={agentShow}
              options={[
                { value: "all", label: "All agents", count: agents.length },
                { value: "waiting", label: "Waiting for you", count: waiting },
                { value: "working", label: "Working", count: working },
              ]}
              onChange={(v) => filters.set({ agents: v === "all" ? null : v })}
            />
          </FilterBar>
          <Section
            title="Servers"
            note={
              <>
                <Go to={runningTo(only)}>{servers.length} listening</Go>
                {exposed ? (
                  <>
                    {" · "}
                    <Go to={runningTo(only, { reach: "network" })}>{exposed} reachable from your network</Go>
                  </>
                ) : null}
                {` · read ${fmt.ago(data.readAt)}`}
              </>
            }
          >
            <DataTable
              id="running.servers"
              rows={shownServers}
              columns={filled(shownServers, serverColumns)}
              rowKey={(p) => p.id}
              rowTo={procTo}
              tone={procTone}
              projectOf={(p) => p.project}
              initialSort={{ key: "port" }}
              empty={
                reach !== "all" && servers.length
                  ? { title: "No server is reachable from your network", body: "Every server listens on this Mac only.", action: { label: "Show all servers", kind: "nav", to: runningTo(only) } }
                  : data.problems.length
                    ? { title: "Servers could not be read", body: "See the note above. Nothing is known about listening programs until the read finishes." }
                    : only
                      ? { title: `No server is running in ${onlyName}`, body: "Servers of other projects are on the full list.", action: everyProject }
                      : {
                        title: "No local servers are running",
                        body: "Start a project's dev server and it shows up here with its port, folder and project.",
                        action: { label: "Open Projects", kind: "nav", to: "/projects" },
                      }
              }
            />
          </Section>
          <Section
            title="Agents"
            note={
              <>
                <Go to={runningTo(only)}>{agents.length} running</Go>
                {waiting ? (
                  <>
                    {" · "}
                    <Go to={runningTo(only, { agents: "waiting" })}>{waiting} waiting for you</Go>
                  </>
                ) : null}
              </>
            }
          >
            <DataTable
              id="running.agents"
              rows={shownAgents}
              columns={filled(shownAgents, agentColumns)}
              rowKey={(p) => p.id}
              rowTo={procTo}
              tone={procTone}
              projectOf={(p) => p.project}
              empty={
                agentShow !== "all" && agents.length
                  ? { title: agentShow === "waiting" ? "No agent is waiting for you" : "No agent is working right now", action: { label: "Show all agents", kind: "nav", to: runningTo(only) } }
                  : only
                    ? { title: `No coding agent is running in ${onlyName}`, body: "Agents in other projects are on the full list.", action: everyProject }
                    : {
                      title: "No coding agents are running",
                      body: "Claude Code, Codex and other agents show up here while they run, with the folder each works in.",
                      action: { label: "Open Sessions", kind: "nav", to: "/sessions" },
                    }
              }
            />
          </Section>
        </>
      )}
    </Page>
  );
}
