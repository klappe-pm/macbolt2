import type { ReactNode } from "react";
import { Status, Tag, fmt, useRunAction, type ActionDef, type Column, type Tone } from "@/components/bolt";
import type { Commit, ProjectRow } from "./types";

export const projectTo = (project: string) => `/components/projects/${fmt.enc(project)}`;
export const partTo = (id: string) => `/components/parts/${fmt.enc(id)}`;
export const releaseTo = (version: string) => `/components/releases/${fmt.enc(version)}`;

export function syncAction(p: Pick<ProjectRow, "project">, primary = false): ActionDef {
  return { label: "Sync", kind: "change", cmd: "ds.sync", args: { id: p.project }, project: p.project, tone: primary ? "primary" : "plain" };
}

export function checkAction(p: Pick<ProjectRow, "project">): ActionDef {
  return { label: "Check", kind: "change", cmd: "ds.check", args: { id: p.project }, project: p.project };
}

/** Lets MacBolt run this project's own ds from now on. The core asks first, once per project. */
export function allowAction(p: Pick<ProjectRow, "project">): ActionDef {
  return { label: "Allow ds", kind: "change", cmd: "ds.allow", args: { id: p.project }, project: p.project, tone: "primary" };
}

/** Takes Allow ds back: MacBolt stops running this project's ds until it is allowed again. */
export function disallowAction(p: Pick<ProjectRow, "project">): ActionDef {
  return { label: "Stop allowing ds", kind: "change", cmd: "ds.allow", args: { id: p.project, on: false }, project: p.project, tone: "plain" };
}

export function upgradeAction(p: Pick<ProjectRow, "project">, version: string, primary = true): ActionDef {
  return {
    label: `Upgrade to ${version}`,
    kind: "change",
    cmd: "ds.upgrade",
    args: { id: p.project, version },
    project: p.project,
    tone: primary ? "primary" : "plain",
  };
}

export function openDesignAction(p: Pick<ProjectRow, "project">, label = "Open DESIGN.md"): ActionDef {
  return { label, kind: "launch", cmd: "ds.openDesign", args: { id: p.project }, project: p.project };
}

/** Opens a terminal in the project and runs the adoption command the core builds. Destructive: it changes package.json. */
export function adoptAction(p: Pick<ProjectRow, "project">): ActionDef {
  return { label: "Adopt in a terminal", kind: "launch", cmd: "ds.adopt", args: { id: p.project }, project: p.project, tone: "primary" };
}

/** Opens one file of the project in the editor, at a line when there is one. */
export function openFileAction(p: Pick<ProjectRow, "project">, file: string, line?: number, label = "Open file"): ActionDef {
  return { label, kind: "launch", cmd: "ds.openFile", args: { id: p.project, file, ...(line ? { line } : {}) }, project: p.project };
}

/** The row's one next action, from what the core suggests. */
export function suggestedAction(p: ProjectRow): ActionDef | null {
  const s = p.suggested;
  if (!s) return null;
  switch (s.kind) {
    case "upgrade":
      return upgradeAction(p, s.version ?? p.latest ?? "");
    case "sync":
      return syncAction(p, true);
    case "design":
      return { ...openDesignAction(p, s.label), tone: "primary" };
    case "allow":
      return allowAction(p);
    case "adopt":
      return adoptAction(p);
    default:
      return { label: s.label, kind: "nav", to: s.kind === "lint" ? `${projectTo(p.project)}/lint` : projectTo(p.project) };
  }
}

/** Amber when it has drifted (behind or stale), red when DESIGN.md has errors. */
export function rowTone(p: ProjectRow): Tone | undefined {
  if (!p.adopted) return undefined;
  if (p.check === "errors") return "stop";
  if ((p.behind ?? 0) > 0 || p.stale) return "warn";
  return undefined;
}

export function CheckState({ row }: { row: Pick<ProjectRow, "adopted" | "check"> }) {
  if (!row.adopted) return <span className="text-mute/60">–</span>;
  if (row.check === "current") return <Status tone="go">Current</Status>;
  if (row.check === "stale") return <Status tone="warn">Stale</Status>;
  if (row.check === "errors") return <Status tone="stop">Errors</Status>;
  return <Status>Not checked</Status>;
}

export function AdoptedTag({ state }: { state: ProjectRow["state"] }) {
  if (state === "adopted") return <Tag tone="go">Yes</Tag>;
  if (state === "partial") return <Tag tone="warn">DESIGN.md only</Tag>;
  return <span className="text-mute">No</span>;
}


/** The day an ISO time falls on where it was written: the same day `git log --date=short` would give. */
export const dayOf = (iso: string) => iso.slice(0, 10);

/** Columns for a table of commits: plain facts, so no Suggested column. */
export const commitColumns: Column<Commit>[] = [
  { key: "hash", header: "Commit", value: (c) => c.hash, mono: true },
  { key: "subject", header: "Subject", value: (c) => c.subject },
  { key: "date", header: "When", value: (c) => c.date, cell: (c) => <span className="whitespace-nowrap">{fmt.dateTime(c.date)}</span> },
];

/** A small ruled table for token lists: one value per cell, no sorting, scrolls sideways. */
export function Ruled({ label, head: allHead, rows: allRows, dropBlank }: { label: string; head: string[]; rows: { key: string; cells: ReactNode[] }[]; dropBlank?: boolean }) {
  // A column that is blank on every row says nothing, so it is left out.
  const keep = allHead.map((_, i) => !dropBlank || allRows.some((r) => r.cells[i] != null && r.cells[i] !== ""));
  const head = allHead.filter((_, i) => keep[i]);
  const rows = allRows.map((r) => ({ key: r.key, cells: r.cells.filter((_, i) => keep[i]) }));
  return (
    <div className="overflow-x-auto border-b border-hair">
      <table className="w-max min-w-full border-collapse" aria-label={label}>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th
                key={h}
                scope="col"
                className={`border-b border-rule bg-tint px-2.5 py-1 text-left text-[10px] font-bold tracking-[0.08em] whitespace-nowrap uppercase ${i === 0 ? "pl-4" : ""}`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-hair">
              {r.cells.map((c, i) => (
                <td key={i} className={`px-2.5 py-1 align-middle whitespace-nowrap ${i === 0 ? "pl-4" : ""}`}>
                  {c == null || c === "" ? <span className="text-mute/60">–</span> : c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A filled rectangle in the token's own colour. The value comes from the project's spec, never from this code. */
export function Swatch({ value, name }: { value: string | null | undefined; name: string }) {
  if (!value) return <span className="text-mute/60">–</span>;
  return <span role="img" aria-label={`${name}: ${value}`} className="inline-block h-4 w-10 rounded-sm border border-hair align-middle" style={{ background: value }} />;
}
