import { fmt } from "@/components/bolt";
import type { Dataset } from "@/lib/datasets";
import { rowsAt } from "@/lib/datasets";
import { STATE_TONE, authorTo, dayTo, projectPath, rowTone } from "./suggest";
import type { AgentFile, Commit, Connection, Contributor, DayCount, Listener, NotHere, Project, Script } from "./types";

/** A listener with the project it belongs to, flattened out of `projects[].running`. */
export interface ProjectListener extends Listener {
  project: string;
  projectName: string;
}

/**
 * Types one dataset's callbacks by its row, then widens it for the registry. The row types are the
 * JSON the Rust answers with (`types.ts`), so a renamed field fails here, not on a panel.
 */
const def = <T,>(d: Dataset<T>): Dataset => d as unknown as Dataset;

const listeners = (answer: unknown): ProjectListener[] =>
  rowsAt<Project>("projects")(answer).flatMap((p) => p.running.map((l) => ({ ...l, project: p.id, projectName: p.projectName })));

/**
 * The datasets of `projects.list`: a panel can show them with no arguments. The tables of one
 * project's record (`projects.get {id}`) need an id, so they come from `forProject` instead.
 */
export const datasets: Dataset[] = [
  def<Project>({
    id: "projects.projects",
    domain: "projects",
    title: "Projects",
    about: "A git project in your code folders, with its branch, what is unpushed, what is running and its place in the Workbench registry.",
    cmd: "projects.list",
    rows: rowsAt<Project>("projects"),
    rowKey: (p) => p.id,
    fields: [
      { key: "name", label: "Project", kind: "text" },
      { key: "projectName", label: "Workbench name", kind: "text", secondary: true },
      { key: "state", label: "State", kind: "enum", groupable: true },
      { key: "branch", label: "Branch", kind: "text", mono: true },
      { key: "dirty", label: "Changed", kind: "number", numeric: true },
      { key: "unpushed", label: "Unpushed", kind: "number", numeric: true },
      { key: "behind", label: "Behind", kind: "number", numeric: true },
      { key: "conflicts", label: "Conflicts", kind: "number", numeric: true, secondary: true },
      { key: "isRunning", label: "Running", kind: "boolean", groupable: true },
      { key: "lastCommitAt", label: "Last commit", kind: "date" },
      { key: "lastCommit.subject", label: "Last commit message", kind: "text", secondary: true },
      { key: "lastCommit.author", label: "By", kind: "text", groupable: true, secondary: true },
      { key: "canRun", label: "Can run", kind: "number", numeric: true },
      { key: "devScript.command", label: "Dev script", kind: "text", mono: true, secondary: true },
      { key: "packageManager", label: "Runs with", kind: "enum", groupable: true },
      { key: "github", label: "GitHub", kind: "text", mono: true },
      { key: "tier", label: "Tier", kind: "text", groupable: true },
      { key: "sandboxEffective", label: "Sandbox", kind: "enum", groupable: true },
      { key: "sandbox", label: "Sandbox set to", kind: "enum", groupable: true, secondary: true },
      { key: "priority", label: "Priority", kind: "enum", groupable: true },
      { key: "runtimes", label: "Runtimes", kind: "array", secondary: true },
      { key: "fixedPort", label: "Port", kind: "number", mono: true, secondary: true },
      { key: "worktree", label: "Worktree", kind: "boolean", groupable: true, secondary: true },
      { key: "worktreeOf", label: "Worktree of", kind: "path", mono: true, secondary: true },
      { key: "upstream", label: "Upstream", kind: "text", mono: true, secondary: true },
      { key: "remoteUrl", label: "Remote", kind: "url", mono: true, secondary: true },
      { key: "registryId", label: "Workbench id", kind: "id", mono: true, secondary: true },
      { key: "recordStatus", label: "Record status", kind: "enum", secondary: true },
      { key: "path", label: "Folder", kind: "path", mono: true, secondary: true },
    ],
    nameField: "name",
    projectField: "project",
    dateField: "lastCommitAt",
    tone: (p) => rowTone(p) ?? (p.state ? STATE_TONE[p.state] : undefined),
    detailTo: (p) => projectPath(p.id),
    listTo: "/projects",
  }),
  def<ProjectListener>({
    id: "projects.listeners",
    domain: "projects",
    title: "Listening for a project",
    about: "A program listening on a port that was started inside one of your projects.",
    cmd: "projects.list",
    rows: listeners,
    rowKey: (l) => `${l.pid}:${l.port}`,
    fields: [
      { key: "port", label: "Port", kind: "number", mono: true },
      { key: "command", label: "Program", kind: "text", groupable: true },
      { key: "projectName", label: "Project", kind: "text", groupable: true },
      { key: "pid", label: "PID", kind: "id", mono: true, numeric: true },
      { key: "exposed", label: "Reachable from the network", kind: "boolean", groupable: true },
      { key: "addresses", label: "Listens on", kind: "array", mono: true, secondary: true },
      { key: "url", label: "Page", kind: "url", mono: true, secondary: true },
      { key: "directory", label: "Started in", kind: "path", mono: true, secondary: true },
    ],
    nameField: "port",
    projectField: "project",
    tone: (l) => (l.exposed ? "warn" : "go"),
    detailTo: (l) => `/running/${fmt.enc(String(l.pid))}`,
    listTo: "/running",
  }),
  def<NotHere>({
    id: "projects.notOnThisMac",
    domain: "projects",
    title: "Registered, not on this Mac",
    about: "A project in the Workbench registry that has no folder on this Mac.",
    cmd: "projects.list",
    rows: rowsAt<NotHere>("notOnThisMac"),
    rowKey: (p) => p.registryId,
    fields: [
      { key: "name", label: "Project", kind: "text" },
      { key: "state", label: "State", kind: "enum", groupable: true },
      { key: "repository", label: "Repository", kind: "text", mono: true },
      { key: "tier", label: "Tier", kind: "text", groupable: true },
      { key: "path", label: "Expected folder", kind: "path", mono: true, secondary: true },
      { key: "registryId", label: "Workbench id", kind: "id", mono: true, secondary: true },
      { key: "source", label: "Listed in", kind: "path", mono: true, secondary: true },
    ],
    nameField: "name",
    tone: (p) => (p.state ? STATE_TONE[p.state] : undefined),
    // No folder, so no project record: the "Not on this Mac" tab narrowed to this one registered project.
    detailTo: (p) => `/projects?state=away&registryId=${encodeURIComponent(p.registryId)}`,
    listTo: "/projects?state=away",
  }),
];

/**
 * The tables of one project's record, each a dataset over `projects.get {id}`. Not in `datasets`:
 * a panel has no id to give, so these serve the Inspector and tests until a view can carry one.
 */
export function forProject(id: string): Dataset[] {
  const args = { id };
  const listTo = projectPath(id);
  return [
    def<Script>({
      id: "projects.scripts",
      domain: "projects",
      title: "Can run",
      about: "A script, target, recipe or compose service found in the project's own files.",
      cmd: "projects.get",
      args,
      rows: rowsAt<Script>("scripts"),
      rowKey: (s) => s.id,
      fields: [
        { key: "name", label: "Script", kind: "text" },
        { key: "source", label: "Kind", kind: "enum", groupable: true },
        { key: "dev", label: "Dev server", kind: "boolean", groupable: true },
        { key: "risky", label: "Asks first", kind: "boolean", groupable: true },
        { key: "command", label: "Command", kind: "text", mono: true },
        { key: "runs", label: "Runs", kind: "text", mono: true, secondary: true },
        { key: "file", label: "From", kind: "path", mono: true },
      ],
      nameField: "name",
      tone: (s) => (s.risky ? "stop" : undefined),
      listTo: `${listTo}#can-run`,
    }),
    def<AgentFile>({
      id: "projects.agentFiles",
      domain: "projects",
      title: "Agent runtime files",
      about: "An instruction, settings, skill, rule, agent, command, hook or MCP entry the project carries, by name only.",
      cmd: "projects.get",
      args,
      rows: rowsAt<AgentFile>("agentFiles"),
      rowKey: (f) => f.id,
      fields: [
        { key: "name", label: "Name", kind: "text" },
        { key: "kind", label: "Kind", kind: "enum", groupable: true },
        { key: "scope", label: "Scope", kind: "enum", groupable: true },
        { key: "changed", label: "Changed", kind: "date" },
        { key: "source", label: "File", kind: "path", mono: true },
      ],
      nameField: "name",
      dateField: "changed",
      // A file kept in the Workbench source has a record in Configuration; a file of the project itself has only
      // its own file (the record screen also links a listed instruction file, which needs config.agentFile.list).
      detailTo: (f) => (f.scope === "Workbench source" ? `/config/item/file/${fmt.enc(f.path)}` : undefined),
      listTo: `${listTo}#agent-runtime`,
    }),
    def<Connection>({
      id: "projects.connected",
      domain: "projects",
      title: "Connected services",
      about: "A service the project's files say it is connected to: a remote, Vercel, Supabase, the design system, containers.",
      cmd: "projects.get",
      args,
      rows: rowsAt<Connection>("connected"),
      rowKey: (c) => c.service,
      fields: [
        { key: "service", label: "Service", kind: "text", groupable: true },
        { key: "value", label: "Linked to", kind: "text" },
        { key: "detail", label: "Detail", kind: "text", mono: true, secondary: true },
        { key: "source", label: "File", kind: "path", mono: true },
      ],
      nameField: "service",
      detailTo: (c) => c.to ?? undefined,
      listTo: `${listTo}#connected`,
    }),
    def<DayCount>({
      id: "projects.commitsByDay",
      domain: "projects",
      title: "Commits by day",
      about: "One local day of the last 60, with how many commits and merges landed on any branch.",
      cmd: "projects.get",
      args,
      rows: rowsAt<DayCount>("commitsByDay"),
      rowKey: (d) => d.day,
      fields: [
        { key: "day", label: "Day", kind: "date" },
        { key: "commits", label: "Commits", kind: "number", numeric: true },
        { key: "merges", label: "Merges", kind: "number", numeric: true },
      ],
      nameField: "day",
      dateField: "day",
      detailTo: (d) => dayTo(id, d.day),
      listTo,
    }),
    def<Commit>({
      id: "projects.recentCommits",
      domain: "projects",
      title: "Recent commits",
      about: "One of the newest 25 commits on the checked-out branch.",
      cmd: "projects.get",
      args,
      rows: rowsAt<Commit>("recentCommits"),
      rowKey: (c) => c.sha,
      fields: [
        { key: "subject", label: "Commit", kind: "text" },
        { key: "at", label: "When", kind: "date" },
        { key: "author", label: "By", kind: "text", groupable: true },
        { key: "sha", label: "Id", kind: "id", mono: true },
      ],
      nameField: "subject",
      dateField: "at",
      detailTo: (c) => `/repos/${fmt.enc(id)}?commit=${encodeURIComponent(c.sha)}`,
      listTo: `${listTo}#recent-commits`,
    }),
    def<Commit>({
      id: "projects.commits",
      domain: "projects",
      title: "Commits",
      about: "A commit on the checked-out branch, newest first, up to 200 (`truncated` in the answer says when there were more).",
      cmd: "projects.commits",
      args,
      rows: rowsAt<Commit>("commits"),
      rowKey: (c) => c.sha,
      fields: [
        { key: "subject", label: "Commit", kind: "text" },
        { key: "at", label: "When", kind: "date" },
        { key: "author", label: "By", kind: "text", groupable: true },
        { key: "sha", label: "Id", kind: "id", mono: true },
      ],
      nameField: "subject",
      dateField: "at",
      // The project's folder is its repository's id, and the repository screen opens one commit with ?commit=.
      detailTo: (c) => `/repos/${fmt.enc(id)}?commit=${encodeURIComponent(c.sha)}`,
      listTo: `${listTo}#recent-commits`,
    }),
    def<Contributor>({
      id: "projects.contributors",
      domain: "projects",
      title: "Contributors",
      about: "A person who committed to this repository, with how many commits and when the last one was.",
      cmd: "projects.get",
      args,
      rows: rowsAt<Contributor>("contributors"),
      rowKey: (c) => c.name,
      fields: [
        { key: "name", label: "Person", kind: "text" },
        { key: "commits", label: "Commits", kind: "number", numeric: true },
        { key: "last", label: "Last commit", kind: "date" },
      ],
      nameField: "name",
      dateField: "last",
      detailTo: (c) => authorTo(id, c.name),
      listTo: `${listTo}#contributors`,
    }),
  ];
}

/** Every dataset of the domain for a sample id, for tests and the Inspector's list. */
export const allDatasets = (id: string): Dataset[] => [...datasets, ...forProject(id)];

