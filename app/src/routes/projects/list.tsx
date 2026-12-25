import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ActionButton,
  DataTable,
  Empty,
  Go,
  Loading,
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
import { useRowContextAction } from "@/app/context-action";
import { filled } from "../filled";
import { SourceLink } from "./source";
import { STATE_TONE, projectPath, repoPath, rowTone, stateLabel, suggested, timeOf } from "./suggest";
import type { NotHere, Project, ProjectList } from "./types";

type Filter = "all" | "active" | "inactive" | "archived" | "none" | "worktrees" | "away";
/** A second cut across any tab: only what needs a push, only what is running, only what has changes. */
type Show = "push" | "running" | "changed";

const STATE_TABS: Filter[] = ["active", "inactive", "archived"];
const SHOW: Record<Show, { label: string; matches: (p: Project) => boolean }> = {
  push: { label: "to push", matches: (p) => (p.unpushed ?? 0) > 0 },
  running: { label: "running", matches: (p) => p.isRunning },
  changed: { label: "with changes", matches: (p) => (p.dirty ?? 0) > 0 },
};

const dash = <span className="text-mute/60">–</span>;
const blank = (text: string | null | undefined) => (text && text !== "-" ? text : null);
const folder = (path: string) => path.split("/").pop() || path;
/** A count that leads to the rows behind it on the repository screen. */
const countTo = (n: number | null | undefined, to: string) => (n ? <Go to={to}>{n}</Go> : dash);

const allColumns: Column<Project>[] = [
  { key: "name", header: "Project", value: (p) => p.name, cell: (p) => <Go to={projectPath(p.id)}>{p.name}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (p) => <ActionButton action={{ ...suggested(p), subject: p.name }} /> },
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
  // Each count opens the files or commits behind it, on the repository screen.
  { key: "dirty", header: "Changed", value: (p) => p.dirty || null, align: "right", cell: (p) => countTo(p.dirty, repoPath(p.id)) },
  { key: "unpushed", header: "Unpushed", value: (p) => p.unpushed || null, align: "right", cell: (p) => countTo(p.unpushed, repoPath(p.id)) },
  { key: "behind", header: "Behind", value: (p) => p.behind || null, align: "right", cell: (p) => countTo(p.behind, repoPath(p.id)) },
  {
    key: "running",
    header: "Running",
    value: (p) => p.running.map((l) => `:${l.port}`).join(" "),
    // One port per cell: the first, which opens its process; the rest wait on the project's record.
    cell: (p) => {
      const [first, ...rest] = p.running;
      if (!first) return dash;
      return (
        <Status tone={p.running.some((l) => l.exposed) ? "warn" : "go"}>
          <Go to={`/running/${fmt.enc(String(first.pid))}`}>:{first.port}</Go>
          {rest.length ? (
            <Go to={`${projectPath(p.id)}#running`} className="font-normal text-mute">
              +{rest.length}
            </Go>
          ) : null}
        </Status>
      );
    },
  },
  { key: "last", header: "Last commit", value: (p) => p.lastCommit?.subject ?? "" },
  { key: "when", header: "When", value: (p) => timeOf(p.lastCommitAt), cell: (p) => fmt.ago(p.lastCommitAt) || dash },
  { key: "canRun", header: "Can run", value: (p) => p.canRun || null, align: "right", cell: (p) => countTo(p.canRun, `${projectPath(p.id)}#can-run`) },
  { key: "dev", header: "Dev script", value: (p) => p.devScript?.command ?? "", mono: true },
  { key: "tier", header: "Tier", value: (p) => blank(p.tier) },
  { key: "sandbox", header: "Sandbox", value: (p) => p.sandboxEffective ?? "" },
  // The origin of the sandbox value is a fact of its own, not a note inside the value.
  { key: "sandboxSetBy", header: "Sandbox set by", value: (p) => (p.sandboxEffective ? (p.sandbox === "on" || p.sandbox === "off" ? "this project" : "inherited") : "") },
  { key: "runtimes", header: "Runtimes", value: (p) => (p.runtimes ?? []).join(", ") },
  // Only a priority somebody chose. Every other registered project carries the registry's default.
  { key: "priority", header: "Priority", value: (p) => (p.priority && p.priorityExplicit ? p.priority.toUpperCase() : null) },
  { key: "port", header: "Port", value: (p) => p.fixedPort ?? "", mono: true, align: "right" },
  { key: "remote", header: "Remote", value: (p) => p.github ?? p.remoteUrl ?? "", mono: true },
  { key: "pm", header: "Runs with", value: (p) => p.packageManager ?? "" },
  { key: "author", header: "By", value: (p) => p.lastCommit?.author ?? "" },
  { key: "path", header: "Folder", value: (p) => p.path, mono: true },
];

/** One click from the row to the header's context: "Set as context", or "Clear context" when it already is. Third, after Suggested. */
function withContextColumn(columns: Column<Project>[], contextAction: ReturnType<typeof useRowContextAction>): Column<Project>[] {
  const column: Column<Project> = { key: "context", header: "Context", plain: true, cell: (p) => <ActionButton action={contextAction({ kind: "project", id: p.id }, p.name)} /> };
  const at = columns.findIndex((c) => c.key === "suggested") + 1;
  return [...columns.slice(0, at), column, ...columns.slice(at)];
}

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
        subject: p.name,
      };
      return <ActionButton action={action} />;
    },
  },
  { key: "state", header: "State", value: (p) => p.state ?? "", cell: (p) => (p.state ? <Tag tone={STATE_TONE[p.state]}>{stateLabel(p.state)}</Tag> : null) },
  { key: "repository", header: "Repository", value: (p) => p.repository ?? "", mono: true },
  { key: "tier", header: "Tier", value: (p) => blank(p.tier) },
  { key: "path", header: "Expected folder", value: (p) => p.path ?? "", mono: true },
  { key: "id", header: "Workbench id", value: (p) => p.registryId, mono: true },
  // The registry file is the record of a project that has no folder here: it opens in the editor.
  { key: "source", header: "Listed in", value: (p) => p.source ?? "", mono: true, cell: (p) => (p.source ? <SourceLink source={p.source} /> : dash) },
];

/** True when the project's folder is the code folder or inside it, and not inside one of the deeper folders in `not`. */
export function underRoot(p: Project, root: string | null, not: string[] = []) {
  if (!root) return true;
  const inside = (folder: string) => {
    const r = folder.length > 1 ? folder.replace(/\/+$/, "") : folder;
    return [p.id, p.path].some((x) => x === r || x.startsWith(r.endsWith("/") ? r : `${r}/`));
  };
  // Settings counts each project under its deepest listed folder, and sends the deeper ones as ?not=.
  return inside(root) && !not.some(inside);
}

function matches(p: Project, filter: Filter) {
  // A linked worktree is a second checkout of a project that is already listed: it has its own view.
  if (filter === "worktrees") return p.worktree;
  if (p.worktree) return false;
  if (filter === "all") return true;
  if (filter === "none") return !p.inRegistry;
  return p.state === filter;
}

/** The list's address for a tab, with the second cut and the code folder kept or dropped. */
function addressOf(filter: Filter, show: Show | null, root: string | null = null, not: string[] = []) {
  const q = new URLSearchParams();
  if (filter !== "all") q.set("state", filter);
  if (show) q.set("show", show);
  if (root) q.set("root", root);
  if (root) for (const n of not) q.append("not", n);
  const s = q.toString();
  return s ? `/projects?${s}` : "/projects";
}

export function ProjectsList() {
  const q = useCall<ProjectList>("projects.list");
  const contextAction = useRowContextAction();
  const [params] = useSearchParams();
  const data = q.data;
  const registered = !!data?.registry.available;
  // Start on every project, newest work first: some of the busiest ones are not in the registry.
  const filter = (params.get("state") as Filter | null) ?? "all";
  const asked = params.get("show");
  const show: Show | null = asked && asked in SHOW ? (asked as Show) : null;

  // Settings links each code folder here with ?root=<full path>. The id is the full path; the shown
  // path starts with ~/, so either form of the folder matches. A prefix match: with nested folders it
  // can list more than that folder's count.
  const root = params.get("root") || null;
  const notKey = params.getAll("not").join("\n");
  // A row of the projects.notOnThisMac dataset sends ?state=away&registryId=<id>: that one registered project.
  const registryId = params.get("registryId");
  const not = useMemo(() => (notKey ? notKey.split("\n") : []), [notKey]);
  const scoped = useMemo(() => (data?.projects ?? []).filter((p) => underRoot(p, root, not)), [data, root, not]);
  const inTab = useMemo(() => scoped.filter((p) => matches(p, filter)), [scoped, filter]);
  const rows = useMemo(() => (show ? inTab.filter(SHOW[show].matches) : inTab), [inTab, show]);
  const count = (f: Filter) => scoped.filter((p) => matches(p, f)).length;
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
  // The registered projects that are not on this Mac have no folder, so that tab drops the code folder too.
  const tabs: TabDef[] = views.map((v) => ({ to: v.id === "away" ? addressOf(v.id, null) : addressOf(v.id, show, root, not), label: v.label, count: v.count }));
  // The counts in the sentence are over the tab's rows, and each opens those rows.
  const needPush = inTab.filter(SHOW.push.matches).length;
  const runningNow = inTab.filter(SHOW.running.matches).length;
  // A column that says the same on every row of a view is left out: the state on a state's own tab.
  const columns = withContextColumn(useMemo(() => filled(rows, STATE_TABS.includes(filter) ? allColumns.filter((c) => c.key !== "state") : allColumns), [rows, filter]), contextAction);
  const sectionTitle = filter === "all" ? "All projects" : filter === "none" ? "Not in the registry" : filter === "worktrees" ? "Linked worktrees" : `${stateLabel(filter)} projects`;
  const emptyTitle = show
    ? `No projects ${SHOW[show].label} here`
    : filter === "none"
      ? "Every project here is in the registry"
      : filter === "all"
        ? "No projects here"
        : filter === "worktrees"
          ? "No linked worktrees"
          : `No ${filter} projects`;

  return (
    <Page
      title="Projects"
      sub={
        data && filter !== "away" ? (
          <span>
            <Go to={addressOf(filter, "push", root, not)}>{needPush} to push</Go>, <Go to={addressOf(filter, "running", root, not)}>{runningNow} running</Go>.
          </span>
        ) : (
          "Every git project in your code folders."
        )
      }
      tabs={tabs}
    >
      {q.isLoading ? (
        <Loading what="Reading your projects" />
      ) : q.error || !data ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : data.available === false ? (
        <Empty title={data.reason ?? "No code folder is set"} body={data.fix ?? "Add the folder that holds your projects in Settings."} action={{ label: "Choose code folders", kind: "nav", to: "/settings" }} />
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
            <Section
              title="In the registry, not on this Mac"
              note={
                registryId ? (
                  <span>
                    Only {registryId} · <Go to={addressOf("away", null)}>show all {data.notOnThisMac.length}</Go>
                  </span>
                ) : (
                  `${data.notOnThisMac.length} registered projects have no folder here`
                )
              }
            >
              <DataTable
                id="projects.away"
                rows={registryId ? data.notOnThisMac.filter((p) => p.registryId === registryId) : data.notOnThisMac}
                columns={filled(data.notOnThisMac, awayColumns)}
                rowKey={(p) => p.registryId}
                empty={registryId ? { title: `No registered project ${registryId} is missing from this Mac` } : { title: "Every registered project has a folder on this Mac" }}
              />
            </Section>
          ) : (
            <Section
              title={sectionTitle}
              note={
                <span className="flex flex-wrap items-center gap-x-2">
                  {root ? (
                    <span>
                      <Tag>in {root}</Tag> <Go to={addressOf(filter, show)}>All folders</Go> ·
                    </span>
                  ) : null}
                  {show ? (
                    <span>
                      <Tag>{SHOW[show].label}</Tag> {rows.length} of {inTab.length} · <Go to={addressOf(filter, null, root, not)}>Show all</Go>
                    </span>
                  ) : registered ? (
                    <span>
                      {rows.length} {filter === "worktrees" ? "second checkouts" : `of ${count("all")}`}
                    </span>
                  ) : (
                    <span>{rows.length} found</span>
                  )}
                  {registered && data.registry.root ? (
                    <span>
                      · registry <SourceLink source={`${data.registry.root}/projects/registry.json`} />
                    </span>
                  ) : null}
                </span>
              }
            >
              <DataTable
                id="projects"
                rows={rows}
                columns={columns}
                rowKey={(p) => p.id}
                rowTo={(p) => projectPath(p.id)}
                projectOf={(p) => p.id}
                tone={rowTone}
                initialSort={{ key: "when", desc: true }}
                empty={{
                  title: emptyTitle,
                  body: show ? "Drop the filter to see the rest of this view." : "Pick another state above to see the rest.",
                  action: show ? { label: "Show all", kind: "nav", to: addressOf(filter, null, root, not) } : { label: "Show all projects", kind: "nav", to: "/projects" },
                }}
              />
            </Section>
          )}
        </>
      )}
    </Page>
  );
}
