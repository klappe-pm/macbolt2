import { useRunAction } from "@/lib/actions";
import { cn } from "@/lib/utils";

/** A file path with an optional line: "/Users/me/x/settings.json:12", "~/.claude/settings.json". */
const PATH = /^(~\/|\/)[^\n]+?(?::(\d+))?$/;

/** Splits a source into a path and a line when it is a file path, else nothing. */
export function sourcePath(value: string): { path: string; line?: number } | null {
  const m = PATH.exec(value.trim());
  if (!m) return null;
  const line = m[2] ? Number(m[2]) : undefined;
  const path = line ? value.trim().slice(0, -(m[2]!.length + 1)) : value.trim();
  return { path, line };
}

/**
 * Where a value comes from. A file path opens in the editor (through `inspect.open`, which checks the path
 * is inside a project, MacBolt's data folder, ~/.claude, ~/.codex or the agent-runtime-config tree);
 * anything else (a command, a service) is shown as text.
 */
export function Source({ value, className }: { value: string; className?: string }) {
  const run = useRunAction();
  const at = sourcePath(value);
  if (!at) return <span className={className}>{value}</span>;
  return (
    <button
      type="button"
      className={cn("text-left underline decoration-mute/60 underline-offset-2 hover:text-act hover:decoration-act", className)}
      title={`Open ${at.path}${at.line ? ` at line ${at.line}` : ""} in the editor`}
      onClick={(e) => {
        e.stopPropagation();
        void run({ label: "Open", kind: "change", cmd: "inspect.open", args: at.line ? { path: at.path, line: at.line } : { path: at.path } });
      }}
    >
      {value}
    </button>
  );
}
