import type { ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { Go, Status, fmt, useCall, type ActionDef, type TabDef, type Tone } from "@/components/bolt";
import { cn } from "@/lib/utils";
import type { AgentRow, AgentState, AgentsList, HooksStatus } from "./types";

/** The three views of the agent manager. The list is the default; the other two differ by `?view=`. */
export const TABS: TabDef[] = [
  { to: "/agents", label: "Agents" },
  { to: "/agents?view=timeline", label: "Timeline" },
  { to: "/agents?view=hooks", label: "Hooks" },
];

export const HOOKS_TAB = "/agents?view=hooks";
export const TIMELINE_TAB = "/agents?view=timeline";

export const agentTo = (id: string) => `/agents/${fmt.enc(id)}`;
/** One event of an agent's trail. `event` is the row id the core sends, `<day>:<line>`. */
export const eventTo = (agent: string, event: string) => `/agents/${fmt.enc(agent)}/events/${fmt.enc(event)}`;
export const projectTo = (project: string) => `/projects/${fmt.enc(project)}`;
export const sessionTo = (id: string) => `/sessions/${fmt.enc(id)}`;
export const setupTo = (id: string) => `/setups/${fmt.enc(id)}`;

/** The Mac's local day of a time, as the event files name it (YYYY-MM-DD). */
export function localDay(at: string | Date | null): string | null {
  if (!at) return null;
  const d = typeof at === "string" ? new Date(at) : at;
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Everything this domain changes refreshes the list, the hook status and the screens that show sessions. */
export const REFRESH = ["agents", "hooks", "sessions", "running"];

/** The list, read again every 15 seconds while it is open. */
export function useAgents(enabled = true) {
  return useCall<AgentsList>("agents.list", {}, { refetchInterval: 15_000, enabled });
}

export function useHooks(enabled = true) {
  return useCall<HooksStatus>("hooks.status", {}, { refetchInterval: 30_000, enabled });
}

/** Installed means the script is there and every event the core knows is registered. */
export const hookInstalled = (h: HooksStatus) => h.scriptInstalled && h.missingEvents.length === 0;

export const STATE_WORD: Record<AgentState, string> = {
  running: "Running",
  waiting: "Waiting on you",
  idle: "Idle",
  finished: "Finished",
};

/** The state as a word with its tone. The core's tone also says red when the last tool failed. */
export function StateCell({ row }: { row: Pick<AgentRow, "state" | "tone"> }) {
  const word = STATE_WORD[row.state] ?? row.state;
  // Red says the last tool call failed: put that in words, so red never stands for the state itself.
  return <Status tone={row.tone ?? "none"}>{row.tone === "stop" ? `${word}, last tool failed` : word}</Status>;
}

/** A project name: a link when the project has a screen, plain text when it is only a folder, a dash when none. */
export function ProjectName({ project, name, known }: { project: string | null; name: string | null; known: boolean }) {
  if (!project) return <Blank />;
  if (!known) return <span title={project}>{name || project}</span>;
  return <Go to={projectTo(project)}>{name || project}</Go>;
}

export function Blank({ title }: { title?: string }) {
  return (
    <span className="text-mute/60" title={title}>
      –
    </span>
  );
}

/** The core's action, made ready for a button: a null project means "ask", which `undefined` says. */
export function ready(a: ActionDef & { project?: string | null }, subject?: string): ActionDef {
  return { ...a, project: a.project ?? undefined, subject: a.subject ?? subject, refresh: a.refresh ?? REFRESH };
}

export function stopAction(row: AgentRow): ActionDef | null {
  if (!row.stop) return null;
  return { ...ready(row.stop, row.title), tone: "stop" };
}

/** Why a cost is blank: a subagent's is counted with its session; else the index is still loading, or there is no price. */
export function costBlank(row: AgentRow, costsPending: boolean): string {
  if (row.kind === "subagent") return "Counted with its session";
  if (costsPending) return "The usage index is still being read";
  return "No price";
}

/** True when the core said it answered without costs because the usage index was still loading. */
export const costsPending = (notes: string[] | undefined) => !!notes?.some((n) => n.startsWith("Cost today is not shown"));

/** The core's notes, without the one the status line under the header already says. */
export const otherNotes = (notes: string[] | undefined) => (notes ?? []).filter((n) => !n.startsWith("Status is guessed"));

/**
 * One line under the header on every tab: how status is read. Amber with a way to the fix while the hook is not
 * installed; otherwise when the last event came and how many arrived today.
 */
export function HookLine({ hooks }: { hooks: HooksStatus | undefined }) {
  if (!hooks) return null;
  if (!hookInstalled(hooks)) {
    return (
      <p className="border-b border-hair px-4 py-1.5 text-xs">
        <Status tone="warn">Status is guessed from processes until MacBolt's hook is installed.</Status>{" "}
        <Go to={HOOKS_TAB}>{hooks.registeredEvents.length ? "Finish installing the hook" : "Install the hook"}</Go>
      </p>
    );
  }
  return (
    <p className="border-b border-hair px-4 py-1.5 text-xs text-mute">
      Hook events: {hooks.lastEventAt ? <>last at {fmt.ago(hooks.lastEventAt)}</> : "none yet"} · <Go to={TIMELINE_TAB}>{hooks.eventsToday} today</Go>
    </p>
  );
}

/** Notes from the core that are not errors: reads that were partial, costs not shown yet. */
export function Notes({ notes }: { notes: string[] }) {
  if (!notes.length) return null;
  return (
    <ul className="space-y-0.5 border-b border-hair px-4 py-1.5 text-xs text-mute" aria-label="Notes">
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

/** Filter chips. The current one is solid ink; filters live in the address. */
export function Chips<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | null;
  options: { value: T; label: ReactNode; count?: number; title?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-sm border px-2 py-0.5 text-xs font-semibold whitespace-nowrap focus-visible:ring-2 focus-visible:ring-act focus-visible:outline-none",
            o.value === value ? "border-rule bg-rule text-background" : "border-hair text-mute hover:bg-tint hover:text-foreground",
          )}
        >
          {o.label}
          {o.count != null ? <span className="ml-1 font-normal opacity-70">{o.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-hair px-4 py-1.5">{children}</div>;
}

/** Filters kept in the address, so a filtered list is a link and Back steps through it. */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const set = (changes: Record<string, string | null>, { replace = false }: { replace?: boolean } = {}) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v == null || v === "") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace });
  };
  return { get: (key: string) => params.get(key), set };
}

/** The local time of an event, to the second: the trail is read in order, so seconds matter. */
export function clock(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** A text cell that is cut to one line; the whole text is in its title. Never HTML. */
export function Clipped({ text, className }: { text: string | null | undefined; className?: string }) {
  if (!text) return <Blank />;
  return (
    <span className={cn("block max-w-[48ch] truncate font-mono text-xs", className)} title={text}>
      {text}
    </span>
  );
}

/** A tool result: red word when it failed, "OK" after a tool finished, blank for events that have no result. */
export function ResultCell({ ok, event }: { ok: boolean; event: string }) {
  if (!ok) return <Status tone="stop">Failed</Status>;
  if (event === "PostToolUse") return <span>OK</span>;
  return <Blank />;
}

export const resultWord = (ok: boolean, event: string) => (!ok ? "Failed" : event === "PostToolUse" ? "OK" : null);

/** A row is tinted only for what needs a look: a failed tool. */
export const eventTone = (e: { ok: boolean }): Tone | undefined => (e.ok ? undefined : "stop");

/** A short form of a session id for when nothing better names it. */
export const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 8)}…` : id);

/**
 * Every event MacBolt's hook is registered for, in the core's order (`EVENTS` in
 * crates/bolt-core/src/domains/agents/hooks.rs), with what it tells MacBolt. A test keeps the two lists equal.
 */
export const HOOK_EVENTS: { event: string; tells: string }[] = [
  { event: "SessionStart", tells: "A session began or resumed: its folder, model, permission mode and transcript." },
  { event: "UserPromptSubmit", tells: "You sent a prompt. Its first line names a session that has no title yet." },
  { event: "PreToolUse", tells: "A tool is about to run: which one, and one short line on what it acts on." },
  { event: "PostToolUse", tells: "The tool finished, and how long it took." },
  { event: "PostToolUseFailure", tells: "The tool failed. The row turns red until the next tool succeeds." },
  { event: "PermissionRequest", tells: "The agent asks for permission. It waits on you until you answer." },
  { event: "PermissionDenied", tells: "A permission was refused and the turn went on." },
  { event: "Notification", tells: "Claude Code wants your attention: a question, a permission prompt or an idle prompt." },
  { event: "SubagentStart", tells: "The session started a subagent, and of which type." },
  { event: "SubagentStop", tells: "A subagent finished." },
  { event: "Stop", tells: "The turn ended. It is your turn." },
  { event: "StopFailure", tells: "The turn ended on an error." },
  { event: "Interrupt", tells: "The turn was interrupted." },
  { event: "TaskCreated", tells: "A task was added to the session's task list." },
  { event: "TaskCompleted", tells: "A task on that list was done." },
  { event: "TeammateIdle", tells: "A teammate agent went idle." },
  { event: "PreCompact", tells: "The conversation is about to be compacted." },
  { event: "PostCompact", tells: "Compaction finished." },
  { event: "ConfigChange", tells: "Its settings changed while it ran." },
  { event: "CwdChanged", tells: "It moved to another folder." },
  { event: "SessionEnd", tells: "The session ended. It shows as finished." },
];
