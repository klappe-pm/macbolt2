import type { ReactNode } from "react";
import { ActionButton, Empty, Go, Loading, Problem, Section, Status, useCall, fmt, type ActionDef, type Column, type TabDef, type Tone } from "@/components/bolt";
import type { State, Suggested, Summary, Unavailable } from "./types";

/** Colour for a state: amber for drifted or not delivered yet, blue for something to adopt, green for in sync. */
export function stateTone(state: State | string | undefined): Tone {
  switch (state) {
    case "drifted":
    case "missing":
      return "warn";
    case "unmanaged":
      return "warn";
    case "in sync":
      return "go";
    default:
      return "none";
  }
}

const STATE_WORD: Record<string, string> = {
  "in sync": "In sync",
  drifted: "Drifted",
  missing: "Missing",
  unmanaged: "Unmanaged",
  off: "Off",
  "not checked": "Not checked",
};

export const stateWord = (state: string | undefined) => (state ? (STATE_WORD[state] ?? state) : "");

export function StateTag({ state }: { state: State | string | undefined }) {
  if (!state) return null;
  return <Status tone={stateTone(state)}>{stateWord(state)}</Status>;
}

/** Rows that need the person are tinted; in sync and off rows stay plain. */
export function rowTone(state: State | string | undefined): Tone | undefined {
  return state === "drifted" || state === "missing" || state === "unmanaged" ? "warn" : undefined;
}

/** Leaves out the named columns when every row holds the same value in them: a column that says nothing. */
export function varied<T>(rows: T[], columns: Column<T>[], keys: string[]): Column<T>[] {
  if (rows.length < 2) return columns;
  return columns.filter((c) => !keys.includes(c.key) || !c.value || new Set(rows.map((r) => c.value!(r) ?? "")).size > 1);
}

/** The row's one next step as a button. */
export function suggestedAction(s: Suggested | undefined, extra?: Partial<ActionDef>): ActionDef | undefined {
  if (!s) return undefined;
  if (s.to) return { label: s.label, kind: "nav", to: s.to, tone: s.tone ?? "plain", ...extra };
  return { label: s.label, kind: "change", tone: s.tone ?? "plain", ...extra };
}

export function SuggestedCell({ suggested, extra }: { suggested: Suggested | undefined; extra?: Partial<ActionDef> }) {
  const action = suggestedAction(suggested, extra);
  return action ? <ActionButton action={action} /> : null;
}

export function useSummary() {
  return useCall<Summary>("config.summary", {}, { staleTime: 20_000 });
}

const TABS: { to: string; label: string; kind: string }[] = [
  { to: "/config", label: "Skills", kind: "skills" },
  { to: "/config/rules", label: "Rules", kind: "rules" },
  { to: "/config/hooks", label: "Hooks", kind: "hooks" },
  { to: "/config/mcp", label: "MCP servers", kind: "mcp" },
  { to: "/config/agents", label: "Agent files", kind: "agentfiles" },
  { to: "/config/permissions", label: "Permissions", kind: "permissions" },
  { to: "/config/runtimes", label: "Runtimes", kind: "runtimes" },
  { to: "/config/models", label: "Models", kind: "models" },
  { to: "/config/plugins", label: "Plugins", kind: "plugins" },
];

/** The Configuration tabs, with how many options each holds once the summary has loaded. */
export function useTabs(): TabDef[] {
  const s = useSummary();
  return TABS.map((t) => ({ to: t.to, label: t.label, count: s.data?.kinds?.find((k) => k.kind === t.kind)?.total }));
}

export const SYNC_ACTIONS: ActionDef[] = [
  { label: "Drift", kind: "nav", to: "/drift" },
];

/** The banner row: how much is not synced, with the two steps that follow an edit. */
export function SyncBanner({ pending, what }: { pending?: number; what?: string }) {
  const s = useSummary();
  const total = pending ?? s.data?.pending ?? 0;
  const uncommitted = s.data?.uncommitted ?? 0;
  if (!s.data?.available && pending == null) return null;
  if (total === 0 && uncommitted === 0) {
    return (
      <div className="flex flex-wrap items-center gap-3 border-b border-hair px-4 py-1.5 text-xs text-mute">
        <Status tone="go">Everything here matches the source</Status>
        <span>Edit a switch or a file, then preview the sync.</span>
        <span className="flex-1" />
        <ActionButton action={{ label: "Preview sync", kind: "nav", to: "/config/sync" }} />
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-hair bg-warn-soft/70 px-4 py-1.5" role="status">
      <span className="font-semibold">
        {total > 0 ? `${total} ${what ?? "changes"} not synced yet` : "Source edits not committed"}
      </span>
      <span className="text-xs text-mute">
        {uncommitted > 0 ? `${uncommitted} edited source files not committed on ${s.data?.branch ?? "this branch"}. ` : ""}
        {s.data && !s.data.engineAvailable ? "The sync engine is not installed." : "Switches and edits save to source; a sync delivers them."}
      </span>
      <span className="flex-1" />
      <span className="inline-flex items-center gap-1">
        <ActionButton action={{ label: "Preview sync", kind: "nav", to: "/config/sync", tone: "primary" }} />
        <ActionButton
          action={{
            label: "Run sync",
            kind: "change",
            cmd: "config.syncRun",
            tone: "stop",
            refresh: ["config", "drift"],
            disabled: s.data ? !s.data.engineAvailable : false,
            reason: s.data?.engineFix ?? undefined,
          }}
        />
      </span>
    </div>
  );
}

/** Loading, error and "not on this Mac" in one place. Renders children only with usable data. */
export function Gate<T extends Unavailable>({
  q,
  children,
  what,
}: {
  q: { isLoading: boolean; error: unknown; data: T | undefined; refetch: () => unknown };
  children: (data: T) => ReactNode;
  what?: string;
}) {
  if (q.isLoading) return <Loading what={what} />;
  if (q.error) return <Problem error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading what={what} />;
  if (q.data.available === false) {
    return <Empty title={q.data.reason ?? "Not available on this Mac"} body={q.data.fix} action={{ label: "Open Settings", kind: "nav", to: "/settings" }} />;
  }
  return <>{children(q.data)}</>;
}

export function show(value: unknown): string {
  if (value == null || value === "") return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** The history every detail screen ends with: commits by day, then the newest commits. */
export function historyRows(h: { recent: { hash: string; at: string; author: string; subject: string }[] } | undefined) {
  return h?.recent ?? [];
}

export function HistoryNote({ total, first, last }: { total: number; first: string | null; last: string | null }) {
  if (!total) return null;
  return (
    <span>
      {total} commits · first {fmt.ago(first)} · last {fmt.ago(last)}
    </span>
  );
}

export function PathLink({ rel, children }: { rel: string | null | undefined; children: ReactNode }) {
  if (!rel) return <>{children}</>;
  return <Go to={`/config/item/file/${fmt.enc(rel)}`}>{children}</Go>;
}

export { Section };
