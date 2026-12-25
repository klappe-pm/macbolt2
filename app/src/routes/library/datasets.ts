import { rowsAt, type Dataset } from "@/lib/datasets";
import * as fmt from "@/lib/format";
import { commandPath, projectPath } from "./parts";
import type { AnyRun, AppRow, Command, DataFile, RootRow, SourceRow, ToolRow } from "./types";

/**
 * The datasets of the Library: the saved commands and their runs, and what Settings knows about this Mac.
 * Field names are the JSON the core sends (see `types.ts`). The sub-tables of `commands.get {id}` (one
 * command's history and its runs by day) need an id a panel cannot give, so the runs of every command come
 * from `commands.runs` instead; grouped by day on `at`, that is the same series for all commands.
 */

/** Types a dataset on its own row shape; the registry keeps the plain `Dataset`. */
const def = <T,>(d: Dataset<T>): Dataset => d as unknown as Dataset;

export const commands = def<Command>({
  id: "library.commands",
  domain: "library",
  title: "Saved commands",
  about: "A command from your library: its text, its category, where it runs, and when it last ran from here.",
  cmd: "commands.list",
  rows: rowsAt("commands"),
  rowKey: (c) => c.id,
  fields: [
    { key: "title", label: "Command", kind: "text" },
    { key: "category", label: "Category", kind: "enum", groupable: true },
    { key: "categoryPath", label: "Group", kind: "text", secondary: true },
    { key: "command", label: "Text", kind: "text", mono: true },
    { key: "runsIn", label: "Runs in", kind: "enum", groupable: true },
    { key: "projectName", label: "Fixed project", kind: "text", groupable: true, secondary: true },
    { key: "project", label: "Fixed project path", kind: "path", mono: true, secondary: true },
    { key: "danger", label: "Asks first", kind: "boolean", groupable: true },
    { key: "report", label: "Report", kind: "boolean", groupable: true, secondary: true },
    { key: "asksFor", label: "Asks for", kind: "array", secondary: true },
    { key: "blankProblem", label: "Problem", kind: "text", secondary: true },
    { key: "lastUsed", label: "Last used", kind: "date" },
    { key: "timesUsed", label: "Used", kind: "number", numeric: true },
    { key: "lastProject", label: "Last ran in", kind: "path", mono: true, secondary: true },
    { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "title",
  projectField: "project",
  dateField: "lastUsed",
  tone: (c) => (c.danger ? "stop" : c.blankProblem ? "warn" : undefined),
  detailTo: (c) => commandPath(c.id),
  listTo: "/commands",
});

export const categories = def<{ name: string; count: number }>({
  id: "library.categories",
  domain: "library",
  title: "Command categories",
  about: "A top-level group of your command library, with how many commands it holds.",
  cmd: "commands.list",
  rows: rowsAt("categories"),
  rowKey: (c) => c.name,
  fields: [
    { key: "name", label: "Category", kind: "text" },
    { key: "count", label: "Commands", kind: "number", numeric: true },
  ],
  nameField: "name",
  detailTo: (c) => `/commands?category=${fmt.enc(c.name)}`,
  listTo: "/commands",
});

export const runs = def<AnyRun>({
  id: "library.runs",
  domain: "library",
  title: "Command runs",
  about: "One run of a saved command from this app: when, which command, what ran, in which project, and the report it wrote.",
  cmd: "commands.runs",
  rows: rowsAt("runs"),
  // Two runs of one command in the same second in the same project are one fact twice.
  rowKey: (r) => `${r.command}@${r.at}@${r.project ?? ""}`,
  fields: [
    { key: "title", label: "Command", kind: "text", groupable: true },
    { key: "at", label: "When", kind: "date" },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
    { key: "text", label: "Ran", kind: "text", mono: true },
    { key: "command", label: "Command text", kind: "text", mono: true, secondary: true },
    { key: "category", label: "Category", kind: "enum", groupable: true, secondary: true },
    { key: "report", label: "Report", kind: "path", mono: true, secondary: true },
    { key: "danger", label: "Asks first", kind: "boolean", groupable: true, secondary: true },
    { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
  ],
  // What ran is always there; the title is not when the command has since been removed.
  nameField: "text",
  projectField: "project",
  dateField: "at",
  tone: (r) => (r.danger ? "stop" : undefined),
  // A run of a command that is gone has no screen; the row stays, as a fact of the log.
  detailTo: (r) => (r.id ? commandPath(r.id) : r.project ? projectPath(r.project) : undefined),
  listTo: "/commands",
});

export const roots = def<RootRow>({
  id: "library.roots",
  domain: "library",
  title: "Project folders",
  about: "A folder MacBolt searches for git projects, with how many it found there.",
  cmd: "settings.get",
  rows: rowsAt("roots"),
  rowKey: (r) => r.root,
  fields: [
    { key: "root", label: "Folder", kind: "path", mono: true },
    { key: "path", label: "Full path", kind: "path", mono: true, secondary: true },
    { key: "exists", label: "Exists", kind: "boolean", groupable: true },
    { key: "projects", label: "Projects", kind: "number", numeric: true },
  ],
  nameField: "root",
  tone: (r) => (r.exists ? undefined : "warn"),
  detailTo: (r) => `/projects?root=${fmt.enc(r.short)}`,
  listTo: "/settings",
});

export const sources = def<SourceRow>({
  id: "library.sources",
  domain: "library",
  title: "Central sources",
  about: "A folder MacBolt reads a central thing from (agent configuration, the stratarc engine, model prices, shared components, the design system): what is set, and what is used now. The two checkouts are not read from the setting yet (In effect: no).",
  cmd: "settings.get",
  rows: rowsAt("sources"),
  rowKey: (s) => s.key,
  fields: [
    { key: "what", label: "Source", kind: "text" },
    { key: "inUse", label: "In use", kind: "path", mono: true },
    { key: "exists", label: "Exists", kind: "boolean", groupable: true },
    { key: "inEffect", label: "In effect", kind: "boolean", groupable: true },
    { key: "value", label: "Set to", kind: "path", mono: true, secondary: true },
    { key: "key", label: "Setting", kind: "id", mono: true, secondary: true },
  ],
  nameField: "what",
  tone: (s) => (s.exists ? undefined : "warn"),
  detailTo: () => "/settings",
  listTo: "/settings",
});

export const tools = def<ToolRow>({
  id: "library.tools",
  domain: "library",
  title: "Tools on this Mac",
  about: "A command-line tool MacBolt uses: whether it is installed, its version, where it is, and how to install it.",
  cmd: "settings.tools",
  rows: rowsAt("tools"),
  rowKey: (t) => t.tool,
  fields: [
    { key: "tool", label: "Tool", kind: "text", mono: true },
    { key: "found", label: "Found", kind: "boolean", groupable: true },
    { key: "version", label: "Version", kind: "text", mono: true },
    { key: "path", label: "Path", kind: "path", mono: true, secondary: true },
    { key: "usedFor", label: "Used for", kind: "text" },
    { key: "install", label: "Install with", kind: "text", mono: true, secondary: true },
  ],
  nameField: "tool",
  tone: (t) => (t.found ? undefined : "warn"),
  detailTo: () => "/settings",
  listTo: "/settings",
});

export const dataFiles = def<DataFile>({
  id: "library.dataFiles",
  domain: "library",
  title: "MacBolt's data files",
  about: "A file or folder in MacBolt's data folder: what it holds, its size, and when it last changed.",
  cmd: "settings.get",
  rows: rowsAt("data.files"),
  rowKey: (f) => f.path,
  fields: [
    { key: "name", label: "File", kind: "text", mono: true },
    { key: "kind", label: "Kind", kind: "enum", groupable: true },
    { key: "holds", label: "Holds", kind: "text" },
    { key: "bytes", label: "Size", kind: "bytes", numeric: true },
    { key: "files", label: "Files", kind: "number", numeric: true },
    { key: "modified", label: "Changed", kind: "date" },
    { key: "path", label: "Path", kind: "path", mono: true, secondary: true },
  ],
  nameField: "name",
  dateField: "modified",
  detailTo: () => "/settings",
  listTo: "/settings",
});

const appFields: Dataset<AppRow>["fields"] = [
  { key: "name", label: "App", kind: "text" },
  { key: "path", label: "Path", kind: "path", mono: true },
];

export const terminals = def<AppRow>({
  id: "library.terminals",
  domain: "library",
  title: "Terminals installed",
  about: "A terminal app on this Mac that MacBolt can open launches in.",
  cmd: "settings.get",
  rows: rowsAt("terminals"),
  rowKey: (a) => a.name,
  fields: appFields,
  nameField: "name",
  detailTo: () => "/settings",
  listTo: "/settings",
});

export const editors = def<AppRow>({
  id: "library.editors",
  domain: "library",
  title: "Editors installed",
  about: "An editor on this Mac that MacBolt can open files in.",
  cmd: "settings.get",
  rows: rowsAt("editors"),
  rowKey: (a) => a.name,
  fields: appFields,
  nameField: "name",
  detailTo: () => "/settings",
  listTo: "/settings",
});

export const otherKeys = def<{ key: string; value: string }>({
  id: "library.otherKeys",
  domain: "library",
  title: "Other settings",
  about: "A key in settings.json that this screen does not edit, as the menu bar app wrote it. A value that looks like a key is hidden.",
  cmd: "settings.get",
  rows: rowsAt("other"),
  rowKey: (o) => o.key,
  fields: [
    { key: "key", label: "Key", kind: "text", mono: true },
    { key: "value", label: "Value", kind: "text", mono: true },
  ],
  nameField: "key",
  detailTo: () => "/settings",
  listTo: "/settings",
});

export const newestCommits = def<{ hash: string; at: string; subject: string }>({
  id: "library.newestCommits",
  domain: "library",
  title: "Newer code upstream",
  about: "A commit on the branch the app was built from that this copy does not have yet.",
  cmd: "settings.update",
  rows: rowsAt("newest"),
  rowKey: (c) => c.hash,
  fields: [
    { key: "subject", label: "Change", kind: "text" },
    { key: "at", label: "When", kind: "date" },
    { key: "hash", label: "Commit", kind: "id", mono: true },
  ],
  nameField: "subject",
  dateField: "at",
  tone: () => "act",
  detailTo: () => "/settings",
  listTo: "/settings",
  slow: true,
});

export const datasets: Dataset[] = [commands, categories, runs, roots, sources, tools, dataFiles, terminals, editors, otherKeys, newestCommits];
