import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { DataTable, Tag, fmt, useRunAction, type Column } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Chips, openInEditor, useSettled } from "./shared";
import type { TimelineEntry, TimelinePage } from "./types";

export const PAGE = 50;
export const ROLES = ["", "You", "Agent", "Tool"] as const;
export type Role = (typeof ROLES)[number];

/** How a timeline is narrowed. Lives in the address, so a narrowed timeline can be linked and Back works. */
export interface Narrow {
  role: Role;
  q: string;
  /** An ISO span, `from` inclusive and `to` exclusive: the hour or day behind a bar of the activity chart. */
  from: string;
  to: string;
  /** One tool's calls, by its exact name: the drill from a row of the record's tool table. */
  tool: string;
  offset: number;
}

const isRole = (v: string | null): v is Role => (ROLES as readonly string[]).includes(v ?? "");

/** The narrowing in the address, and a way to change part of it. Changing anything but the page starts at the first page. */
export function useNarrow(): [Narrow, (next: Partial<Narrow>) => void] {
  const [params, setParams] = useSearchParams();
  const narrow: Narrow = {
    role: isRole(params.get("role")) ? (params.get("role") as Role) : "",
    q: params.get("q") ?? "",
    from: params.get("from") ?? "",
    to: params.get("to") ?? "",
    tool: params.get("tool") ?? "",
    offset: Math.max(0, Number(params.get("offset")) || 0),
  };
  const set = (next: Partial<Narrow>) => {
    const p = new URLSearchParams(params);
    const put = (key: string, value: string | number | undefined) => {
      if (value === undefined) return;
      if (value === "" || value === 0) p.delete(key);
      else p.set(key, String(value));
    };
    put("role", next.role);
    put("q", next.q);
    put("from", next.from);
    put("to", next.to);
    put("tool", next.tool);
    if (next.offset === undefined && (next.role !== undefined || next.q !== undefined || next.from !== undefined || next.to !== undefined || next.tool !== undefined)) p.delete("offset");
    else put("offset", next.offset);
    setParams(p, { replace: true });
  };
  return [narrow, set];
}

/** The arguments a timeline narrowing adds to `sessions.get` or `sessions.agent`. */
export function narrowArgs(n: Narrow) {
  return { offset: n.offset, limit: PAGE, role: n.role, q: n.q, from: n.from, to: n.to, tool: n.tool };
}

/** The time span behind a bar of the activity chart: that hour, or that local day. */
export function spanOf(unit: "hour" | "day", row: Record<string, unknown>): { from: string; to: string } | undefined {
  if (unit === "hour" && typeof row.from === "string") {
    const f = new Date(row.from);
    if (Number.isNaN(f.getTime())) return undefined;
    return { from: f.toISOString(), to: new Date(f.getTime() + 3_600_000).toISOString() };
  }
  if (typeof row.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.day)) {
    const [y, m, d] = row.day.split("-").map(Number);
    const f = new Date(y, m - 1, d);
    return { from: f.toISOString(), to: new Date(y, m - 1, d + 1).toISOString() };
  }
  return undefined;
}

/** "the 16:00 hour on 23 Dec" or "23 Dec" for the span a chip names. */
export function spanLabel(from: string, to: string): string {
  const a = new Date(from).getTime();
  const b = new Date(to).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return `${from} to ${to}`;
  // A timeline row of the sessions.sessionTimeline dataset sends a span of one millisecond: that moment.
  if (b - a < 60_000) return `the moment ${fmt.dateTime(from)}`;
  if (b - a <= 3_600_000) return `the hour from ${fmt.dateTime(from)}`;
  return fmt.day(from);
}

/** The line of the transcript an entry was read from: the number, which opens the file there (`inspect.open`). */
function LineLink({ file, line }: { file: string; line: number }) {
  const run = useRunAction();
  const opens = `Open ${file} at line ${line}`;
  return (
    <button
      type="button"
      className="font-mono text-xs text-mute underline decoration-mute/40 underline-offset-2 hover:text-act hover:decoration-act"
      title={opens}
      // The number first, so a screen reader hears what the cell says before where it leads.
      aria-label={`${line}. ${opens}`}
      onClick={(e) => {
        e.stopPropagation();
        void run(openInEditor(file, line));
      }}
    >
      {line}
    </button>
  );
}

const columns = (file: string): Column<TimelineEntry>[] => [
  { key: "n", header: "#", value: (e) => e.n, align: "right", plain: true },
  { key: "time", header: "When", value: (e) => e.time, cell: (e) => fmt.dateTime(e.time), plain: true },
  { key: "role", header: "Who", value: (e) => e.role, plain: true, cell: (e) => <Tag tone={e.role === "You" ? "act" : "none"}>{e.role}</Tag> },
  { key: "text", header: "What", value: (e) => e.text, plain: true, cell: (e) => <span className={cn(e.role === "Tool" && "font-mono text-xs")}>{e.text}</span> },
  // The transcript line it came from: click opens the file there.
  { key: "line", header: "Line", value: (e) => e.line, align: "right", plain: true, cell: (e) => (e.line && file ? <LineLink file={file} line={e.line} /> : null) },
];

/** The ruled block under the timeline's title: who, find, the span, the rows and the pager. */
export function Timeline({ t, file, narrow, set }: { t: TimelinePage; file: string; narrow: Narrow; set: (next: Partial<Narrow>) => void }) {
  // Typing is kept here and sent to the address once it settles, so every key does not ask the core.
  const [find, setFind] = useState(narrow.q);
  const settled = useSettled(find);
  useEffect(() => {
    if (settled !== narrow.q) set({ q: settled });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled]);
  useEffect(() => {
    if (narrow.q !== settled && narrow.q !== find) setFind(narrow.q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [narrow.q]);
  const narrowed = !!(narrow.role || narrow.q || narrow.from || narrow.tool);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-hair px-4 py-1.5 text-xs text-mute">
        <span>{t.total === t.all ? `${t.all} entries, newest first` : `${t.total} of ${t.all} entries`}</span>
        <Chips label="Who" value={narrow.role} options={ROLES.map((r) => ({ value: r, label: r || "All" }))} onChange={(role) => set({ role })} />
        <Input aria-label="Find in the timeline" placeholder="Find" className="h-6 w-36 px-1.5 text-xs" value={find} onChange={(e) => setFind(e.target.value)} />
        {narrow.from && narrow.to ? (
          <Button size="xs" variant="outline" onClick={() => set({ from: "", to: "" })} aria-label={`Only ${spanLabel(narrow.from, narrow.to)}. Show every time`}>
            {spanLabel(narrow.from, narrow.to)} ×
          </Button>
        ) : null}
        {narrow.tool ? (
          <Button size="xs" variant="outline" onClick={() => set({ tool: "" })} aria-label={`Only ${narrow.tool} calls. Show every entry`}>
            Only {narrow.tool} calls ×
          </Button>
        ) : null}
      </div>
      <DataTable id="session.timeline"
        rows={t.entries}
        columns={columns(file)}
        rowKey={(e) => String(e.n)}
        searchable={false}
        empty={{ title: narrowed ? "Nothing in the timeline matches" : "The timeline is empty", body: narrowed ? "Widen the filters above to see more." : undefined }}
      />
      {t.total > PAGE ? (
        <div className="flex items-center gap-2 px-4 py-1.5 text-xs text-mute">
          {t.total ? `${narrow.offset + 1} to ${Math.min(narrow.offset + PAGE, t.total)} of ${t.total}` : null}
          <Button size="xs" variant="outline" disabled={narrow.offset === 0} onClick={() => set({ offset: Math.max(0, narrow.offset - PAGE) })}>
            Newer
          </Button>
          <Button size="xs" variant="outline" disabled={narrow.offset + PAGE >= t.total} onClick={() => set({ offset: narrow.offset + PAGE })}>
            Older
          </Button>
        </div>
      ) : null}
    </>
  );
}
