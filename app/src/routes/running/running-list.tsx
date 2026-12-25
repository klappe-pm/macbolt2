import {
  ActionButton, Actions, DataTable, Go, Loading, Mono, Page, Problem, Section, Status, fmt, type ActionDef, type Column,
} from "@/components/bolt";
import { filled } from "../filled";
import { ProcLink, ProjectLink, openServer, others, percent, portText, procTo, procTone, sessionTo, stopProc, suggestProc, useLive } from "./parts";
import type { Proc, RunningList } from "./types";

const details = (p: Proc): ActionDef => ({ label: "Details", kind: "nav", to: procTo(p) });

const project: Column<Proc> = { key: "project", header: "Project", value: (p) => p.projectName, cell: (p) => <ProjectLink project={p.project} name={p.projectName} /> };

/** Where a server answers. An agent's port is its editor connection, so agents do not show these. */
const address: Column<Proc>[] = [
  { key: "port", header: "Port", value: (p) => p.port, cell: (p) => (p.port ? <Mono>{portText(p.port)}</Mono> : null), align: "right" },
  {
    key: "reach",
    header: "Reach",
    value: (p) => p.reach,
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
    value: (p) => (p.parentAgentPid ? `${p.parentAgentName ?? "Agent"} ${p.parentAgentPid}` : p.tty ? "A terminal" : ""),
    cell: (p) =>
      p.parentAgentPid ? (
        <ProcLink pid={p.parentAgentPid}>
          {p.parentAgentName ?? "Agent"} {p.parentAgentPid}
        </ProcLink>
      ) : p.tty ? (
        "A terminal"
      ) : null,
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

const serverColumns: Column<Proc>[] = [
  { key: "what", header: "What", value: (p) => p.name },
  suggested,
  project,
  ...address,
  ...shared,
  ...tail,
  {
    key: "actions",
    header: "",
    plain: true,
    cell: (p) => <Actions actions={others(suggestProc(p), [...(p.url ? [openServer(p)] : []), details(p), stopProc(p)])} />,
  },
];

const BUSY: Record<string, string> = { busy: "Working", idle: "Waiting for you", shell: "Running a command" };

const agentColumns: Column<Proc>[] = [
  {
    key: "what",
    header: "What",
    value: (p) => p.session?.name || p.name,
    cell: (p) => (p.session ? <Go to={sessionTo(p.session.id)} className="line-clamp-2">{p.session.name || p.name}</Go> : p.name),
  },
  suggested,
  {
    key: "state",
    header: "State",
    value: (p) => (p.session?.status ? (BUSY[p.session.status] ?? p.session.status) : null),
    cell: (p) => {
      const s = p.session?.status;
      return s ? <Status tone={s === "busy" || s === "shell" ? "go" : s === "idle" ? "act" : "none"}>{BUSY[s] ?? s}</Status> : <span className="text-mute/60">–</span>;
    },
  },
  { key: "agent", header: "Agent", value: (p) => (p.session?.name ? p.name : null) },
  project,
  ...shared,
  { key: "terminal", header: "Terminal", value: (p) => p.tty, mono: true },
  ...tail,
  { key: "actions", header: "", plain: true, cell: (p) => <Actions actions={others(suggestProc(p), [details(p), stopProc(p)])} /> },
];

export function RunningScreen() {
  const q = useLive<RunningList>("running.list");
  const data = q.data;
  const waiting = data?.agents.filter((a) => a.session?.status === "idle").length ?? 0;
  return (
    <Page
      title="Running"
      sub="Local servers and coding agents running on this Mac now, each traced to the project that owns it."
      actions={[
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
          <Section
            title="Servers"
            note={`${data.servers.length} listening${data.counts.exposed ? ` · ${data.counts.exposed} reachable from your network` : ""} · read ${fmt.ago(data.readAt)}`}
          >
            <DataTable
              rows={data.servers}
              columns={filled(data.servers, serverColumns)}
              rowKey={(p) => p.id}
              rowTo={procTo}
              tone={procTone}
              projectOf={(p) => p.project}
              initialSort={{ key: "port" }}
              empty={{
                title: "No local servers are running",
                body: "Start a project's dev server and it shows up here with its port, folder and project.",
                action: { label: "Open Projects", kind: "nav", to: "/projects" },
              }}
            />
          </Section>
          <Section title="Agents" note={`${data.agents.length} running${waiting ? ` · ${waiting} waiting for you` : ""}`}>
            <DataTable
              rows={data.agents}
              columns={filled(data.agents, agentColumns)}
              rowKey={(p) => p.id}
              rowTo={procTo}
              tone={procTone}
              projectOf={(p) => p.project}
              empty={{
                title: "No coding agents are running",
                body: "Claude Code, Codex and other agents show up here while they run, with the folder each works in.",
                action: { label: "Open Sessions", kind: "nav", to: "/sessions" },
              }}
            />
          </Section>
        </>
      )}
    </Page>
  );
}
