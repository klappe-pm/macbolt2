import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ActionButton,
  DataTable,
  Empty,
  Go,
  Loading,
  Mono,
  Page,
  Problem,
  Section,
  Status,
  Tag,
  fmt,
  useCall,
  type ActionDef,
  type Column,
  type TabDef,
} from "@/components/bolt";
import { filled } from "../filled";
import { STATE_TONE, projectPath, rowTone, stateLabel, suggested } from "./suggest";
import type { NotHere, Project, ProjectList } from "./types";

type Filter = "all" | "active" | "inactive" | "archived" | "none" | "worktrees" | "away";

const blank = (text: string | null | undefined) => (text && text !== "-" ? text : null);
const folder = (path: string) => path.split("/").pop() || path;

const allColumns: Column<Project>[] = [
  { key: "name", header: "Project", value: (p) => p.name, cell: (p) => <Go to={projectPath(p.id)}>{p.name}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (p) => <ActionButton action={suggested(p)} /> },
  {
    key: "worktreeOf",
    header: "Worktree of",
    value: (p) => (p.worktreeOf ? folder(p.worktreeOf) : null),
    cell: (p) => (p.worktreeOf ? <Go to={projectPath(p.worktreeOf)}>{folder(p.worktreeOf)}</Go> : null),
  },
  {
    key: "state",
    header: "State",
    value: (p) => p.state ?? "",
    cell: (p) => (p.state ? <Tag tone={STATE_TONE[p.state]}>{stateLabel(p.state)}</Tag> : <span className="text-mute">Not in registry</span>),
  },
  { key: "branch", header: "Branch", value: (p) => p.branch ?? (p.detached ? "detached" : ""), mono: true },
  { key: "dirty", header: "Changed", value: (p) => p.dirty || null, align: "right" },
  {
    key: "unpushed",
    header: "Unpushed",
    value: (p) => p.unpushed || null,
    align: "right",
  },
  { key: "behind", header: "Behind", value: (p) => p.behind || null, align: "right" },
  {
    key: "running",
    header: "Running",
    value: (p) => p.running.map((l) => `:${l.port}`).join(" "),
    cell: (p) =>
      p.isRunning ? <Status tone={p.running.some((l) => l.exposed) ? "warn" : "go"}>{p.running.map((l) => `:${l.port}`).join(" ")}</Status> : <span className="text-mute/60">–</span>,
  },
  { key: "last", header: "Last commit", value: (p) => p.lastCommit?.subject ?? "" },
  { key: "when", header: "When", value: (p) => p.lastCommitAt ?? "", cell: (p) => fmt.ago(p.lastCommitAt) || <span className="text-mute/60">–</span> },
  { key: "canRun", header: "Can run", value: (p) => p.canRun || null, align: "right" },
  { key: "dev", header: "Dev script", value: (p) => p.devScript?.command ?? "", mono: true },
  { key: "tier", header: "Tier", value: (p) => blank(p.tier) },
  { key: "sandbox", header: "Sandbox", value: (p) => p.sandboxEffective ?? "", cell: (p) => (p.sandboxEffective ? (p.sandbox === "inherit" ? `${p.sandboxEffective} (inherited)` : p.sandboxEffective) : <span className="text-mute/60">–</span>) },
  { key: "runtimes", header: "Runtimes", value: (p) => (p.runtimes ?? []).join(", ") },
  // Only a priority somebody chose. Every other registered project carries the registry's default.
  { key: "priority", header: "Priority", value: (p) => (p.priority && p.priorityExplicit ? p.priority.toUpperCase() : null) },
  { key: "port", header: "Port", value: (p) => p.fixedPort ?? "", mono: true, align: "right" },
  { key: "remote", header: "Remote", value: (p) => p.github ?? p.remoteUrl ?? "", mono: true },
  { key: "pm", header: "Runs with", value: (p) => p.packageManager ?? "" },
  { key: "author", header: "By", value: (p) => p.lastCommit?.author ?? "" },
  { key: "path", header: "Folder", value: (p) => p.path, mono: true },
];

const awayColumns: Column<NotHere>[] = [
  { key: "name", header: "Project", value: (p) => p.name },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    cell: (p) => {
      const action: ActionDef = {
        label: "Open on GitHub",
        kind: "launch",
        cmd: "projects.open",
        args: { registryId: p.registryId, target: "github" },
        disabled: !p.repository,
        reason: "No repository is registered for this project.",
      };
      return <ActionButton action={action} />;
    },
  },
  { key: "state", header: "State", value: (p) => p.state ?? "", cell: (p) => (p.state ? <Tag tone={STATE_TONE[p.state]}>{stateLabel(p.state)}</Tag> : null) },
  { key: "repository", header: "Repository", value: (p) => p.repository ?? "", mono: true },
  { key: "tier", header: "Tier", value: (p) => blank(p.tier) },
  { key: "path", header: "Expected folder", value: (p) => p.path ?? "", mono: true },
  { key: "id", header: "Workbench id", value: (p) => p.registryId, mono: true },
  { key: "source", header: "Listed in", value: (p) => p.source ?? "", mono: true },
];

function matches(p: Project, filter: Filter) {
  // A linked worktree is a second checkout of a project that is already listed: it has its own view.
  if (filter === "worktrees") return p.worktree;
  if (p.worktree) return false;
  if (filter === "all") return true;
  if (filter === "none") return !p.inRegistry;
  return p.state === filter;
}

export function ProjectsList() {
  const q = useCall<ProjectList>("projects.list");
  const [params] = useSearchParams();
  const data = q.data;
  const registered = !!data?.registry.available;
  // Start on every project, newest work first: some of the busiest ones are not in the registry.
  const filter = (params.get("state") as Filter | null) ?? "all";

  const rows = useMemo(() => (data?.projects ?? []).filter((p) => matches(p, filter)), [data, filter]);
  const count = (f: Filter) => (data?.projects ?? []).filter((p) => matches(p, f)).length;
  const views: { id: Filter; label: string; count: number }[] = data
    ? [
        { id: "all", label: "All", count: count("all") },
        ...(registered
          ? ([
              { id: "active", label: "Active", count: count("active") },
              { id: "inactive", label: "Inactive", count: count("inactive") },
              { id: "archived", label: "Archived", count: count("archived") },
              { id: "none", label: "Not in registry", count: count("none") },
            ] as const).filter((v) => v.count > 0 || v.id === filter)
          : []),
        ...(count("worktrees") ? [{ id: "worktrees" as Filter, label: "Worktrees", count: count("worktrees") }] : []),
        ...(data.notOnThisMac.length ? [{ id: "away" as Filter, label: "Not on this Mac", count: data.notOnThisMac.length }] : []),
      ]
    : [];
  const tabs: TabDef[] = views.map((v) => ({ to: v.id === "all" ? "/projects" : `/projects?state=${v.id}`, label: v.label, count: v.count }));
  // The same rows the table shows, so the sentence and the table never disagree.
  const needPush = rows.filter((p) => (p.unpushed ?? 0) > 0).length;
  const runningNow = rows.filter((p) => p.isRunning).length;
  // A column that says the same on every row of a view is left out: the state on a state's own tab.
  const columns = useMemo(() => filled(rows, filter === "all" ? allColumns : allColumns.filter((c) => c.key !== "state")), [rows, filter]);

  return (
    <Page
      title="Projects"
      sub={data && filter !== "away" ? `${needPush} to push, ${runningNow} running.` : "Every git project in your code folders."}
      tabs={tabs}
    >
      {q.isLoading ? (
        <Loading what="Reading your projects" />
      ) : q.error || !data ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : data.projects.length === 0 && data.notOnThisMac.length === 0 ? (
        <Empty
          title="No git projects were found"
          body="MacBolt looks in your code folders for folders with a .git inside. Add the folder that holds your projects."
          action={{ label: "Choose code folders", kind: "nav", to: "/settings" }}
        />
      ) : (
        <>
          {!registered ? (
            <div className="border-b border-hair px-4 py-1.5 text-xs text-mute" role="note">
              <b className="text-warn">State, tier, sandbox and priority are blank.</b> {data.registry.reason} {data.registry.fix}
            </div>
          ) : data.registry.problems?.length ? (
            <div className="border-b border-hair px-4 py-1.5 text-xs text-warn" role="note">
              Part of the Workbench registry could not be read: {data.registry.problems.join("; ")}.
            </div>
          ) : null}
          {filter === "away" ? (
            <Section title="In the registry, not on this Mac" note={`${data.notOnThisMac.length} registered projects have no folder here`}>
              <DataTable rows={data.notOnThisMac} columns={filled(data.notOnThisMac, awayColumns)} rowKey={(p) => p.registryId} empty={{ title: "Every registered project has a folder on this Mac" }} />
            </Section>
          ) : (
            <Section
              title={filter === "all" ? "All projects" : filter === "none" ? "Not in the registry" : filter === "worktrees" ? "Linked worktrees" : `${stateLabel(filter)} projects`}
              note={
                registered ? (
                  <span>
                    {rows.length} {filter === "worktrees" ? "second checkouts" : `of ${count("all")}`} · registry <Mono>{data.registry.root}</Mono>
                  </span>
                ) : (
                  `${rows.length} found`
                )
              }
            >
              <DataTable
                rows={rows}
                columns={columns}
                rowKey={(p) => p.id}
                rowTo={(p) => projectPath(p.id)}
                projectOf={(p) => p.id}
                tone={rowTone}
                initialSort={{ key: "when", desc: true }}
                empty={{
                  title: filter === "none" ? "Every project here is in the registry" : `No ${filter} projects`,
                  body: "Pick another state above to see the rest.",
                  action: { label: "Show all projects", kind: "nav", to: "/projects?state=all" },
                }}
              />
            </Section>
          )}
        </>
      )}
    </Page>
  );
}
