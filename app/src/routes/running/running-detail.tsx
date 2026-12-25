import { useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ActionButton, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Split, Status, fmt,
  type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode,
} from "@/components/bolt";
import { filled } from "../filled";
import { NameList, PathText, ProcLink, ProjectLink, openServer, percent, procTo, sessionTo, stopProc, useLive } from "./parts";
import type { Port, Proc, Relative, RunningDetail } from "./types";

const NEAR = 1;
const SHOWN = 4;
const crumbs = [{ to: "/running", label: "Running" }];
const KIND: Record<string, string> = { server: "Local server", agent: "Coding agent", process: "Process" };

const relativeColumns: Column<Relative>[] = [
  { key: "name", header: "Process", value: (r) => r.name, cell: (r) => <span className="whitespace-nowrap" style={{ paddingLeft: Math.max(0, r.depth - 1) * 12 }}>{r.name}</span> },
  { key: "pid", header: "PID", value: (r) => r.pid, mono: true, align: "right" },
  { key: "ports", header: "Ports", value: (r) => r.ports.map((p) => `:${p}`).join(" "), mono: true },
  { key: "up", header: "Up", value: (r) => r.upSeconds, cell: (r) => fmt.duration(r.upSeconds), align: "right" },
  { key: "cpu", header: "CPU", value: (r) => r.cpu, cell: (r) => percent(r.cpu), align: "right" },
  { key: "memory", header: "Memory", value: (r) => r.memoryBytes, cell: (r) => fmt.bytes(r.memoryBytes), align: "right" },
  { key: "command", header: "Command", value: (r) => r.commandLine, mono: true },
];

function portColumns(p: Proc): Column<Port>[] {
  const columns: Column<Port>[] = [
    { key: "port", header: "Port", value: (x) => x.port, cell: (x) => <Mono>:{x.port}</Mono> },
    { key: "addresses", header: "Listens on", value: (x) => x.addresses.join(", "), mono: true },
    {
      key: "reach",
      header: "Reach",
      value: (x) => (x.exposed ? "Your network" : "This Mac only"),
      cell: (x) => (x.exposed ? <Status tone="warn">Your network</Status> : "This Mac only"),
    },
    { key: "url", header: "URL", value: (x) => x.url, mono: true },
    { key: "open", header: "", plain: true, cell: (x) => <ActionButton action={openServer(p, x.port)} /> },
  ];
  // Only a web server's ports are pages worth opening; an agent's or a database's ports are not.
  return p.url ? columns : columns.filter((c) => c.key !== "open" && c.key !== "url");
}

/** Who started this process, left to right, then what it started. */
function tree(p: Proc, parents: Relative[], children: Relative[]): { nodes: FlowNode[]; edges: FlowEdge[]; more: number } {
  // Only the one that started it, so this process is on screen at phone width too. Further up it is the terminal, the login and launchd, which the Parents table lists.
  const chain = parents.slice(0, NEAR).reverse();
  const nodes: FlowNode[] = chain.map((r, i) => ({ id: r.id, label: r.name, detail: `pid ${r.pid}`, col: i, row: 0 }));
  const edges: FlowEdge[] = [];
  chain.forEach((r, i) => {
    if (i > 0) edges.push({ from: chain[i - 1].id, to: r.id });
  });
  nodes.push({ id: p.id, label: p.name, detail: p.port ? `pid ${p.pid} · port ${p.port}` : `pid ${p.pid}`, tone: "go", col: chain.length, row: 0 });
  if (chain.length) edges.push({ from: chain[chain.length - 1].id, to: p.id });
  const direct = children.filter((c) => c.depth === 1);
  const shown = direct.slice(0, SHOWN);
  shown.forEach((c, i) => {
    nodes.push({
      id: c.id,
      label: c.name,
      detail: c.ports.length ? `pid ${c.pid} · port ${c.ports[0]}` : `pid ${c.pid}`,
      col: chain.length + 1,
      row: i,
    });
    edges.push({ from: p.id, to: c.id });
  });
  return { nodes, edges, more: children.length - shown.length };
}

export function RunningDetailScreen() {
  const { id } = useParams();
  const pid = fmt.dec(id);
  const navigate = useNavigate();
  const q = useLive<RunningDetail>("running.get", { id: pid });
  const d = q.data;
  const p = d?.process;
  const flow = useMemo(() => (p ? tree(p, d?.parents ?? [], d?.children ?? []) : null), [p, d?.parents, d?.children]);

  if (q.isLoading) {
    return (
      <Page title={`Process ${pid}`} crumbs={crumbs}>
        <Loading what="Reading the process" />
      </Page>
    );
  }
  if (q.error || !d) {
    return (
      <Page title={`Process ${pid}`} crumbs={crumbs}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }
  if (!d.found || !p) {
    return (
      <Page title={`Process ${pid}`} crumbs={crumbs}>
        <Empty
          title="This process has ended"
          body={d.reason ?? "It is no longer running, so there is nothing to show."}
          action={{ label: "Back to Running", kind: "nav", to: "/running" }}
        />
      </Page>
    );
  }

  const actions: ActionDef[] = [];
  if (p.url) actions.push({ ...openServer(p), tone: "primary" });
  if (p.session) actions.push({ label: "Open session", kind: "nav", to: sessionTo(p.session.id), tone: "primary" });
  if (p.project) actions.push({ label: "Open project", kind: "nav", to: `/projects/${fmt.enc(p.project)}` });
  if (d.canStop) actions.push(stopProc(p));

  const parent = d.parents?.[0];
  const rows: FieldRow[] = [
    ...(p.session ? [{ field: "Session", value: <Go to={sessionTo(p.session.id)}>{p.session.name || "Open it"}</Go> }] : []),
    { field: "What", value: p.name },
    { field: "Kind", value: KIND[p.kind] ?? p.kind },
    { field: "Project", value: <ProjectLink project={p.project} name={p.projectName} /> },
    { field: "Folder", value: p.cwdDisplay ? <PathText>{p.cwdDisplay}</PathText> : "Not known" },
    ...(p.url ? [{ field: "URL", value: <Mono>{p.url}</Mono>, action: openServer(p) }] : []),
    ...(p.reach
      ? [{ field: "Reach", value: p.exposed ? <Status tone="warn">Your network: other machines can connect</Status> : "This Mac only" }]
      : []),
    { field: "Started", value: `${fmt.dateTime(p.started)} (${fmt.duration(p.upSeconds)} ago)` },
    { field: "CPU", value: percent(p.cpu) },
    { field: "Memory", value: fmt.bytes(p.memoryBytes) },
    { field: "PID", value: <Mono>{p.pid}</Mono> },
    {
      field: "Started by",
      value: parent ? (
        <ProcLink pid={parent.pid}>
          {parent.name} ({parent.pid})
        </ProcLink>
      ) : (
        "Not known"
      ),
    },
    { field: "Terminal", value: p.tty ? <Mono>{p.tty}</Mono> : "None" },
    { field: "Command line", value: <PathText>{p.commandLine}</PathText> },
  ];

  const hints = d.logHints ?? [];
  const env = d.envNames ?? [];
  const children = d.children ?? [];
  const parents = d.parents ?? [];

  return (
    <Page
      title={p.kind === "agent" ? p.session?.name || `${p.name}${p.projectName ? ` in ${p.projectName}` : ""}` : p.port ? `${p.name} on port ${p.port}` : p.name}
      sub={`${KIND[p.kind] ?? "Process"}${p.projectName ? ` in ${p.projectName}` : ""}, up ${fmt.duration(p.upSeconds)}.`}
      crumbs={crumbs}
      actions={actions}
    >
      <Split
        main={
          <>
      {flow ? (
        <Section title="Started by, and what it started" note={flow.more > 0 ? `${flow.more} more below` : "click a box to open that process"}>
          <Flow nodes={flow.nodes} edges={flow.edges} height={Math.max(1, Math.min(SHOWN, children.filter((c) => c.depth === 1).length)) * 76 + 40} onPick={(pick) => navigate(`/running/${pick}`)} />
        </Section>
      ) : null}

      <Section title="Child processes" note={`${children.length} started by this one`}>
        <DataTable
          rows={children}
          columns={filled(children, relativeColumns)}
          rowKey={(r) => r.id}
          rowTo={procTo}
          empty={{ title: "It has not started any other process" }}
        />
      </Section>

      <Section title="Parents" note="nearest first">
        <DataTable rows={parents} columns={relativeColumns.filter((c) => c.key !== "ports")} rowKey={(r) => r.id} rowTo={procTo} empty={{ title: "No parent process was found" }} />
      </Section>
          </>
        }
        side={
          <>
      <Section title="Process" note={`from ps and lsof${d.readAt ? `, read ${fmt.ago(d.readAt)}` : ""}`}>
        <FieldTable rows={rows} />
      </Section>

      {p.ports.length ? (
        <Section title="Ports" note={`${p.ports.length} open`}>
          <DataTable rows={p.ports} columns={portColumns(p)} rowKey={(x) => String(x.port)} />
        </Section>
      ) : null}

      <Section title="Output and logs" note="where its output goes">
        {hints.length ? (
          <FieldTable rows={hints.map((h, i) => ({ field: `${h.label}${hints.filter((x) => x.label === h.label).length > 1 ? ` ${i + 1}` : ""}`, value: <PathText>{h.display}</PathText>, source: h.source }))} />
        ) : (
          <Empty
            title="No log file found"
            body={d.own ? "It writes to no file MacBolt can see. If it runs in a terminal, its output is in that window." : "This process belongs to the system, so its open files cannot be read."}
          />
        )}
      </Section>

      <Section title="Environment" note={env.length ? `${env.length} variable names · values are never read` : undefined}>
        {env.length ? (
          <NameList names={env} />
        ) : (
          <Empty title="No variable names could be read" body={d.own ? "macOS did not share this process's environment." : "This process belongs to the system."} />
        )}
      </Section>
          </>
        }
      />
    </Page>
  );
}
