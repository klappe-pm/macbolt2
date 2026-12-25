import type { ReactNode } from "react";
import { Go, Status, fmt, useRunAction, type ActionDef, type Tone } from "@/components/bolt";
import { cn } from "@/lib/utils";
import type { ReportNote, ReportRow, ReportSource, SourceState } from "./types";

/** A report's record. The id is its real path. */
export const reportTo = (r: { id: string }) => `/reports/${fmt.enc(r.id)}`;

/** The Reports tab filtered to one kind. */
export const kindTo = (kind: string) => `/reports?kind=${encodeURIComponent(kind)}`;

/** A source row leads to its files, where an empty kind says why and what to do. */
export const sourceTo = (s: ReportSource) => kindTo(s.kind);

export const projectTo = (project: string) => `/projects/${fmt.enc(project)}`;

/** Opens the file in the editor. The core checks the path is one `reports.list` shows. */
export const openReport = (r: { id: string; title: string }, label = "Open"): ActionDef => ({
  label,
  kind: "change",
  cmd: "reports.open",
  args: { path: r.id },
  subject: r.title,
});

export const revealReport = (r: { id: string; title: string }): ActionDef => ({
  label: "Show in Finder",
  kind: "change",
  cmd: "reports.reveal",
  args: { path: r.id },
  subject: r.title,
});

const STATE: Record<SourceState, { word: string; tone: Tone }> = {
  ok: { word: "Has files", tone: "go" },
  empty: { word: "Empty", tone: "none" },
  "not deployed": { word: "Not deployed", tone: "warn" },
};

export function SourceStatus({ state }: { state: SourceState }) {
  const s = STATE[state] ?? { word: state, tone: "none" as Tone };
  return <Status tone={s.tone}>{s.word}</Status>;
}

export const stateWord = (state: SourceState) => STATE[state]?.word ?? state;

/** Only a writer that is not in place tints its row: it needs setting up. */
export const sourceTone = (s: ReportSource): Tone | undefined => (s.state === "not deployed" ? "warn" : undefined);

/** A writer from the agent-runtime-config tree's `hooks/` folder: a governance hook, delivered by a configuration sync. */
const isGovernanceHook = (s: ReportSource) => s.producer.startsWith("hooks/");

/**
 * The one next step for a kind of report. Files: show them. A governance hook that is not registered: deliver it
 * from Configuration → Hooks. Any other hook that is not in place: MacBolt's own hooks on Agents. Nothing written
 * yet by a command: the command library, where a command is marked as a report.
 */
export function sourceSuggested(s: ReportSource): ActionDef {
  if (s.state === "ok") return { label: "Show files", kind: "nav", to: sourceTo(s), subject: s.kind };
  if (s.state === "not deployed") {
    return isGovernanceHook(s)
      ? { label: "Deliver hook", kind: "nav", to: "/config/hooks", tone: "primary", subject: s.kind }
      : { label: "Install hook", kind: "nav", to: "/agents?view=hooks", tone: "primary", subject: s.kind };
  }
  if (/command library|command marked/i.test(`${s.fix ?? ""} ${s.note ?? ""}`)) return { label: "Open Commands", kind: "nav", to: "/commands", subject: s.kind };
  if (isGovernanceHook(s)) return { label: "Open hooks", kind: "nav", to: "/config/hooks", subject: s.kind };
  return { label: "Show files", kind: "nav", to: sourceTo(s), subject: s.kind };
}

export function ProjectLink({ row }: { row: Pick<ReportRow, "project" | "projectName"> }) {
  if (!row.project) return <span className="text-mute/60">–</span>;
  return <Go to={projectTo(row.project)}>{row.projectName || row.project}</Go>;
}

/**
 * Where a report is, as a link that opens it. Goes through `reports.open` rather than the Inspector's
 * `inspect.open`, because hook logs under ~/.local/state are reports but not a place the Inspector opens.
 */
export function ReportPath({ report, children, className }: { report: { id: string; title: string; path: string }; children?: ReactNode; className?: string }) {
  const run = useRunAction();
  return (
    <button
      type="button"
      className={cn("text-left font-mono text-xs underline decoration-mute/60 underline-offset-2 hover:text-act hover:decoration-act", className)}
      title={`Open ${report.path} in the editor`}
      onClick={(e) => {
        e.stopPropagation();
        void run(openReport(report));
      }}
    >
      {children ?? report.path}
    </button>
  );
}

/**
 * When a report was written. A front matter date is a day, which the core sends as local midnight: show the day
 * alone rather than a midnight no one wrote.
 */
export function whenText(iso: string): string {
  if (/T00:00:00(\.0+)?([+-]\d\d:\d\d|Z)?$/.test(iso)) {
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }
  return fmt.dateTime(iso);
}

/** What the core could not read in full: a folder that is a link, more files than it lists. */
export function Notes({ notes }: { notes: ReportNote[] | undefined }) {
  if (!notes?.length) return null;
  return (
    <ul className="border-b border-hair bg-warn-soft/70 px-4 py-1.5 text-xs text-warn-soft-on" aria-label="Not fully read">
      {notes.map((n, i) => (
        <li key={`${n.source}-${i}`}>
          <span className="font-semibold">{n.source}:</span> {n.problem}
          {n.fix ? <span> {n.fix}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** The text after a leading `---` front matter block, which the side column shows as fields instead. */
export function withoutFrontMatter(text: string): string {
  if (!/^---\r?\n/.test(text)) return text;
  const end = /\r?\n---[ \t]*(\r?\n|$)/.exec(text.slice(3));
  if (!end) return text;
  return text.slice(3 + end.index + end[0].length).replace(/^\s*\n/, "");
}
