import { useParams } from "react-router-dom";
import {
  ActionButton,
  Bars,
  DataTable,
  Empty,
  FieldTable,
  Flow,
  Go,
  Loading,
  Mono,
  Page,
  Problem,
  Section,
  Split,
  Status,
  Tag,
  fmt,
  useCall,
  useRunAction,
  type ActionDef,
  type Column,
  type FieldRow,
  type FlowNode,
} from "@/components/bolt";
import { filled } from "../filled";
import { STATE_TONE, openActions, repoPath, stateLabel, suggested } from "./suggest";
import type { AgentFile, Commit, Connection, Contributor, Field, Listener, Project, ProjectDetail, Script } from "./types";

const dash = <span className="text-mute/60">–</span>;

/** A field with a short list of allowed values. Picking one saves it to its source file. */
function FieldSelect({ project, row }: { project: Project; row: Field }) {
  const run = useRunAction();
  const edit = row.edit!;
  const current = edit.value ?? "";
  const known = edit.options.some((o) => o.value === current);
  return (
    <select
      aria-label={row.field}
      className="rounded-sm border border-rule/40 bg-background px-1 py-0.5 font-semibold text-foreground"
      value={current}
      onChange={(e) => {
        const value = e.target.value;
        const label = edit.options.find((o) => o.value === value)?.label ?? value;
        void run({
          label: `Set ${row.field.toLowerCase()} to ${label}`,
          kind: "change",
          cmd: "projects.setField",
          args: { id: project.id, field: edit.field, value },
          refresh: ["projects"],
        });
      }}
    >
      {known ? null : <option value={current}>{current || "Not set"}</option>}
      {edit.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function fieldRows(project: Project, fields: Field[]): FieldRow[] {
  return fields.map((f) => ({
    field: f.field,
    value: f.edit ? (
      <FieldSelect project={project} row={f} />
    ) : f.field === "State" && project.state ? (
      <Tag tone={STATE_TONE[project.state]}>{stateLabel(project.state)}</Tag>
    ) : f.value == null || f.value === "" ? (
      dash
    ) : f.at ? (
      <span>
        {f.value} <span className="font-normal text-mute">· {fmt.ago(f.at)}{f.detail ? ` · ${f.detail}` : ""}</span>
      </span>
    ) : (
      String(f.value)
    ),
    source: f.source ?? undefined,
  }));
}

function scriptColumns(project: Project): Column<Script>[] {
  return [
    { key: "name", header: "Script", value: (s) => s.name },
    {
      key: "run",
      header: "Suggested",
      plain: true,
      cell: (s) => (
        <ActionButton
          action={{
            label: `Run ${s.name.split("/").pop()}`,
            kind: "launch",
            cmd: "projects.run",
            args: { id: project.id, script: s.id },
            project: project.id,
            tone: s.risky ? "stop" : "plain",
            refresh: ["projects", "running"],
          }}
        />
      ),
    },
    { key: "source", header: "Kind", value: (s) => s.source },
    { key: "dev", header: "Dev server", value: (s) => (s.dev ? "Yes" : null), cell: (s) => (s.dev ? <Tag tone="act">Yes</Tag> : dash) },
    { key: "command", header: "Command", value: (s) => s.command, mono: true },
    { key: "runs", header: "Runs", value: (s) => s.runs ?? "", mono: true },
    { key: "file", header: "From", value: (s) => s.file, mono: true },
  ];
}

function runningColumns(project: Project): Column<Listener>[] {
  return [
    { key: "port", header: "Port", value: (l) => l.port, cell: (l) => <Go to={`/running/${l.pid}`}>:{l.port}</Go>, mono: true },
    {
      key: "open",
      header: "Suggested",
      plain: true,
      cell: (l) => (
        <ActionButton action={{ label: `Open :${l.port}`, kind: "launch", cmd: "projects.open", args: { id: project.id, target: "web", port: l.port }, project: project.id, tone: "go" }} />
      ),
    },
    { key: "command", header: "Program", value: (l) => l.command },
    { key: "pid", header: "PID", value: (l) => l.pid, mono: true, align: "right" },
    {
      key: "reach",
      header: "Reachable from",
      value: (l) => (l.exposed ? "Your network" : "This Mac only"),
      cell: (l) => <Status tone={l.exposed ? "warn" : "go"}>{l.exposed ? "Your network" : "This Mac only"}</Status>,
    },
    { key: "addresses", header: "Listens on", value: (l) => l.addresses.join(", "), mono: true },
    { key: "directory", header: "Started in", value: (l) => l.directory ?? "", mono: true },
  ];
}

const commitColumns: Column<Commit>[] = [
  { key: "subject", header: "Commit", value: (c) => c.subject },
  { key: "date", header: "When", value: (c) => c.at, cell: (c) => fmt.dateTime(c.at) },
  { key: "author", header: "By", value: (c) => c.author },
  { key: "sha", header: "Id", value: (c) => c.sha, mono: true },
];

const contributorColumns: Column<Contributor>[] = [
  { key: "name", header: "Person", value: (c) => c.name },
  { key: "commits", header: "Commits", value: (c) => c.commits, align: "right" },
  { key: "last", header: "Last commit", value: (c) => c.last, cell: (c) => fmt.ago(c.last) },
];

/** The Configuration view that shows this kind of file across every project. */
const CONFIG_VIEW: Record<string, string> = {
  Rule: "/config/rules",
  Hook: "/config/hooks",
  "Hook event": "/config/hooks",
  "MCP server": "/config/mcp",
  "MCP record": "/config/mcp",
  Instructions: "/config/agents",
  Settings: "/config/permissions",
  Agent: "/config/agents",
};
const configView = (f: AgentFile) => CONFIG_VIEW[f.kind] ?? "/config";

const agentColumns: Column<AgentFile>[] = [
  { key: "name", header: "Name", value: (f) => f.name, cell: (f) => <Go to={configView(f)}>{f.name}</Go> },
  { key: "kind", header: "Kind", value: (f) => f.kind },
  { key: "changed", header: "Changed", value: (f) => f.changed ?? "", cell: (f) => fmt.ago(f.changed) || dash },
  // Two runtimes can each hold a copy of the same skill: the path tells them apart.
  { key: "path", header: "File", value: (f) => (f.scope === "Project" ? f.path : f.source), mono: true },
];

const connectionColumns: Column<Connection>[] = [
  { key: "service", header: "Service", value: (c) => c.service, cell: (c) => (c.to ? <Go to={c.to}>{c.service}</Go> : c.service) },
  { key: "value", header: "Linked to", value: (c) => c.value },
  { key: "detail", header: "Detail", value: (c) => c.detail ?? "", mono: true },
  { key: "source", header: "File", value: (c) => c.source, mono: true },
];

/** Left to right: the global setting, this project's own setting, and what agents get. */
function sandboxFlow(d: ProjectDetail): FlowNode[] | null {
  const p = d.project;
  if (!p.sandbox || !p.sandboxEffective) return null;
  const globalValue = p.sandboxGlobal ?? "not set";
  const own = p.sandbox !== "inherit";
  return [
    { id: "global", label: `Everywhere: ${globalValue}`, detail: "permissions.json", tone: own ? "none" : p.sandboxEffective === "on" ? "go" : "warn" },
    { id: "project", label: `This project: ${p.sandbox}`, detail: "project.md", tone: own ? (p.sandbox === "on" ? "go" : "warn") : "none" },
    { id: "effect", label: `Agents here run with the sandbox ${p.sandboxEffective}`, detail: own ? "set by this project" : "inherited", tone: p.sandboxEffective === "on" ? "go" : "warn" },
  ];
}

export function ProjectScreen() {
  const id = fmt.dec(useParams().id);
  const q = useCall<ProjectDetail>("projects.get", { id }, { retry: false });
  const crumbs = [{ to: "/projects", label: "Projects" }];

  if (q.isLoading) {
    return (
      <Page title={id.split("/").pop() || "Project"} crumbs={crumbs}>
        <Loading what="Reading this project" />
      </Page>
    );
  }
  if (q.error || !q.data?.project) {
    return (
      <Page title={id.split("/").pop() || "Project"} crumbs={crumbs}>
        <Problem title="This project could not be read" error={q.error ?? "It may have been moved or deleted."} retry={() => q.refetch()} />
        <Empty title="Back to the list" body="The folder may have been renamed, or it is no longer inside your code folders." action={{ label: "All projects", kind: "nav", to: "/projects" }} />
      </Page>
    );
  }

  const d = q.data;
  const p = d.project;
  const next = suggested(p);
  const actions: ActionDef[] = [{ ...next, tone: next.tone ?? "primary" }, ...openActions(p, d.editors[0])];
  const sessionsTo = `/sessions?project=${encodeURIComponent(p.id)}`;
  const flow = sandboxFlow(d);
  const merges = d.commitsByDay.some((c) => c.merges > 0);
  // Counts of nothing are left out: no stashes, nothing untracked, no second checkout.
  const git = d.git.filter((f) => !(["Stashes", "Untracked files", "Behind upstream"].includes(f.field) && f.value === 0) && !(f.field === "Worktrees" && f.value === 1));
  const chart = d.commitsByDay.map((c) => ({ day: c.day, commits: c.commits - c.merges, merges: c.merges }));

  const main = (
    <>
      <Section title="Details" actions={actions.slice(3)} note={p.inRegistry ? "Pick a value to save it to its source file" : undefined}>
        <FieldTable rows={fieldRows(p, d.details)} />
      </Section>

      <Section title="Can run" note={`${d.scripts.length} found in this folder`}>
        <DataTable
          rows={d.scripts}
          columns={filled(d.scripts, scriptColumns(p))}
          rowKey={(s) => s.id}
          empty={{
            title: "Nothing to run was found",
            body: "MacBolt looks for package.json scripts, a Makefile, a justfile, a Procfile, a compose file and .sh files in scripts/ and bin/.",
            action: { label: "Open terminal", kind: "launch", cmd: "projects.open", args: { id: p.id, target: "terminal" }, project: p.id },
          }}
        />
      </Section>

      <Section title="Running now" note={d.running.length ? `${d.running.length} listening` : undefined} actions={[{ label: "Everything running", kind: "nav", to: "/running" }]}>
        <DataTable
          rows={d.running}
          columns={runningColumns(p)}
          rowKey={(l) => `${l.pid}:${l.port}`}
          rowTo={(l) => `/running/${l.pid}`}
          tone={(l) => (l.exposed ? "warn" : "go")}
          empty={{
            title: "Nothing of this project is running",
            body: p.devScript ? <Mono>{p.devScript.command}</Mono> : "It has no dev script to start.",
            action: p.devScript ? { label: "Start dev", kind: "launch", cmd: "projects.run", args: { id: p.id, script: p.devScript.id }, project: p.id, refresh: ["projects", "running"] } : undefined,
          }}
        />
      </Section>

      <Section
        title="Git"
        actions={[
          { label: (p.unpushed ?? 0) > 0 ? "Push" : "Repository", kind: "nav", to: repoPath(p.id), tone: (p.unpushed ?? 0) > 0 ? "primary" : "plain" },
          { label: "Pull requests", kind: "nav", to: "/pulls" },
        ]}
      >
        <FieldTable rows={fieldRows(p, git)} />
      </Section>

      <Section title="Recent commits" note={`${d.recentCommits.length} newest on ${p.branch ?? "this checkout"}`}>
        <DataTable rows={d.recentCommits} columns={commitColumns} rowKey={(c) => c.sha} rowTo={() => repoPath(p.id)} searchable={false} empty={{ title: "No commits yet" }} />
      </Section>
    </>
  );

  const side = (
    <>
      <Section title={`Commits by day, last ${d.activityDays} days`} note={`${d.commitsInWindow} commits on all branches`}>
        {d.commitsInWindow > 0 ? (
          <Bars
            data={chart}
            series={[{ key: "commits", label: "Commits" }, ...(merges ? [{ key: "merges", label: "Merges" }] : [])]}
            height={160}
          />
        ) : (
          <Empty title={`No commits in the last ${d.activityDays} days`} body={p.lastCommitAt ? `The last one was ${fmt.ago(p.lastCommitAt)}.` : "This repository has no commits yet."} />
        )}
      </Section>

      <Section title="Launch settings" actions={[{ label: "Sessions here", kind: "nav", to: sessionsTo }]}>
        <FieldTable rows={fieldRows(p, d.launch.filter((f) => f.value != null && f.value !== ""))} />
      </Section>

      {flow ? (
        <Section title="How the sandbox is decided">
          <Flow
            height={130}
            nodes={flow}
            edges={[
              { from: "global", to: "project" },
              { from: "project", to: "effect" },
            ]}
          />
        </Section>
      ) : null}

      <Section title="Agent runtime here" note={`${d.agentFiles.length} files and entries`} actions={[{ label: "Configuration", kind: "nav", to: "/config" }]}>
        <DataTable
          rows={d.agentFiles}
          columns={agentColumns}
          rowKey={(f) => f.id}
          rowTo={configView}
          searchable={false}
          empty={{
            title: "No agent files in this project",
            body: "No CLAUDE.md, AGENTS.md, .claude/ settings, skills, rules, hooks or .mcp.json were found here. Agents use only your global configuration.",
            action: { label: "Open configuration", kind: "nav", to: "/config" },
          }}
        />
      </Section>

      <Section title="Connected" note={`${d.connected.length} found in this folder`}>
        <DataTable
          rows={d.connected}
          columns={connectionColumns}
          rowKey={(c) => c.service}
          rowTo={(c) => c.to ?? undefined}
          searchable={false}
          empty={{ title: "No connected services", body: "No remote, .vercel/project.json, supabase/config.toml, DESIGN.md or compose file was found.", action: { label: "Accounts", kind: "nav", to: "/accounts" } }}
        />
      </Section>

      <Section title="Contributors" note={d.contributors.length === 1 ? "1 person" : `${d.contributors.length} people`}>
        <DataTable rows={d.contributors} columns={contributorColumns} rowKey={(c) => c.name} rowTo={() => repoPath(p.id)} searchable={false} initialSort={{ key: "commits", desc: true }} empty={{ title: "No commits yet" }} />
      </Section>
    </>
  );

  return (
    <Page
      title={p.projectName}
      crumbs={crumbs}
      sub={
        <span>
          <Mono>{p.path}</Mono>
          {p.github ? <> · {p.github}</> : null}
          {p.branch ? (
            <>
              {" "}
              · <Mono>{p.branch}</Mono>
            </>
          ) : null}{" "}
          · <Go to={sessionsTo}>Sessions</Go>
        </span>
      }
      actions={actions.slice(0, 3)}
    >
      <Split main={main} side={side} />
    </Page>
  );
}
