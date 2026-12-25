import { rowsAt, type Dataset } from "@/lib/datasets";
import { composeTo, containerStateTone, containerTo, imageKey, imageTo, jobStateTone, jobTo, procTo, procTone } from "./parts";
import type { ComposeProject, Container, ContainerImage, Job, Proc } from "./types";

/**
 * The datasets of the Live screens: every `running.*`, `containers.*` and `jobs.*` list a panel can show.
 * Field names are the JSON the core sends (see `types.ts`). The sub-tables of a detail answer
 * (`running.get`, `containers.get`, `jobs.get`) need an id, so they are not datasets.
 */

/** A dataset over a typed row, as the registry's untyped list wants it. */
const def = <T>(d: Dataset<T>): Dataset => d as unknown as Dataset;

const processFields: Dataset<Proc>["fields"] = [
  { key: "name", label: "What", kind: "text" },
  { key: "projectName", label: "Project", kind: "text", groupable: true },
  { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
  { key: "started", label: "Started", kind: "date" },
  { key: "upSeconds", label: "Up", kind: "duration", numeric: true },
  { key: "cpu", label: "CPU", kind: "number", numeric: true },
  { key: "memoryBytes", label: "Memory", kind: "bytes", numeric: true },
  { key: "pid", label: "PID", kind: "id", mono: true },
  { key: "parentAgentName", label: "Started by", kind: "text", groupable: true, secondary: true },
  { key: "cwdDisplay", label: "Folder", kind: "path", mono: true, secondary: true },
  { key: "commandLine", label: "Command", kind: "text", mono: true, secondary: true },
  { key: "kind", label: "Kind", kind: "enum", groupable: true, secondary: true },
];

export const servers = def<Proc>({
  id: "running.servers",
  domain: "running",
  title: "Local servers",
  about: "A program of yours listening on a TCP port, with the project it belongs to.",
  cmd: "running.list",
  rows: rowsAt("servers"),
  rowKey: (p) => p.id,
  fields: [
    processFields[0],
    // An id, not an amount: drawn as 1433 (not 1,433) and never offered as what a chart adds up.
    { key: "port", label: "Port", kind: "id", mono: true },
    { key: "reach", label: "Reach", kind: "enum", groupable: true },
    { key: "exposed", label: "Reachable from the network", kind: "boolean", secondary: true },
    { key: "url", label: "URL", kind: "url", mono: true, secondary: true },
    ...processFields.slice(1),
  ],
  nameField: "name",
  projectField: "project",
  dateField: "started",
  tone: procTone,
  detailTo: procTo,
  listTo: "/running",
  refreshMs: 15_000,
});

export const agents = def<Proc>({
  id: "running.agents",
  domain: "running",
  title: "Coding agents",
  about: "A coding agent running now (Claude Code, Codex and others), with the folder it works in and the session it has open.",
  cmd: "running.list",
  rows: rowsAt("agents"),
  rowKey: (p) => p.id,
  fields: [
    { key: "name", label: "Agent", kind: "text", groupable: true },
    { key: "session.name", label: "Session", kind: "text" },
    { key: "session.status", label: "State", kind: "enum", groupable: true },
    { key: "session.id", label: "Session id", kind: "id", mono: true, secondary: true },
    { key: "tty", label: "Terminal", kind: "text", mono: true, secondary: true },
    ...processFields.slice(1),
  ],
  nameField: "name",
  projectField: "project",
  dateField: "started",
  tone: procTone,
  detailTo: procTo,
  listTo: "/running",
  refreshMs: 15_000,
});

export const containers = def<Container>({
  id: "running.containers",
  domain: "running",
  title: "Containers",
  about: "A container from the runtime on this Mac, with its state, image, compose project and project.",
  cmd: "containers.list",
  rows: rowsAt("containers"),
  rowKey: (c) => c.id,
  fields: [
    { key: "name", label: "Name", kind: "text" },
    { key: "state", label: "State", kind: "enum", groupable: true },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
    { key: "image", label: "Image", kind: "text", mono: true, groupable: true },
    { key: "composeProject", label: "Compose", kind: "text", groupable: true },
    { key: "composeService", label: "Service", kind: "text" },
    { key: "ports", label: "Ports", kind: "text", mono: true, secondary: true },
    { key: "url", label: "URL", kind: "url", mono: true, secondary: true },
    { key: "status", label: "Runtime says", kind: "text", secondary: true },
    { key: "exitCode", label: "Exit", kind: "number", secondary: true },
    { key: "created", label: "Created", kind: "date" },
    { key: "sizeBytes", label: "Size", kind: "bytes", numeric: true, secondary: true },
    { key: "engine", label: "Runtime", kind: "text", groupable: true, secondary: true },
    { key: "shortId", label: "ID", kind: "id", mono: true, secondary: true },
  ],
  nameField: "name",
  projectField: "project",
  dateField: "created",
  tone: (c) => (containerStateTone(c) === "none" ? undefined : containerStateTone(c)),
  detailTo: containerTo,
  listTo: "/containers",
  refreshMs: 15_000,
});

export const images = def<ContainerImage>({
  id: "running.images",
  domain: "running",
  title: "Container images",
  about: "An image on disk, with how many containers were made from it.",
  cmd: "containers.list",
  rows: rowsAt("images"),
  rowKey: (i) => `${i.id}:${i.repository}:${i.tag}`,
  fields: [
    { key: "repository", label: "Image", kind: "text" },
    { key: "tag", label: "Tag", kind: "text", mono: true },
    { key: "usedBy", label: "Used by", kind: "number", numeric: true },
    { key: "sizeBytes", label: "Size", kind: "bytes", numeric: true },
    { key: "size", label: "Size (as printed)", kind: "text", secondary: true },
    { key: "created", label: "Created", kind: "date" },
    { key: "id", label: "ID", kind: "id", mono: true, secondary: true },
  ],
  nameField: "repository",
  dateField: "created",
  detailTo: (i) => imageTo(imageKey(i)),
  listTo: "/containers",
});

export const composeProjects = def<ComposeProject>({
  id: "running.composeProjects",
  domain: "running",
  title: "Compose projects",
  about: "A compose project, grouped from the labels on its containers, with the project folder it runs from.",
  cmd: "containers.list",
  rows: rowsAt("composeProjects"),
  rowKey: (p) => p.name,
  fields: [
    { key: "name", label: "Compose project", kind: "text" },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
    { key: "running", label: "Running", kind: "number", numeric: true },
    { key: "containers", label: "Containers", kind: "number", numeric: true },
    { key: "services", label: "Services", kind: "array", secondary: true },
    { key: "workingDirDisplay", label: "Folder", kind: "path", mono: true, secondary: true },
  ],
  nameField: "name",
  projectField: "project",
  tone: (p) => (p.running > 0 ? "go" : undefined),
  detailTo: (p) => composeTo(p.name),
  listTo: "/containers",
});

const jobFields: Dataset<Job>["fields"] = [
  { key: "label", label: "Label", kind: "text" },
  { key: "state", label: "State", kind: "enum", groupable: true },
  { key: "lastExitText", label: "Last exit", kind: "text" },
  { key: "schedule", label: "Schedule", kind: "text" },
  { key: "scheduleKind", label: "Trigger", kind: "enum", groupable: true, secondary: true },
  { key: "nextRun", label: "Next run", kind: "date" },
  { key: "projectName", label: "Project", kind: "text", groupable: true },
  { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
  { key: "programDisplay", label: "Program", kind: "path", mono: true },
  { key: "runs", label: "Runs", kind: "number", numeric: true },
  { key: "pid", label: "PID", kind: "id", mono: true, secondary: true },
  { key: "scopeLabel", label: "Whose", kind: "enum", groupable: true },
  { key: "plistDisplay", label: "File", kind: "path", mono: true, secondary: true },
  { key: "loaded", label: "Loaded", kind: "boolean", secondary: true },
  { key: "failed", label: "Failed", kind: "boolean", secondary: true },
  { key: "canControl", label: "Yours to run", kind: "boolean", secondary: true },
];

export const jobs = def<Job>({
  id: "running.jobs",
  domain: "running",
  title: "Background jobs",
  about: "A launchd job: what it runs, when, how its last run ended, and whose it is.",
  cmd: "jobs.list",
  rows: rowsAt("jobs"),
  rowKey: (j) => j.id,
  fields: jobFields,
  nameField: "label",
  projectField: "project",
  dateField: "nextRun",
  tone: (j) => (jobStateTone(j) === "none" ? undefined : jobStateTone(j)),
  detailTo: jobTo,
  listTo: "/jobs",
});

/** The jobs whose last run ended in an error. The "Drift and health" view shows these. */
export const failedJobs = def<Job>({
  id: "running.failedJobs",
  domain: "running",
  title: "Failed background jobs",
  about: "A launchd job of yours whose last run ended in an error.",
  cmd: "jobs.list",
  rows: (answer) => rowsAt<Job>("jobs")(answer).filter((j) => j.failed),
  rowKey: (j) => j.id,
  fields: jobFields,
  nameField: "label",
  projectField: "project",
  dateField: "nextRun",
  tone: () => "stop",
  detailTo: jobTo,
  listTo: `/jobs?show=failed`,
});

export const datasets: Dataset[] = [servers, agents, containers, images, composeProjects, jobs, failedJobs];
