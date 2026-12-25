import { Mono, useRunAction } from "@/components/bolt";

/** True for a source that is a file or folder on this Mac, as against a command or a sentence. */
export const isPathSource = (source: string | null | undefined): source is string => !!source && (source.startsWith("~/") || source.startsWith("/"));

/** The last part of a path, for a button label. */
export const fileName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/**
 * A FieldTable or table source. A path opens in the editor through `inspect.open`, after the core checks
 * it is under a project, MacBolt's data folder, ~/.claude, ~/.codex or the agent-runtime-config tree.
 * A command or a sentence stays as text: it is the source itself.
 *
 * Opening a file runs nothing anywhere, so it is sent as a `change` (the core previews it; nothing is
 * destructive) rather than a `launch`, which would ask which context a registry file should "run in".
 */
export function SourceLink({ source }: { source: string | null | undefined }) {
  const run = useRunAction();
  if (!source) return null;
  if (!isPathSource(source)) return <>{source}</>;
  return (
    <button
      type="button"
      className="cursor-pointer text-left font-mono text-xs break-all underline decoration-mute/60 underline-offset-2 hover:text-act hover:decoration-act"
      title={`Open ${fileName(source)} in the editor`}
      onClick={(e) => {
        e.stopPropagation();
        void run({ label: `Open ${fileName(source)}`, kind: "change", cmd: "inspect.open", args: { path: source }, refresh: [] });
      }}
    >
      <Mono>{source}</Mono>
    </button>
  );
}
