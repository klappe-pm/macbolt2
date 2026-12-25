import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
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
import { useSetAsContext } from "@/app/context-action";
import { filled } from "../filled";
import { SourceLink, isPathSource } from "./source";
import { STATE_TONE, authorTo, dayTo, openActions, projectPath, repoPath, stateLabel, suggested, timeOf } from "./suggest";
import type { AgentFile, Commit, CommitsAnswer, Connection, Contributor, Field, Listener, Project, ProjectDetail, Script } from "./types";

const dash = <span className="text-mute/60">–</span>;

/** The local day of a commit time, the way the chart buckets it, so a link from a row lands on its bar's rows. */
export function localDay(at: string): string | null {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * A field with a short list of allowed values. The choice is held here until "Set …" is pressed, so
 * stepping through the options with the keyboard changes nothing; the core then previews the edit and
 * asks first when it is destructive (archiving).
 */
function FieldSelect({ project, row }: { project: Project; row: Field }) {
  const edit = row.edit!;
  const current = edit.value ?? "";
  const [picked, setPicked] = useState<string | null>(null);
  const value = picked ?? current;
  const changed = value !== current;
  const known = edit.options.some((o) => o.value === current);
  const label = edit.options.find((o) => o.value === value)?.label ?? value;
  const name = row.field.toLowerCase();
  const save: ActionDef = {
    label: `Set ${name}`,
    kind: "change",
    cmd: "projects.setField",
    args: { id: project.id, field: edit.field, value },
    tone: changed ? "primary" : "plain",
    disabled: !changed,
    reason: `Pick another ${name} first.`,
    refresh: ["projects"],
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <select
        aria-label={row.field}
        className="rounded-sm border border-rule/40 bg-background px-1 py-0.5 font-semibold text-foreground"
        value={value}
        onChange={(e) => setPicked(e.target.value)}
      >
        {known ? null : <option value={current}>{current || "Not set"}</option>}
        {edit.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ActionButton action={save} onDone={() => setPicked(null)} />
      {changed ? <span className="text-xs font-normal text-mute">to {label}</span> : null}
    </span>
  );
}

/** A commit id that opens the commit's page on GitHub. Without a GitHub remote it is just the id. */
function CommitId({ project, sha }: { project: Project; sha: string }) {
  const run = useRunAction();
  const short = sha.slice(0, 12);
  if (!project.github)
    return (
      <span title="This project has no GitHub remote, so the commit has no page to open.">
        <Mono>{short}</Mono>
      </span>
    );
  return (
    <button
      type="button"
      className="cursor-pointer font-mono text-xs underline decoration-mute/60 underline-offset-2 hover:text-act hover:decoration-act"
      title={`Open commit ${short} on GitHub`}
      onClick={(e) => {
        e.stopPropagation();
        void run({ label: `Open commit ${short}`, kind: "launch", cmd: "projects.open", args: { id: project.id, target: "commit", sha }, project: project.id });
      }}
    >
      {short}
    </button>
  );
}

/** Rows for a FieldTable. A path source opens in the editor; `actionFor` gives a row its own button. */
function fieldRows(project: Project, fields: Field[], actionFor: (f: Field) => ActionDef | undefined = () => undefined): FieldRow[] {
  const source = (f: Field): ReactNode => (f.source ? <SourceLink source={f.source} /> : undefined);
  return fields.flatMap((f): FieldRow[] => {
    if (f.at) {
      // A commit is four facts: what, when, which and who. Each gets its own row.
      const sha = f.sha ?? f.detail?.split(" · ")[0];
      const author = f.author ?? f.detail?.split(" · ").slice(1).join(" · ");
      return [
        { key: `${f.field}`, field: f.field, value: f.value == null ? dash : String(f.value), source: source(f) },
        { key: `${f.field} when`, field: "Committed", value: <span>{fmt.dateTime(f.at)} <span className="font-normal text-mute">· {fmt.ago(f.at)}</span></span>, source: source(f) },
        ...(sha ? [{ key: `${f.field} id`, field: "Commit id", value: <CommitId project={project} sha={sha} />, source: source(f) }] : []),
        ...(author ? [{ key: `${f.field} by`, field: "Author", value: <Go to={authorTo(project.id, author)}>{author}</Go>, source: source(f) }] : []),
      ];
    }
    return [
      {
        field: f.field,
        value: f.edit ? (
          // Keyed by the project too: an unsaved pick on one project must not carry over to the next.
          <FieldSelect key={`${project.id}:${f.edit.value ?? ""}`} project={project} row={f} />
        ) : f.field === "State" && project.state ? (
          <Tag tone={STATE_TONE[project.state]}>{stateLabel(project.state)}</Tag>
        ) : f.value == null || f.value === "" ? (
          dash
        ) : (
          String(f.value)
        ),
        source: source(f),
        action: actionFor(f),
      },
    ];
  });
}

function scriptColumns(project: Project): Column<Script>[] {
  return [
    { key: "name", header: "Script", value: (s) => s.name },
    {
      key: "suggested",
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
    // The word goes with the red button: a risky script is shown and confirmed before it runs.
    { key: "risky", header: "Asks first", value: (s) => (s.risky ? "Risky" : null), cell: (s) => (s.risky ? <Tag tone="stop">Risky</Tag> : dash) },
    { key: "source", header: "Kind", value: (s) => s.source },
    { key: "dev", header: "Dev server", value: (s) => (s.dev ? "Yes" : null), cell: (s) => (s.dev ? <Tag tone="act">Yes</Tag> : dash) },
    { key: "command", header: "Command", value: (s) => s.command, mono: true },
    { key: "runs", header: "Runs", value: (s) => s.runs ?? "", mono: true },
    { key: "file", header: "From", value: (s) => s.file, mono: true, cell: (s) => <SourceLink source={`${project.id}/${s.file}`} /> },
  ];
}

function runningColumns(project: Project): Column<Listener>[] {
  return [
    { key: "port", header: "Port", value: (l) => l.port, cell: (l) => <Go to={`/running/${fmt.enc(String(l.pid))}`}>:{l.port}</Go>, mono: true },
    {
      key: "suggested",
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

/** When and By lead to the commits of that day and of that person; Id opens the commit's page. */
function commitColumns(project: Project): Column<Commit>[] {
  return [
    { key: "subject", header: "Commit", value: (c) => c.subject },
    {
      key: "date",
      header: "When",
      value: (c) => timeOf(c.at),
      cell: (c) => {
        const day = localDay(c.at);
        return day ? <Go to={dayTo(project.id, day)}>{fmt.dateTime(c.at)}</Go> : fmt.dateTime(c.at);
      },
    },
    { key: "author", header: "By", value: (c) => c.author, cell: (c) => (c.author ? <Go to={authorTo(project.id, c.author)}>{c.author}</Go> : dash) },
    { key: "sha", header: "Id", value: (c) => c.sha, mono: true, cell: (c) => <CommitId project={project} sha={c.sha} /> },
  ];
}

function contributorColumns(project: Project): Column<Contributor>[] {
  return [
    { key: "name", header: "Person", value: (c) => c.name, cell: (c) => <Go to={authorTo(project.id, c.name)}>{c.name}</Go> },
    { key: "commits", header: "Commits", value: (c) => c.commits, align: "right", cell: (c) => <Go to={authorTo(project.id, c.name)}>{c.commits}</Go> },
    { key: "last", header: "Last commit", value: (c) => timeOf(c.last), cell: (c) => fmt.ago(c.last) },
  ];
}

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
/** The instruction files Configuration lists for a registered project, under `config.agentFile.get {path}`. */
const INSTRUCTION_RECORDS = new Set(["CLAUDE.md", "AGENTS.md", "CODEX.md", "GEMINI.md", "CLAUDE.local.md", ".cursorrules", ".windsurfrules", ".github/copilot-instructions.md"]);

const NO_FILES: ReadonlySet<string> = new Set();
/** True when an instruction file of this project may have a record in Configuration, so its list is worth asking for. */
const mayBeListed = (project: Project, files: AgentFile[]) => project.inRegistry && files.some((f) => f.kind === "Instructions" && f.scope === "Project" && INSTRUCTION_RECORDS.has(f.name));

/**
 * A file kept in the Workbench source has a record in Configuration. So has an instruction file that
 * Configuration lists (`listed`, by full path); not every one of a registered project is. Any other
 * file of the project has only itself.
 */
const agentFileTo = (project: Project, f: AgentFile, listed: ReadonlySet<string>) => {
  if (f.scope === "Workbench source") return `/config/item/file/${fmt.enc(f.path)}`;
  const full = `${project.id}/${f.path}`;
  if (f.kind === "Instructions" && f.scope === "Project" && listed.has(full)) return `/config/item/agentfile/${fmt.enc(full)}`;
  return undefined;
};

function agentColumns(project: Project, listed: ReadonlySet<string>): Column<AgentFile>[] {
  return [
    {
      key: "name",
      header: "Name",
      value: (f) => f.name,
      cell: (f) => {
        const to = agentFileTo(project, f, listed);
        return to ? <Go to={to}>{f.name}</Go> : f.name;
      },
    },
    { key: "kind", header: "Kind", value: (f) => f.kind, cell: (f) => <Go to={configView(f)}>{f.kind}</Go> },
    { key: "scope", header: "Kept by", value: (f) => (f.scope === "Project" ? "This project" : "Workbench source") },
    { key: "changed", header: "Changed", value: (f) => f.changed ?? "", cell: (f) => fmt.ago(f.changed) || dash },
    // Two runtimes can each hold a copy of the same skill: the path tells them apart. It opens in the editor.
    { key: "path", header: "File", value: (f) => f.source, mono: true, cell: (f) => <SourceLink source={f.source} /> },
  ];
}

function connectionColumns(project: Project): Column<Connection>[] {
  return [
    { key: "service", header: "Service", value: (c) => c.service, cell: (c) => (c.to ? <Go to={c.to}>{c.service}</Go> : c.service) },
    { key: "value", header: "Linked to", value: (c) => c.value },
    { key: "detail", header: "Detail", value: (c) => c.detail ?? "", mono: true },
    { key: "source", header: "File", value: (c) => c.source, mono: true, cell: (c) => <SourceLink source={c.source} /> },
  ];
}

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

/** The flow in one sentence, for the note and for screen readers, which get only "Flowchart" from the drawing. */
function sandboxSentence(p: Project): string {
  const own = p.sandbox !== "inherit";
  return own
    ? `Everywhere ${p.sandboxGlobal ?? "not set"}, this project sets ${p.sandbox}, so agents here run with the sandbox ${p.sandboxEffective}.`
    : `Everywhere ${p.sandboxGlobal ?? "not set"}, this project inherits it, so agents here run with the sandbox ${p.sandboxEffective}.`;
}

/** The commits behind one bar of the chart or one contributor, read on demand. */
function FilteredCommits({ project, day, author }: { project: Project; day: string | null; author: string | null }) {
  const q = useCall<CommitsAnswer>("projects.commits", { id: project.id, ...(day ? { day } : {}), ...(author ? { author } : {}) });
  const what = day ? `on ${fmt.day(day)}` : `by ${author}`;
  const clear: ActionDef = { label: "Show newest", kind: "nav", to: `${projectPath(project.id)}#recent-commits` };
  if (q.isLoading) return <Loading what={`Reading the commits ${what}`} />;
  if (q.error || !q.data) return <Problem error={q.error} retry={() => q.refetch()} />;
  const rows = q.data.commits;
  return (
    <>
      <DataTable id="projects.filteredCommits"
        rows={rows}
        columns={commitColumns(project)}
        rowKey={(c) => c.sha}
        searchable={rows.length > 12}
        empty={{ title: `No commits ${what}`, body: day ? "The chart counts every branch; this day has none." : "No commit on any branch names this person.", action: clear }}
      />
      {q.data.truncated ? <div className="border-b border-hair px-4 py-1.5 text-xs text-mute">Only the newest {q.data.cap} are listed.</div> : null}
    </>
  );
}

export function ProjectScreen() {
  // The router has already decoded the id: decoding it again would turn a "%41" in a folder name into "A".
  const id = useParams().id ?? "";
  const q = useCall<ProjectDetail>("projects.get", { id }, { retry: false });
  // The instruction files Configuration lists, so a row links only to a record that exists.
  const wantsList = !!q.data?.project && mayBeListed(q.data.project, q.data.agentFiles ?? []);
  const configFiles = useCall<{ files?: { id: string }[] }>("config.agentFiles", {}, { enabled: wantsList });
  const listed = useMemo(() => (configFiles.data?.files ? new Set(configFiles.data.files.map((f) => f.id)) : NO_FILES), [configFiles.data]);
  const navigate = useNavigate();
  const run = useRunAction();
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const day = params.get("day");
  const author = params.get("author");
  const crumbs = [{ to: "/projects", label: "Projects" }];
  // One click makes this project the header's context (or clears it when it already is).
  const contextAction = useSetAsContext({ kind: "project", id });

  // A link into a section (`#can-run`) scrolls to it once the record is on screen; the router does
  // not. A new day or person changes the commits section under the same hash, so they count too.
  useEffect(() => {
    if (!hash || !q.data) return;
    document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: "start" });
  }, [hash, day, author, q.data]);

  if (q.isLoading) {
    return (
      <Page title={id.split("/").pop() || "Project"} crumbs={crumbs}>
        <Loading what="Reading this project" />
      </Page>
    );
  }
  if (q.error || !q.data?.project) {
    return (
      <Page title={id.split("/").pop() || "Project"} crumbs={crumbs} actions={[{ label: "All projects", kind: "nav", to: "/projects" }]}>
        <Problem title="This project could not be read" error={q.error ?? "It may have been moved, renamed or deleted, or it is no longer inside your code folders."} retry={() => q.refetch()} />
      </Page>
    );
  }

  const d = q.data;
  const p = d.project;
  const next = suggested(p);
  const sessionsTo = `/sessions?project=${encodeURIComponent(p.id)}`;
  const flow = sandboxFlow(d);
  const merges = d.commitsByDay.some((c) => c.merges > 0);
  // Counts of nothing are left out: no stashes, nothing untracked, no second checkout.
  const git = d.git.filter((f) => !(["Stashes", "Untracked files", "Behind upstream"].includes(f.field) && f.value === 0) && !(f.field === "Worktrees" && f.value === 1));
  const chart = d.commitsByDay.map((c) => ({ day: c.day, commits: c.commits - c.merges, merges: c.merges }));
  const recordSource = d.details.find((f) => f.field === "Sandbox")?.source ?? d.details.find((f) => f.field === "Tier")?.source ?? null;
  const filtering = !!(day || author);

  // A launch setting that is blank still has a row, with the one thing to do about it.
  const launchAction = (f: Field): ActionDef | undefined => {
    const blank = f.value == null || f.value === "";
    // The subject names the button for a screen reader: "Change terminal", "Choose editor".
    if (f.field === "Terminal" || f.field === "Editor") return { label: blank ? "Choose" : "Change", subject: f.field.toLowerCase(), kind: "nav", to: "/settings" };
    if (f.field === "Dev script" && blank) return { label: "Open terminal", kind: "launch", cmd: "projects.open", args: { id: p.id, target: "terminal" }, project: p.id };
    return undefined;
  };

  const main = (
    <>
      <Section title="Details" actions={openActions(p, d.editors[0])} note={p.inRegistry ? "Pick a value, then Set, to save it to its source file" : undefined}>
        <FieldTable rows={fieldRows(p, d.details)} />
      </Section>

      <div id="can-run">
        <Section title="Can run" note={`${d.scripts.length} found in this folder`}>
          <DataTable
            id="projects.scripts"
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
      </div>

      <div id="running">
        <Section title="Running now" note={d.running.length ? `${d.running.length} listening` : undefined} actions={[{ label: "Everything running", kind: "nav", to: "/running" }]}>
          <DataTable id="projects.running"
            rows={d.running}
            columns={runningColumns(p)}
            rowKey={(l) => `${l.pid}:${l.port}`}
            rowTo={(l) => `/running/${fmt.enc(String(l.pid))}`}
            tone={(l) => (l.exposed ? "warn" : "go")}
            empty={{
              title: "Nothing of this project is running",
              body: p.devScript ? <Mono>{p.devScript.command}</Mono> : "It has no dev script to start.",
              action: p.devScript ? { label: "Start dev", kind: "launch", cmd: "projects.run", args: { id: p.id, script: p.devScript.id }, project: p.id, refresh: ["projects", "running"] } : undefined,
            }}
          />
        </Section>
      </div>

      <Section
        title="Git"
        actions={[
          { label: (p.unpushed ?? 0) > 0 ? "Push" : "Repository", kind: "nav", to: repoPath(p.id), tone: (p.unpushed ?? 0) > 0 ? "primary" : "plain" },
          { label: "Pull requests", kind: "nav", to: p.github ? `/pulls?repo=${encodeURIComponent(p.github)}` : "/pulls" },
        ]}
      >
        {d.gitProblem ? (
          <div className="border-b border-hair px-4 py-1.5 text-xs text-warn" role="note">
            {d.gitProblem}
          </div>
        ) : null}
        <FieldTable rows={fieldRows(p, git)} />
      </Section>

      <div id="recent-commits">
        {filtering ? (
          <Section
            title={day ? `Commits on ${fmt.day(day)}` : `Commits by ${author}`}
            note={day ? "on all branches" : "on all branches, newest first"}
            actions={[{ label: "Show newest", kind: "nav", to: `${projectPath(p.id)}#recent-commits` }]}
          >
            <FilteredCommits project={p} day={day} author={author} />
          </Section>
        ) : (
          <Section title="Recent commits" note={`${d.recentCommits.length} newest on ${p.branch ?? "this checkout"}`}>
            <DataTable id="projects.recentCommits" rows={d.recentCommits} columns={commitColumns(p)} rowKey={(c) => c.sha} searchable={false} empty={{ title: "No commits yet" }} />
          </Section>
        )}
      </div>
    </>
  );

  const side = (
    <>
      <Section
        title={`Commits by day, last ${d.activityDays} days`}
        note={
          <span>
            {d.commitsInWindow} commits on all branches · <Go to={`${projectPath(p.id)}#recent-commits`}>newest</Go>
          </span>
        }
      >
        {d.commitsInWindow > 0 ? (
          <Bars
            data={chart}
            series={[{ key: "commits", label: "Commits" }, ...(merges ? [{ key: "merges", label: "Merges" }] : [])]}
            height={160}
            onPick={(row) => navigate(dayTo(p.id, String(row.day)))}
          />
        ) : (
          <Empty title={`No commits in the last ${d.activityDays} days`} body={p.lastCommitAt ? `The last one was ${fmt.ago(p.lastCommitAt)}.` : "This repository has no commits yet."} />
        )}
      </Section>

      <Section title="Launch settings">
        <FieldTable rows={fieldRows(p, d.launch, launchAction)} />
      </Section>

      {flow ? (
        <Section title="How the sandbox is decided" note={sandboxSentence(p)} actions={[{ label: "Permissions", kind: "nav", to: "/config/permissions" }]}>
          <Flow
            height={130}
            nodes={flow}
            edges={[
              { from: "global", to: "project" },
              { from: "project", to: "effect" },
            ]}
            onPick={(node) => {
              if (node === "global") navigate("/config/permissions");
              else if (node === "project" && isPathSource(recordSource)) void run({ label: "Open project record", kind: "change", cmd: "inspect.open", args: { path: recordSource }, refresh: [] });
              else document.querySelector<HTMLElement>('select[aria-label="Sandbox"]')?.focus();
            }}
          />
        </Section>
      ) : null}

      <div id="agent-runtime">
        <Section title="Agent runtime here" note={`${d.agentFiles.length} files and entries`} actions={[{ label: "Configuration", kind: "nav", to: "/config" }]}>
          <DataTable
            id="projects.agentFiles"
            rows={d.agentFiles}
            columns={agentColumns(p, listed)}
            rowKey={(f) => f.id}
            rowTo={(f) => agentFileTo(p, f, listed)}
            searchable={false}
            empty={{
              title: "No agent files in this project",
              body: "No CLAUDE.md, AGENTS.md, .claude/ settings, skills, rules, hooks or .mcp.json were found here. Agents use only your global configuration.",
              action: { label: "Open configuration", kind: "nav", to: "/config" },
            }}
          />
        </Section>
      </div>

      <div id="connected">
        <Section title="Connected" note={`${d.connected.length} found in this folder`}>
          <DataTable id="projects.connected"
            rows={d.connected}
            columns={connectionColumns(p)}
            rowKey={(c) => c.service}
            rowTo={(c) => c.to ?? undefined}
            searchable={false}
            empty={{ title: "No connected services", body: "No remote, .vercel/project.json, supabase/config.toml, DESIGN.md or compose file was found.", action: { label: "Accounts", kind: "nav", to: "/accounts" } }}
          />
        </Section>
      </div>

      <div id="contributors">
        <Section title="Contributors" note={d.contributors.length === 1 ? "1 person" : `${d.contributors.length} people`}>
          <DataTable id="projects.contributors"
            rows={d.contributors}
            columns={contributorColumns(p)}
            rowKey={(c) => c.name}
            rowTo={(c) => authorTo(p.id, c.name)}
            searchable={false}
            initialSort={{ key: "commits", desc: true }}
            empty={{ title: "No commits yet" }}
          />
        </Section>
      </div>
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
          ) : null}
        </span>
      }
      actions={[{ ...next, tone: next.tone ?? "primary" }, { label: "Sessions here", kind: "nav", to: sessionsTo }, contextAction]}
    >
      <Split main={main} side={side} />
    </Page>
  );
}

