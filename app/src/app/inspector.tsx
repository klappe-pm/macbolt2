import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/utils";
import { boltctlLine, call, useCallLog, type CallRecord } from "@/lib/api";
import { useRunAction } from "@/lib/actions";
import { inspectMatches, useUi } from "@/lib/store";
import { CodeEditor } from "@/components/bolt/editor";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

/** Answers above this many characters are cut when drawn; the record keeps the whole. */
const CLIP = 200 * 1024;

/**
 * Screens whose commands live under another name than their first path segment. This is the fallback for calls made
 * before the call log knew its screen, and for answers a screen took from the cache without asking again; every call
 * sent while a screen is open is matched by its path first (`belongs`).
 *
 * Today and Yesterday read `overview.*` and start or resume sessions (`sessions.*`); Inbox and Activity read
 * `overview.*`; Containers and Jobs read `running.*`; the Components screens read `ds.*`; Agents also reads `hooks.*`;
 * Dependencies reads `deps.*` and the design system's state (`ds.status`). A view (`/views/:id`) reads whatever its
 * panels show, which only the path can tell.
 */
const SCREEN_DOMAINS: Record<string, string[]> = {
  today: ["overview", "sessions"],
  yesterday: ["overview", "sessions"],
  inbox: ["overview"],
  activity: ["overview"],
  containers: ["running"],
  jobs: ["running"],
  components: ["ds"],
  agents: ["hooks"],
  dependencies: ["deps", "ds"],
};

/**
 * What the window itself reads on every screen: the bell, the sidebar numbers, the workspace list, the palette's
 * search and the context picker's lists. They are not the screen's, so the path alone does not claim them; a screen
 * of their own domain still does.
 */
const WINDOW_CALLS = new Set(["overview.notifications", "overview.counts", "overview.search", "workspaces.list", "projects.list", "spaces.list"]);
/**
 * Of those, the ones no panel can show. A view's panel may read the notices, the workspaces or the project and space
 * lists, so on a view only these are left out.
 */
const WINDOW_ONLY = new Set(["overview.counts", "overview.search"]);

/** A route, decoded where it can be, so a project's screen matches whether its folder is written encoded (`%2F`) or not. */
function samePath(a: string, b: string): boolean {
  const decode = (p: string) => {
    try {
      return decodeURIComponent(p).replace(/\/+$/, "");
    } catch {
      return p.replace(/\/+$/, "");
    }
  };
  return decode(a) === decode(b);
}

export interface Screen {
  /** The command domains this screen reads: its first path segment and any it is known to use instead. */
  domains: string[];
  /** The id the screen shows: its last path segment, decoded, when there is more than one. */
  id?: string;
}

/** What the current screen is about: the command domains it reads and the id it shows, if any. */
export function screenOf(pathname: string): Screen {
  const parts = pathname.split("/").filter(Boolean);
  const first = parts[0] ?? "";
  const domains = first ? [first, ...(SCREEN_DOMAINS[first] ?? [])] : [];
  const last = parts.length > 1 ? parts[parts.length - 1] : undefined;
  let id: string | undefined;
  if (last) {
    try {
      id = decodeURIComponent(last);
    } catch {
      id = last;
    }
  }
  return { domains, id };
}

/** True when a value in the arguments is the id, or a path under it. */
function names(value: unknown, id: string): boolean {
  if (typeof value === "string") return value === id || (id.startsWith("/") && value.startsWith(id + "/"));
  if (typeof value === "number") return String(value) === id;
  if (Array.isArray(value)) return value.some((v) => names(v, id));
  if (typeof value === "object" && value !== null) return Object.values(value).some((v) => names(v, id));
  return false;
}

/**
 * True when a recorded call belongs to the screen: it was sent while this screen was open (and is not one the window
 * makes everywhere), or its command's domain is one of the screen's, or its arguments name the screen's id.
 */
export function belongs(r: CallRecord, screen: Screen, pathname?: string): boolean {
  const windowCalls = pathname?.startsWith("/views/") ? WINDOW_ONLY : WINDOW_CALLS;
  if (pathname && r.path && !windowCalls.has(r.cmd) && samePath(r.path, pathname)) return true;
  if (screen.domains.includes(r.cmd.split(".")[0])) return true;
  if (screen.id && screen.id.length >= 2) return names(r.args ?? {}, screen.id);
  return false;
}

const timeOf = (ms: number) =>
  new Date(ms).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

/** JSON for the editor, clipped when very large. */
function asJson(value: unknown): { text: string; clipped: boolean } {
  let text: string;
  try {
    text = JSON.stringify(value ?? null, null, 2) ?? "null";
  } catch {
    text = String(value);
  }
  if (text.length > CLIP) return { text: text.slice(0, CLIP), clipped: true };
  return { text, clipped: false };
}

function CopyLine({ line }: { line: string }) {
  const [copied, setCopied] = useState(false);
  const pre = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(line);
      setCopied(true);
    } catch {
      // No clipboard here: select the text so Command-C takes it.
      const el = pre.current;
      const sel = window.getSelection();
      if (el && sel) {
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  };
  return (
    <div className="flex items-start gap-2 px-4 py-1.5">
      <code ref={pre} className="min-w-0 flex-1 font-mono text-xs break-all whitespace-pre-wrap select-all">
        {line}
      </code>
      <button
        className="flex h-6 shrink-0 items-center gap-1 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint"
        onClick={() => void copy()}
        aria-label="Copy the boltctl line"
      >
        {copied ? <Check className="size-3" aria-hidden /> : <Copy className="size-3" aria-hidden />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className="border-b-2 border-rule px-4 pt-3 pb-1 text-[11px] font-extrabold tracking-[0.1em] uppercase">{title}</div>
      {children}
    </div>
  );
}

/** True when the record is the confirmed half of a change: replaying it as recorded would skip the preview and the dialog. */
export function wasConfirmed(record: CallRecord): boolean {
  return record.args?.confirm === true;
}

type Again = "idle" | "running" | "done" | "refused" | "notRun" | "failed";

const AGAIN_COPY: Record<Exclude<Again, "idle">, string> = {
  running: "Running…",
  done: "Ran again. The new call is at the top of the list and the screen has been refreshed.",
  refused: "It ran and the core said no. The newest call in the list says why.",
  notRun: "Not run. If you cancelled, only the preview was sent and nothing changed; otherwise the newest call in the list says why.",
  failed: "It did not run. The newest call in the list says why.",
};

function CallDetail({ record }: { record: CallRecord }) {
  const queryClient = useQueryClient();
  const run = useRunAction();
  const [again, setAgain] = useState<Again>("idle");
  const args = useMemo(() => asJson(record.args), [record.args]);
  const answer = useMemo(() => asJson(record.ok ? record.answer : { error: record.error }), [record]);
  const confirmed = wasConfirmed(record);
  const runAgain = async () => {
    setAgain("running");
    try {
      if (confirmed) {
        // A change that was confirmed runs as a change again: the core previews it, and anything destructive asks first.
        const { confirm: _confirm, ...plain } = record.args;
        const result = await run({ label: "Run again", kind: "change", cmd: record.cmd, args: plain });
        // The guard answers nothing when the dialog was cancelled and when the call threw; it has shown a toast for the latter.
        setAgain(result === undefined ? "notRun" : result.ok === false ? "refused" : "done");
      } else {
        await call(record.cmd, record.args);
        setAgain("done");
      }
    } catch {
      setAgain("failed");
    }
    void queryClient.invalidateQueries({ queryKey: [record.cmd.split(".")[0]] });
  };
  return (
    <div className="border-b-2 border-rule bg-tint/40" data-testid="inspector-detail">
      <Block title="From a terminal">
        <CopyLine line={boltctlLine(record.cmd, record.args)} />
      </Block>
      <Block title="Arguments">
        <CodeEditor value={args.text} language="json" readOnly height="auto" />
      </Block>
      <Block title={record.ok ? "Answer" : "Error"}>
        {answer.clipped ? <div className="px-4 py-1 text-xs text-mute">The answer is longer than 200 KB. The first 200 KB are shown.</div> : null}
        <CodeEditor value={answer.text} language="json" readOnly height="auto" />
      </Block>
      <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs text-mute">
        <button
          className="h-6 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold text-foreground hover:bg-tint disabled:opacity-50"
          onClick={() => void runAgain()}
          disabled={again === "running"}
        >
          Run again
        </button>
        {again !== "idle"
          ? AGAIN_COPY[again]
          : confirmed
            ? "This was a confirmed change. Running it again previews it first, and asks before anything destructive."
            : "Sends the same command once more and refreshes the screen."}
      </div>
    </div>
  );
}

/** The calls the page has made for this screen, newest first, with the raw JSON and the terminal line for each. */
export function Inspector({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }) {
  const { pathname } = useLocation();
  const log = useCallLog();
  const screen = useMemo(() => screenOf(pathname), [pathname]);
  const [showAll, setShowAll] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const newestFirst = useMemo(() => [...log].reverse(), [log]);
  // A panel's "Inspect this panel" asks for its own command's calls only, until it is let go or the sheet closes.
  const request = useUi((s) => s.inspect);
  const inspectCalls = useUi((s) => s.inspectCalls);
  const asked = useMemo(() => (request ? newestFirst.filter((r) => inspectMatches(r, request)) : []), [newestFirst, request]);
  const mine = useMemo(() => newestFirst.filter((r) => belongs(r, screen, pathname)), [newestFirst, screen, pathname]);
  const all = showAll || mine.length === 0;
  const rows = request ? asked : all ? newestFirst : mine;
  const onOpenChange = (next: boolean) => {
    if (!next && request) inspectCalls(null);
    setOpen(next);
  };
  // A picked row belongs to one screen; forget it when the sheet closes or the screen changes.
  useEffect(() => {
    setPicked(null);
  }, [open, pathname]);
  // However the sheet closes (its own close, the header button, ⌘I), a panel's request is let go with it, so the next
  // open shows the whole screen again.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && useUi.getState().inspect) inspectCalls(null);
    wasOpen.current = open;
  }, [open, inspectCalls]);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="gap-0 overflow-y-auto p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
        onOpenAutoFocus={(e) => {
          // Focus starts on the title, so a keyboard or screen-reader user hears where they are and Tab reaches the rows from the top.
          e.preventDefault();
          title.current?.focus();
        }}
      >
        <div className="border-b-2 border-rule px-4 pt-3 pb-2 pr-12">
          <SheetTitle ref={title} tabIndex={-1} className="text-[17px] font-extrabold outline-none">
            Inspector
          </SheetTitle>
          <SheetDescription className="text-xs text-mute">
            What was asked of the core while this screen was open, and earlier calls of its kind, newest first. Pick a call to see its arguments, its answer and the line that runs it from a terminal.
          </SheetDescription>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hair px-4 py-1.5 text-xs">
          <span className="text-mute">Screen</span>
          <span className="font-mono">{pathname}</span>
          {request ? (
            <span className="ml-auto flex items-center gap-2 text-mute" data-testid="inspect-request">
              <span>
                Only the calls of {request.label} ({asked.length}).
              </span>
              <button className="text-foreground underline" onClick={() => inspectCalls(null)}>
                Show the whole screen
              </button>
            </span>
          ) : null}
          <span className={cn("ml-auto flex items-center gap-2 text-mute", request && "hidden")}>
            {mine.length === 0 && log.length > 0 ? <span>No calls for this screen yet; all {log.length} shown.</span> : null}
            {mine.length > 0 ? (
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
                Show all {log.length}
              </label>
            ) : null}
          </span>
        </div>
        {rows.length === 0 ? (
          <div className="px-4 py-3 text-mute">
            {request ? `No call of ${request.label} has been recorded yet. It appears here when the panel next reads from the core.` : "No calls recorded yet. Calls appear here as screens read from the core."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left" aria-label="Recent calls">
              <thead>
                <tr className="border-b border-rule bg-tint text-[10px] font-bold tracking-[0.08em] text-mute uppercase">
                  <th className="px-4 py-1 font-bold">Command</th>
                  <th className="px-2 py-1 text-right font-bold">Took (ms)</th>
                  <th className="px-2 py-1 font-bold">At</th>
                  <th className="px-4 py-1 font-bold">Result</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const isPicked = picked === r.seq;
                  const detailId = `inspector-detail-${r.seq}`;
                  // One keyed fragment per call: the rows must keep their identity when a newer call lands on top.
                  return (
                    <Fragment key={r.seq}>
                      <tr className={cn("border-b border-hair", isPicked && "bg-act-soft/60", !r.ok && "bg-stop-soft/70")} data-picked={isPicked || undefined}>
                        <td className="p-0 font-mono text-xs font-semibold">
                          {/* The one control of the row: it opens and closes the call's detail, and says so to assistive technology. */}
                          <button
                            className="block w-full px-4 py-1 text-left hover:bg-act-soft"
                            aria-expanded={isPicked}
                            aria-controls={isPicked ? detailId : undefined}
                            onClick={() => setPicked(isPicked ? null : r.seq)}
                          >
                            {r.cmd}
                          </button>
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">{r.ms}</td>
                        <td className="px-2 py-1 whitespace-nowrap tabular-nums">{timeOf(r.at)}</td>
                        <td className={cn("px-4 py-1 font-semibold", r.ok ? "text-go" : "text-stop")}>{r.ok ? "ok" : "error"}</td>
                      </tr>
                      {isPicked ? (
                        <tr id={detailId}>
                          <td colSpan={4} className="p-0">
                            <CallDetail record={r} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
