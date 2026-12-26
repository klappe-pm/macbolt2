import { useEffect, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { ActionButton, Empty, Go, Loading, Problem, Section, Source, Status, useCall, fmt, type ActionDef, type Column, type TabDef, type Tone } from "@/components/bolt";
import { useRunAction } from "@/lib/actions";
import type { State, Suggested, Summary, Unavailable } from "./types";

/** Colour for a state: amber for anything that needs the person (drifted, not delivered, loaded but not in source), green for in sync. */
export function stateTone(state: State | string | undefined): Tone {
  switch (state) {
    case "drifted":
    case "missing":
    case "unmanaged":
    case "finding":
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
  finding: "Finding",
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
  { to: "/config/store", label: "Store", kind: "store" },
];

/** The Configuration tabs, with how many options each holds once the summary has loaded. */
export function useTabs(): TabDef[] {
  const s = useSummary();
  return TABS.map((t) => ({ to: t.to, label: t.label, count: s.data?.kinds?.find((k) => k.kind === t.kind)?.total }));
}

export const SYNC_ACTIONS: ActionDef[] = [{ label: "Drift", kind: "nav", to: "/drift" }];

/** `1 skill delivery`, `3 skill deliveries`: the count with the right form of the noun. */
export function counted(n: number, what: [string, string] | string | undefined, fallback: [string, string] = ["change", "changes"]): string {
  const pair: [string, string] = what == null ? fallback : typeof what === "string" ? [what, what] : what;
  return `${n} ${n === 1 ? pair[0] : pair[1]}`;
}

/**
 * The banner row: how much is not synced, with the step that follows an edit. Running the sync is left
 * to the Preview screen, where the run is tied to the preview the person looked at.
 */
export function SyncBanner({ pending, what, pendingTo }: { pending?: number; what?: [string, string] | string; pendingTo?: string }) {
  const s = useSummary();
  const total = pending ?? s.data?.pending ?? 0;
  const uncommitted = s.data?.uncommitted ?? 0;
  if (!s.data?.available && pending == null) return null;
  if (total === 0 && uncommitted === 0) {
    return (
      <div className="flex flex-wrap items-center gap-3 border-b border-hair px-4 py-1.5 text-xs text-mute">
        <Status tone="go">Nothing is waiting for a sync</Status>
        <span>Edit a switch or a file, then preview the sync.</span>
        <span className="flex-1" />
        <ActionButton action={{ label: "Preview sync", kind: "nav", to: "/config/sync" }} />
      </div>
    );
  }
  const words = total > 0 ? `${counted(total, what)} not synced yet` : "Source edits not committed";
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-hair bg-warn-soft/70 px-4 py-1.5" role="status">
      <span className="font-semibold">{total > 0 && pendingTo ? <Go to={pendingTo}>{words}</Go> : words}</span>
      <span className="text-xs text-mute">
        {uncommitted > 0 ? (
          <>
            <Go to="/config/sync#uncommitted">{counted(uncommitted, ["edited source file", "edited source files"])} not committed</Go> on {s.data?.branch ?? "this branch"}.{" "}
          </>
        ) : null}
        {s.data && !s.data.engineAvailable ? "The sync engine is not installed." : "Switches and edits save to source; a sync delivers them."}
      </span>
      <span className="flex-1" />
      <ActionButton action={{ label: "Preview sync", kind: "nav", to: "/config/sync", tone: "primary" }} />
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

/** The quiet dash a table draws for an empty cell, for cells that draw themselves. */
export const dash = <span className="text-mute/60">–</span>;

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

/** A file in the source tree, by its path relative to the root: leads to its record. */
export function PathLink({ rel, children }: { rel: string | null | undefined; children: ReactNode }) {
  if (!rel) return <>{children}</>;
  return <Go to={`/config/item/file/${fmt.enc(rel)}`}>{children}</Go>;
}

// What the core's `files::approved` lets the file record show: the same lists, kept in step by hand.
const ROOT_FILES = ["AGENTS.md", "README.md", "permissions.json", "components.json", "stratarc.toml", "project.json"];
const DIRECTORIES = ["agents", "hooks", "rules", "skills", "models", "projects", "templates", "scaffolding", "ci"];
const SOURCE_EXT = /\.(?:md|json|toml|sh|py|mjs|js|yaml|yml)$/;
// A dash joins words of a name (`design-tokens.json`), so only a word between dots or underscores is credential-shaped.
const CREDENTIAL_NAME = /(?:^|[._])(?:credentials?|secrets?|tokens?|passwords?|private[-_]?key)(?:[._]|$)|^(?:auth|authentication|key|keys)\.(?:json|toml|ya?ml|pem|key)$/i;
// Global safety sources the core shows (read only) whatever their name says.
const PROTECTED = ["AGENTS.md", "projects/roots/control-plane.md", "rules/secret-protection.md", "rules/external-service-actions.md", "rules/tiers.json", "hooks/guardline-pre-tool-use.sh", "hooks/guardline/house-rules.toml"];
const LOCAL_FILE = /(?:^|\.)local\.(?:json|toml|ya?ml)$/i;

/** True when the source file record can open this path (mirrors the core's `files::approved`). */
export function hasFileRecord(rel: string | null | undefined): boolean {
  if (!rel || rel.length > 512 || rel.startsWith("/") || rel.includes("\\")) return false;
  const parts = rel.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || p === "local" || p.startsWith("."))) return false;
  if (!PROTECTED.includes(rel) && parts.some((p) => CREDENTIAL_NAME.test(p) || LOCAL_FILE.test(p))) return false;
  if (parts.length === 1) return ROOT_FILES.includes(rel);
  if (!DIRECTORIES.includes(parts[0]) || (parts[0] === "projects" && parts[1] !== "roots")) return false;
  return SOURCE_EXT.test(parts[parts.length - 1]);
}

/**
 * Opens a file that has no record here (`~/.claude/settings.json`, a project's settings, a docs page) in the
 * editor, through `inspect.open`. A launch with no project would ask which project to run in, and a file
 * on this Mac has none, so it runs as a plain command (the core's preview is not destructive, so nothing asks).
 */
export function openFile(path: string, label = "Open file", project?: string | null): ActionDef {
  return project ? { label, kind: "launch", cmd: "inspect.open", args: { path }, project, refresh: [] } : { label, kind: "change", cmd: "inspect.open", args: { path }, refresh: [] };
}

/** True when `inspect.open` will open the path: under ~/.claude, ~/.codex, MacBolt's data folder, or the source tree. Project files are checked by the core. */
export function openable(path: string | null | undefined, sourceRoot?: string | null): boolean {
  if (!path) return false;
  if (path.startsWith("~/.claude/") || path.startsWith("~/.codex/") || path.startsWith("~/Library/Application Support/MacBolt/")) return true;
  return !!sourceRoot && (path === sourceRoot || path.startsWith(`${sourceRoot}/`));
}

/**
 * A path in a Source column or a FieldTable source. In the source tree with a record: a link to it. In the
 * source tree without one (docs, workbench), or elsewhere on this Mac: the path itself is a button that opens
 * it in the editor, drawn as the shared Source draws it. Otherwise plain text.
 */
export function FileRef({ rel, path, children }: { rel?: string | null; path?: string | null; children?: ReactNode }) {
  const s = useSummary();
  const root = s.data?.sourceRoot;
  const text = children ?? path ?? rel;
  if (rel && hasFileRecord(rel)) return <PathLink rel={rel}>{text}</PathLink>;
  const full = path ?? (rel && root ? `${root}/${rel}` : null);
  if (full && (full.startsWith("~") || full.startsWith("/"))) {
    // The path is the button, as the shared Source draws it, so a path reads the same here as in every other domain.
    if (text === full) return <Source value={full} className="font-mono" />;
    return <OpenPath path={full}>{text}</OpenPath>;
  }
  return <>{text}</>;
}

/** Source's look and behaviour with shorter text than the full path (the Source component shows its value only). */
function OpenPath({ path, children }: { path: string; children: ReactNode }) {
  const run = useRunAction();
  return (
    <button
      type="button"
      className="text-left font-mono underline decoration-mute/60 underline-offset-2 hover:text-act hover:decoration-act"
      title={`Open ${path} in the editor`}
      onClick={(e) => {
        e.stopPropagation();
        void run(openFile(path, "Open"));
      }}
    >
      {children}
    </button>
  );
}

/** A scope's name: a link to the project when it is a checkout on this Mac. */
export function ScopeName({ name, project }: { name: string; project?: string | null }) {
  return project ? <Go to={`/projects/${fmt.enc(project)}`}>{name}</Go> : <>{name}</>;
}

/** One filter in the address (`?state=missing`): its value, a setter (same value clears it), and the link that sets it. */
export function useFilter(key: string): [string | null, (value: string | null) => void, (value: string | null) => string] {
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const current = params.get(key);
  const set = (value: string | null) => {
    const next = new URLSearchParams(params);
    if (value == null || value === current) next.delete(key);
    else next.set(key, value);
    setParams(next);
  };
  const linkTo = (value: string | null) => {
    const next = new URLSearchParams(params);
    if (value == null) next.delete(key);
    else next.set(key, value);
    const s = next.toString();
    return `${pathname}${s ? `?${s}` : ""}`;
  };
  return [current, set, linkTo];
}

/**
 * Scrolls to the element a link's `#hash` names once the section holding it is on screen. Navigation by
 * pushState scrolls nothing on its own, so a link to `/config/item/hooks/x#writes` would otherwise open the
 * record at the top. `ready` is the data the section waits for; pass true for a section that is always there.
 */
export function useHashScroll(ready: unknown = true) {
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash || !ready) return;
    const el = document.getElementById(hash.slice(1));
    // jsdom and old engines have no scrollIntoView; a missing element or method is quietly nothing.
    el?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  }, [hash, ready]);
}

/** A count that narrows a table when pressed: "3 missing". A pressed one reads as such, and pressing it again clears the filter. */
export function CountFilter({ n, label, value, current, set }: { n: number; label: string; value: string; current: string | null; set: (v: string | null) => void }) {
  if (!n) return null;
  return (
    <Button size="xs" variant={current === value ? "secondary" : "ghost"} aria-pressed={current === value} className="h-5 px-1.5 font-normal" onClick={() => set(value)}>
      {n} {label}
    </Button>
  );
}

export { Section };
