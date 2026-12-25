import { rowsAt, type Dataset } from "@/lib/datasets";
import { agentTo, eventTone } from "./shared";
import type { AgentRow, EventRow } from "./types";

/**
 * The datasets of the agent manager: the live agents (`agents.list`) and the hook events of a day
 * (`agents.timeline`). Field names are the JSON the core sends (see `types.ts`).
 */

const def = <T>(d: Dataset<T>): Dataset => d as unknown as Dataset;

export const live = def<AgentRow>({
  id: "agents.live",
  domain: "agents",
  title: "Live agents",
  about: "A Claude Code or Codex session or subagent running now or heard from today, with its state and the one next action.",
  cmd: "agents.list",
  rows: rowsAt("rows"),
  rowKey: (r) => r.id,
  fields: [
    { key: "title", label: "Agent", kind: "text" },
    { key: "state", label: "State", kind: "enum", groupable: true },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
    { key: "since", label: "Since", kind: "date" },
    { key: "lastEventAt", label: "Last event", kind: "date" },
    { key: "lastEvent", label: "Last event kind", kind: "enum", groupable: true, secondary: true },
    { key: "lastTool", label: "Last tool", kind: "text", groupable: true, mono: true },
    { key: "toolCalls", label: "Tool calls", kind: "number", numeric: true },
    { key: "failures", label: "Failures", kind: "number", numeric: true },
    { key: "subagents", label: "Subagents", kind: "number", numeric: true },
    { key: "costToday", label: "Cost today", kind: "money", numeric: true },
    { key: "runtime", label: "Runtime", kind: "enum", groupable: true },
    { key: "model", label: "Model", kind: "text", groupable: true, mono: true },
    { key: "setup", label: "Setup", kind: "text", groupable: true },
    { key: "kind", label: "Kind", kind: "enum", groupable: true, secondary: true },
    { key: "agentType", label: "Agent type", kind: "text", groupable: true, secondary: true },
    { key: "permissionMode", label: "Permission mode", kind: "enum", groupable: true, secondary: true },
    { key: "hooked", label: "Heard by the hook", kind: "boolean", secondary: true },
    { key: "pid", label: "PID", kind: "id", mono: true, secondary: true },
    { key: "cwd", label: "Folder", kind: "path", mono: true, secondary: true },
    { key: "tone", label: "Tone", kind: "tone", secondary: true },
  ],
  nameField: "title",
  projectField: "project",
  dateField: "since",
  tone: (r) => (r.tone === "none" ? undefined : r.tone),
  detailTo: (r) => agentTo(r.id),
  listTo: "/agents",
  refreshMs: 15_000,
});

export const events = def<EventRow>({
  id: "agents.events",
  domain: "agents",
  title: "Agent hook events",
  about: "One event MacBolt's hook recorded today: a prompt, a tool call, a permission request, a subagent starting or stopping.",
  cmd: "agents.timeline",
  rows: rowsAt("rows"),
  rowKey: (e) => e.id,
  fields: [
    { key: "event", label: "Event", kind: "enum", groupable: true },
    { key: "receivedAt", label: "When", kind: "date" },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
    { key: "tool", label: "Tool", kind: "text", groupable: true, mono: true },
    { key: "detail", label: "Detail", kind: "text", mono: true },
    { key: "ok", label: "OK", kind: "boolean" },
    { key: "durationMs", label: "Took (ms)", kind: "number", numeric: true },
    { key: "sessionId", label: "Session", kind: "id", mono: true, groupable: true, secondary: true },
    { key: "agentType", label: "Agent type", kind: "text", groupable: true, secondary: true },
    { key: "notificationType", label: "Notification", kind: "enum", groupable: true, secondary: true },
    { key: "day", label: "Day", kind: "date", secondary: true },
  ],
  nameField: "event",
  projectField: "project",
  dateField: "receivedAt",
  tone: eventTone,
  detailTo: (e) => agentTo(e.agent),
  listTo: "/agents?view=timeline",
  refreshMs: 15_000,
});

export const datasets: Dataset[] = [live, events];
