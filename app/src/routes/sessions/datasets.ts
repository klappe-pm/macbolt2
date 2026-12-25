import type { Dataset, Field } from "@/lib/datasets";
import { rowsAt } from "@/lib/datasets";
import { agentPath, promptPath, pullPath, sessionPath, setupPath, statusTone } from "./shared";
import type {
  FileTouched, PromptList, PromptRow, SessionDetail, SessionList, SessionPrompt, SessionRow, SetupPreview, SetupRow, Subagent, TimelineEntry, ToolCount,
} from "./types";


/**
 * The data the sessions domain collects, as datasets a panel or a view can show.
 *
 * The first seven read a list command and work on their own. The rest are the sub-tables of one
 * session's record (`sessions.get`) or one setup's record (`setups.get`): they need an `id` in their
 * arguments, which a panel must supply (the core refuses the call without one). When the record is not
 * found, `rows()` gives none.
 */

const domain = "sessions";

/** The rows of a detail answer, or none when the record was not found. */
function found<T>(path: string): (answer: unknown) => T[] {
  const at = rowsAt<T>(path);
  return (answer) => ((answer as { found?: boolean } | null)?.found === true ? at(answer) : []);
}

/**
 * A sub-table row with the id of the record it came from. The core does not repeat the session's (or setup's)
 * id on every tool, file, agent or timeline row, so `rows()` copies it from the answer (`session.id`,
 * `setup.id`) into `parentId`: the row's link needs it. Not a field: it is the same on every row.
 */
type InRecord<T> = T & { parentId?: string };

function foundIn<T>(path: string, record: "session" | "setup"): (answer: unknown) => InRecord<T>[] {
  const at = found<T>(path);
  return (answer) => {
    const id = (answer as Record<string, { id?: unknown } | undefined> | null)?.[record]?.id;
    return at(answer).map((r): InRecord<T> => (typeof id === "string" ? { ...r, parentId: id } : (r as InRecord<T>)));
  };
}

/** A session's record with its timeline narrowed (`?tool=`, `?q=`, `?from=&to=`), the filters the session screen reads. */
function sessionNarrowed(id: string | undefined, narrow: Record<string, string>): string | undefined {
  return id ? `${sessionPath(id)}?${new URLSearchParams(narrow).toString()}` : undefined;
}

const projectFields: Field[] = [
  { key: "projectName", label: "Project", kind: "text", groupable: true },
  { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
];

const sessionFields: Field[] = [
  { key: "title", label: "Session", kind: "text" },
  { key: "status", label: "Status", kind: "tone", groupable: true },
  { key: "waitingFor", label: "Waiting for", kind: "enum", groupable: true, secondary: true },
  ...projectFields,
  { key: "runtime", label: "Runtime", kind: "enum", groupable: true },
  { key: "lastActive", label: "Last active", kind: "date" },
  { key: "started", label: "Started", kind: "date" },
  { key: "durationSecs", label: "Length", kind: "duration", numeric: true },
  { key: "activeSecs", label: "Agent working", kind: "duration", numeric: true, secondary: true },
  { key: "turns", label: "Prompts", kind: "number", numeric: true },
  { key: "replies", label: "Replies", kind: "number", numeric: true, secondary: true },
  { key: "model", label: "Model", kind: "text", groupable: true, mono: true },
  { key: "tokensIn", label: "Tokens in", kind: "number", numeric: true },
  { key: "tokensCached", label: "Tokens from cache", kind: "number", numeric: true, secondary: true },
  { key: "tokensOut", label: "Tokens out", kind: "number", numeric: true },
  { key: "branch", label: "Branch", kind: "text", mono: true },
  { key: "toolCalls", label: "Tool calls", kind: "number", numeric: true },
  { key: "filesTouched", label: "Files", kind: "number", numeric: true },
  { key: "subagents", label: "Agents", kind: "number", numeric: true },
  { key: "pullRequests", label: "Pull requests", kind: "number", numeric: true, secondary: true },
  { key: "permissionMode", label: "Permission mode", kind: "enum", groupable: true, secondary: true },
  { key: "openedIn", label: "Opened in", kind: "text", groupable: true, secondary: true },
  { key: "setup", label: "Setup", kind: "id", mono: true, groupable: true, secondary: true },
  { key: "cwd", label: "Folder", kind: "path", mono: true, secondary: true },
  { key: "file", label: "Transcript", kind: "path", mono: true, secondary: true },
  { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
];

const sessions: Dataset<SessionRow> = {
  id: "sessions.list",
  domain,
  title: "Sessions",
  about: "An agent session on this Mac: Claude Code or Codex, its project, what it is waiting on, and what it used.",
  cmd: "sessions.list",
  args: { days: 30 },
  rows: rowsAt<SessionRow>("sessions"),
  rowKey: (s) => s.id,
  fields: sessionFields,
  nameField: "title",
  projectField: "project",
  dateField: "started",
  tone: (s) => statusTone(s),
  detailTo: (s) => sessionPath(s.id),
  listTo: "/sessions",
  refreshMs: 60_000,
};

const sessionsByDay: Dataset<SessionList["byDay"][number]> = {
  id: "sessions.byDay",
  domain,
  title: "Sessions started by day",
  about: "How many sessions started on a day, by runtime.",
  cmd: "sessions.list",
  args: { days: 30 },
  rows: rowsAt("byDay"),
  rowKey: (r) => r.day,
  fields: [
    // A local day ("2026-12-23"), kept as text: read as a date it would be UTC midnight, the day before in the Americas.
    { key: "day", label: "Day", kind: "text" },
    { key: "claude", label: "Claude Code", kind: "number", numeric: true },
    { key: "codex", label: "Codex", kind: "number", numeric: true },
  ],
  nameField: "day",
  // Rows are already one per local day; no `dateField`, since grouping a bare date again would read it as UTC.
  detailTo: (r) => `/sessions?day=${r.day}&days=0`,
  listTo: "/sessions",
};

const sessionSources: Dataset<NonNullable<SessionList["sources"]>[number]> = {
  id: "sessions.sources",
  domain,
  title: "Where sessions come from",
  about: "A runtime's transcript folder, how many transcripts it holds, and whether the runtime is installed.",
  cmd: "sessions.list",
  args: { days: 30 },
  rows: rowsAt("sources"),
  rowKey: (r) => r.runtime,
  fields: [
    { key: "runtime", label: "Runtime", kind: "enum", groupable: true },
    { key: "folder", label: "Folder", kind: "path", mono: true },
    { key: "exists", label: "Folder exists", kind: "boolean", groupable: true },
    { key: "transcripts", label: "Transcripts", kind: "number", numeric: true },
    { key: "installed", label: "Installed", kind: "boolean", groupable: true },
  ],
  nameField: "runtime",
  tone: (r) => (r.installed ? undefined : "warn"),
  // No record screen for a transcript folder: the sessions list narrowed to that runtime is what it holds.
  detailTo: (r) => `/sessions?runtime=${encodeURIComponent(r.runtime)}`,
  listTo: "/sessions",
};

const promptFields: Field[] = [
  { key: "text", label: "Prompt", kind: "text" },
  { key: "time", label: "Sent", kind: "date" },
  ...projectFields,
  { key: "runtime", label: "Runtime", kind: "enum", groupable: true },
  { key: "sessionTitle", label: "Session", kind: "text" },
  { key: "words", label: "Words", kind: "number", numeric: true },
  { key: "pastes", label: "Pasted blocks", kind: "number", numeric: true },
  { key: "folder", label: "Folder", kind: "path", mono: true, secondary: true },
  { key: "sessionId", label: "Session id", kind: "id", mono: true, secondary: true },
  { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
];

const prompts: Dataset<PromptRow> = {
  id: "sessions.prompts",
  domain,
  title: "Prompt history",
  about: "A prompt you sent in Claude Code or Codex, with the project and session it went to.",
  cmd: "prompts.list",
  rows: rowsAt<PromptRow>("prompts"),
  rowKey: (p) => p.id,
  fields: promptFields,
  nameField: "text",
  projectField: "project",
  dateField: "time",
  detailTo: (p) => promptPath(p.id),
  listTo: "/prompts",
};

const promptsByDay: Dataset<PromptList["byDay"][number]> = {
  id: "sessions.promptsByDay",
  domain,
  title: "Prompts by day",
  about: "How many prompts you sent on a day.",
  cmd: "prompts.list",
  rows: rowsAt("byDay"),
  rowKey: (r) => r.day,
  fields: [
    // A local day, kept as text; see sessions.byDay.
    { key: "day", label: "Day", kind: "text" },
    { key: "prompts", label: "Prompts", kind: "number", numeric: true },
  ],
  nameField: "day",
  // One row per local day already; see sessions.byDay.
  detailTo: (r) => `/prompts?day=${r.day}`,
  listTo: "/prompts",
};

const promptSources: Dataset<NonNullable<PromptList["sources"]>[number]> = {
  id: "sessions.promptSources",
  domain,
  title: "Where prompt history comes from",
  about: "A runtime's history file and how many prompts it holds.",
  cmd: "prompts.list",
  rows: rowsAt("sources"),
  rowKey: (r) => r.runtime,
  fields: [
    { key: "runtime", label: "Runtime", kind: "enum", groupable: true },
    { key: "file", label: "File", kind: "path", mono: true },
    { key: "exists", label: "Exists", kind: "boolean", groupable: true },
    { key: "prompts", label: "Prompts", kind: "number", numeric: true },
  ],
  nameField: "runtime",
  tone: (r) => (r.exists ? undefined : "warn"),
  // No record screen for a history file: the prompt history narrowed to that runtime is what it holds.
  detailTo: (r) => `/prompts?runtime=${encodeURIComponent(r.runtime)}`,
  listTo: "/prompts",
};

const setups: Dataset<SetupRow> = {
  id: "sessions.setups",
  domain,
  title: "Session setups",
  about: "A saved way to start a session: runtime, model, permissions, folder and first prompt, with how often it was used.",
  cmd: "setups.list",
  rows: rowsAt<SetupRow>("setups"),
  rowKey: (s) => s.id,
  fields: [
    { key: "name", label: "Setup", kind: "text" },
    { key: "runtimeLabel", label: "Runtime", kind: "enum", groupable: true },
    { key: "model", label: "Model", kind: "text", mono: true, groupable: true },
    { key: "effort", label: "Effort", kind: "enum", groupable: true },
    { key: "permissionMode", label: "Permissions", kind: "enum", groupable: true },
    { key: "projectName", label: "Starts in", kind: "text", groupable: true },
    { key: "projectPath", label: "Project path", kind: "path", mono: true, secondary: true },
    { key: "used", label: "Used", kind: "number", numeric: true },
    { key: "lastUsed", label: "Last used", kind: "date" },
    { key: "problems", label: "Problems", kind: "array" },
    { key: "command", label: "Runs", kind: "text", mono: true, secondary: true },
    { key: "prompt", label: "First prompt", kind: "text", secondary: true },
    { key: "created", label: "Created", kind: "date", secondary: true },
    { key: "updated", label: "Last changed", kind: "date", secondary: true },
    { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "name",
  projectField: "projectPath",
  dateField: "lastUsed",
  tone: (s) => (s.problems.length ? "warn" : undefined),
  detailTo: (s) => setupPath(s.id),
  listTo: "/setups",
};

// ---- Sub-tables of one record. Each needs `id` in its arguments. ----

const needsSession = "Needs a session id as `id`.";

const sessionPrompts: Dataset<SessionPrompt> = {
  id: "sessions.sessionPrompts",
  domain,
  title: "Prompts typed in a session",
  about: `A prompt typed into one session, in order. ${needsSession}`,
  cmd: "sessions.get",
  needs: ["id"],
  rows: found<SessionPrompt>("prompts"),
  rowKey: (p) => String(p.n),
  fields: [
    { key: "n", label: "#", kind: "number", numeric: true },
    { key: "text", label: "Prompt", kind: "text" },
    { key: "time", label: "Time", kind: "date" },
    { key: "words", label: "Words", kind: "number", numeric: true },
    { key: "historyId", label: "History id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "text",
  dateField: "time",
  detailTo: (p) => (p.historyId ? promptPath(p.historyId) : undefined),
  listTo: "/sessions",
};

const sessionTools: Dataset<InRecord<ToolCount>> = {
  id: "sessions.sessionTools",
  domain,
  title: "Tools a session used",
  about: `A tool the agent called in one session, how often, and when last. ${needsSession}`,
  cmd: "sessions.get",
  needs: ["id"],
  rows: foundIn<ToolCount>("tools", "session"),
  rowKey: (t) => t.name,
  fields: [
    { key: "name", label: "Tool", kind: "text", mono: true, groupable: true },
    { key: "count", label: "Times", kind: "number", numeric: true },
    { key: "last", label: "Last used", kind: "date" },
  ],
  nameField: "name",
  dateField: "last",
  // The session's timeline narrowed to this tool's calls (`?tool=` matches the tool's name exactly).
  detailTo: (t) => sessionNarrowed(t.parentId, { tool: t.name }),
  listTo: "/sessions",
};

const sessionFiles: Dataset<InRecord<FileTouched>> = {
  id: "sessions.sessionFiles",
  domain,
  title: "Files a session touched",
  about: `A file the agent edited or wrote in one session. ${needsSession}`,
  cmd: "sessions.get",
  needs: ["id"],
  rows: foundIn<FileTouched>("files", "session"),
  rowKey: (f) => f.full,
  fields: [
    { key: "path", label: "File", kind: "path", mono: true },
    { key: "edits", label: "Edits", kind: "number", numeric: true },
    { key: "writes", label: "Writes", kind: "number", numeric: true },
    { key: "inProject", label: "In the project", kind: "boolean", groupable: true },
    { key: "exists", label: "Exists", kind: "boolean", groupable: true },
    { key: "first", label: "First", kind: "date", secondary: true },
    { key: "last", label: "Last", kind: "date" },
    { key: "full", label: "Full path", kind: "path", mono: true, secondary: true },
  ],
  nameField: "path",
  dateField: "last",
  tone: (f) => (f.exists ? undefined : "warn"),
  // The session's tool calls that name this file, found by its file name as the record's own file table does.
  // Not the full path: Codex writes a patch's paths as the patch gives them (often relative), and Claude Code
  // clips a call's text at 160 characters. The name can also match another file of the same name.
  detailTo: (f) => sessionNarrowed(f.parentId, { role: "Tool", q: f.full.split("/").pop() || f.path }),
  listTo: "/sessions",
};

const sessionAgents: Dataset<InRecord<Subagent>> = {
  id: "sessions.sessionAgents",
  domain,
  title: "Agents a session started",
  about: `An agent one session started: its type, model, state and log. ${needsSession}`,
  cmd: "sessions.get",
  needs: ["id"],
  rows: foundIn<Subagent>("subagents", "session"),
  rowKey: (a) => `${a.id}:${a.started ?? ""}`,
  fields: [
    { key: "description", label: "Agent", kind: "text" },
    { key: "type", label: "Type", kind: "enum", groupable: true },
    { key: "model", label: "Model", kind: "text", mono: true, groupable: true },
    { key: "finished", label: "Finished", kind: "boolean", groupable: true },
    { key: "started", label: "Started", kind: "date" },
    { key: "lastActive", label: "Last active", kind: "date" },
    { key: "startedBy", label: "Started by", kind: "enum", groupable: true },
    { key: "bytes", label: "Log", kind: "bytes", numeric: true },
    { key: "file", label: "Log file", kind: "path", mono: true, secondary: true },
    { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "description",
  dateField: "started",
  tone: (a) => (a.finished === false ? "go" : undefined),
  detailTo: (a) => (a.parentId && a.id ? agentPath(a.parentId, a.id) : undefined),
  listTo: "/sessions",
};

const sessionPullRequests: Dataset<SessionDetail["pullRequests"][number]> = {
  id: "sessions.sessionPullRequests",
  domain,
  title: "Pull requests a session linked",
  about: `A pull request one session opened or mentioned. ${needsSession}`,
  cmd: "sessions.get",
  needs: ["id"],
  rows: found("pullRequests"),
  rowKey: (p) => p.url,
  fields: [
    { key: "number", label: "Pull request", kind: "number" },
    { key: "repository", label: "Repository", kind: "text", mono: true, groupable: true },
    { key: "time", label: "Linked", kind: "date" },
    { key: "url", label: "Address", kind: "url", mono: true, secondary: true },
  ],
  // The number is the row's name (shown as #N on the session screen); the address is there when chosen.
  nameField: "number",
  dateField: "time",
  detailTo: (p) => (p.repository ? pullPath(p.repository, p.number) : undefined),
  listTo: "/sessions",
};

const sessionTimeline: Dataset<InRecord<TimelineEntry>> = {
  id: "sessions.sessionTimeline",
  domain,
  title: "Session timeline",
  about: `One entry of a session's transcript: what you typed, what the agent said, which tool it ran. Newest first, 100 at a time. ${needsSession}`,
  cmd: "sessions.get",
  needs: ["id"],
  rows: foundIn<TimelineEntry>("timeline.entries", "session"),
  rowKey: (e) => String(e.n),
  fields: [
    { key: "n", label: "#", kind: "number", numeric: true },
    { key: "role", label: "Who", kind: "enum", groupable: true },
    { key: "time", label: "When", kind: "date" },
    { key: "text", label: "What", kind: "text" },
    { key: "line", label: "Line", kind: "number", numeric: true, secondary: true },
  ],
  nameField: "text",
  dateField: "time",
  // The session's timeline narrowed to this entry's moment (`from` inclusive, `to` one millisecond later).
  detailTo: (e) => {
    const t = new Date(e.time).getTime();
    return Number.isNaN(t) ? undefined : sessionNarrowed(e.parentId, { from: new Date(t).toISOString(), to: new Date(t + 1).toISOString() });
  },
  listTo: "/sessions",
};

const setupLoads: Dataset<InRecord<SetupPreview["loads"][number]>> = {
  id: "sessions.setupLoads",
  domain,
  title: "Files a setup loads",
  about: "A settings or instructions file the runtime reads when a session starts from a setup. Needs a setup id as `id`.",
  cmd: "setups.get",
  needs: ["id"],
  rows: foundIn<SetupPreview["loads"][number]>("preview.loads", "setup"),
  rowKey: (l) => l.path,
  fields: [
    { key: "what", label: "What", kind: "text" },
    { key: "path", label: "File", kind: "path", mono: true },
    { key: "scope", label: "Scope", kind: "enum", groupable: true },
    { key: "exists", label: "Exists", kind: "boolean", groupable: true },
    { key: "bytes", label: "Size", kind: "bytes", numeric: true },
    { key: "changed", label: "Changed", kind: "date" },
  ],
  nameField: "what",
  dateField: "changed",
  // A loaded file has no record screen of its own; the setup's record lists it with its Open button.
  detailTo: (l) => (l.parentId ? setupPath(l.parentId) : undefined),
  listTo: "/setups",
};

const setupFlags: Dataset<InRecord<SetupPreview["flags"][number]>> = {
  id: "sessions.setupFlags",
  domain,
  title: "Flags a setup passes",
  about: "A command-line flag a setup passes to the runtime, and what it means. Needs a setup id as `id`.",
  cmd: "setups.get",
  needs: ["id"],
  rows: foundIn<SetupPreview["flags"][number]>("preview.flags", "setup"),
  // "--add-dir" repeats, once per extra folder; the core drops repeated folders, so flag and value are unique.
  rowKey: (f) => `${f.flag}=${f.value}`,
  fields: [
    { key: "flag", label: "Flag", kind: "text", mono: true },
    { key: "value", label: "Value", kind: "text", mono: true },
    { key: "set", label: "Set", kind: "boolean", groupable: true },
    { key: "meaning", label: "Meaning", kind: "text" },
  ],
  nameField: "flag",
  // A flag's meaning is shown on the setup's record, beside the command it builds.
  detailTo: (f) => (f.parentId ? setupPath(f.parentId) : undefined),
  listTo: "/setups",
};

export const datasets: Dataset[] = [
  sessions, sessionsByDay, sessionSources, prompts, promptsByDay, promptSources, setups,
  sessionPrompts, sessionTools, sessionFiles, sessionAgents, sessionPullRequests, sessionTimeline, setupLoads, setupFlags,
] as unknown as Dataset[];

/** The datasets that read a list command and need no id: the ones a panel can show as they are. */
export const standalone = new Set(["sessions.list", "sessions.byDay", "sessions.sources", "sessions.prompts", "sessions.promptsByDay", "sessions.promptSources", "sessions.setups"]);

