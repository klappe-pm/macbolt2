import { useMemo } from "react";
import { useParams } from "react-router-dom";
import {
  ActionButton, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Split, Status, fmt, useRunAction,
  type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode,
} from "@/components/bolt";
import { filled } from "../filled";
import { NameList, PathText, Problems, ProcLink, ProjectLink, openFolder, openProcLog, openServer, percent, procTo, sessionTo, stopProc, useLive } from "./parts";
import type { OpenFile, Port, Proc, Relative, RunningDetail } from "./types";

const NEAR = 1;
const SHOWN = 4;
const crumbs = [{ to: "/running", label: "Running" }];
const KIND: Record<string, string> = { server: "Local server", agent: "Coding agent", process: "Process" };

const relativeColumns: Column<Relative>[] = [
  {
    key: "name",
    header: "Process",
    value: (r) => r.name,
    cell: (r) => (
      <span className="whitespace-nowrap" style={{ paddingLeft: Math.max(0, r.depth - 1) * 12 }}>
        <Go to={procTo(r)}>{r.name}</Go>
      </span>
    ),
  },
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

/** "Output", "Errors", then "Log file 1", "Log file 2": numbered within each kind, only when a kind repeats. */
function hintRows(p: Proc, hints: OpenFile[]): FieldRow[] {
  const seen: Record<string, number> = {};
  const total: Record<string, number> = {};
  for (const h of hints) total[h.label] = (total[h.label] ?? 0) + 1;
  return hints.map((h, i) => {
    seen[h.label] = (seen[h.label] ?? 0) + 1;
    const terminal = /^\/dev\//.test(h.path);
    return {
      key: `${h.path}-${i}`,
      field: total[h.label] > 1 ? `${h.label} ${seen[h.label]}` : h.label,
      value: <PathText>{h.display}</PathText>,
      source: h.source,
      // A terminal device is not a file to open.
      action: terminal ? undefined : openProcLog(p, h),
    };
  });
}

export function RunningDetailScreen() {
  const { id } = useParams();
  const pid = fmt.dec(id);
  const run = useRunAction();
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

  // Where each value comes from, as the core says. The strings are the core's, so they match what Inspector shows.
  const s = d.sources;
  const parent = d.parents?.[0];
  const rows: FieldRow[] = [
    ...(p.session ? [{ field: "Session", value: <Go to={sessionTo(p.session.id)}>{p.session.name || "Open it"}</Go>, source: s?.sessions }] : []),
    { field: "What", value: p.name, source: s?.processes },
    { field: "Kind", value: KIND[p.kind] ?? p.kind, source: s?.ports },
    { field: "Project", value: <ProjectLink project={p.project} name={p.projectName} />, source: s?.projects },
    { field: "Folder", value: p.cwdDisplay ? <PathText>{p.cwdDisplay}</PathText> : "Not known", source: s?.folders, action: p.cwd && d.own ? openFolder(p) : undefined },
    ...(p.url ? [{ field: "URL", value: <Mono>{p.url}</Mono>, source: s?.ports, action: openServer(p) }] : []),
    ...(p.reach
      ? [{ field: "Reach", value: p.exposed ? <Status tone="warn">Your network: other machines can connect</Status> : "This Mac only", source: s?.ports }]
      : []),
    { field: "Started", value: fmt.dateTime(p.started), source: s?.processes },
    { field: "Up", value: fmt.duration(p.upSeconds), source: s?.processes },
    { field: "CPU", value: percent(p.cpu), source: s?.processes },
    { field: "Memory", value: fmt.bytes(p.memoryBytes), source: s?.processes },
    { field: "PID", value: <Mono>{p.pid}</Mono>, source: s?.processes },
    { field: "Started by", value: parent ? <ProcLink pid={parent.pid}>{parent.name}</ProcLink> : "Not known", source: s?.processes },
    { field: "Terminal", value: p.tty ? <Mono>{p.tty}</Mono> : "None", source: s?.processes },
    { field: "Command line", value: <PathText>{p.commandLine}</PathText>, source: s?.processes },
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
      <Problems problems={d.problems} />
      <Split
        main={
          <>
            {flow ? (
              <Section title="Started by, and what it started" note={flow.more > 0 ? `${flow.more} more below` : undefined}>
                <Flow
                  nodes={flow.nodes}
                  edges={flow.edges}
                  height={Math.max(1, Math.min(SHOWN, children.filter((c) => c.depth === 1).length)) * 76 + 40}
                  onPick={(pick) => void run({ label: "Process", kind: "nav", to: procTo({ pid: Number(pick) }) })}
                />
              </Section>
            ) : null}

            <Section title="Child processes" note={`${children.length} started by this one`}>
              <DataTable id="process.children"
                rows={children}
                columns={filled(children, relativeColumns)}
                rowKey={(r) => r.id}
                rowTo={procTo}
                empty={{ title: "It has not started any other process" }}
              />
            </Section>

            <Section title="Parents" note="nearest first">
              <DataTable id="process.parents" rows={parents} columns={relativeColumns.filter((c) => c.key !== "ports")} rowKey={(r) => r.id} rowTo={procTo} empty={{ title: "No parent process was found" }} />
            </Section>
          </>
        }
        side={
          <>
            <Section title="Process" note={d.readAt ? `read ${fmt.ago(d.readAt)}` : undefined}>
              <FieldTable rows={rows} />
            </Section>

            {p.ports.length ? (
              <Section title="Ports" note={s?.ports}>
                <DataTable id="process.ports" rows={p.ports} columns={portColumns(p)} rowKey={(x) => String(x.port)} />
              </Section>
            ) : null}

            <Section title="Output and logs" note={hints.length ? s?.files : "where its output goes"}>
              {hints.length ? (
                <FieldTable rows={hintRows(p, hints)} />
              ) : (
                <Empty
                  title="No log file found"
                  body={d.own ? "It writes to no file MacBolt can see. If it runs in a terminal, its output is in that window." : "This process belongs to the system, so its open files cannot be read."}
                />
              )}
            </Section>

            <Section title="Environment" note={env.length ? `${env.length} variable names · ${d.envSource ?? s?.env ?? "values are never read"}` : undefined}>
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
