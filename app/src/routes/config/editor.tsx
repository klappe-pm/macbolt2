import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Bars, CodeEditor, DataTable, Empty, Mono, Tag, useRunAction, fmt, type ActionDef, type Column } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { HistoryNote, Section, useFilter } from "./shared";
import type { EditBlock, History } from "./types";

/** A version of the file: its text as read from disk and the tag the core gave it. */
interface Loaded {
  text: string;
  etag: string | null;
}

interface Draft {
  /** The file this draft belongs to; a different path starts over. */
  path: string;
  /** The version the draft was built on. The save sends its etag. */
  base: Loaded;
  draft: string;
  /** A newer version the query brought while the draft had edits, not adopted yet. */
  newer: Loaded | null;
  /** The person chose to keep the draft over `newer`: the next save uses `force`. */
  keepMine: boolean;
}

// An unsaved draft is kept in sessionStorage while the person is on another screen, and restored
// when the editor opens the same file again. (The router here has no navigation blocker.)
const DRAFT_KEY = "macbolt.draft:";
interface Stored {
  text: string;
  base: string;
  etag: string | null;
}
function readStored(path: string): Stored | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY + path);
    return raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    return null;
  }
}
function writeStored(path: string, stored: Stored | null) {
  try {
    if (stored) sessionStorage.setItem(DRAFT_KEY + path, JSON.stringify(stored));
    else sessionStorage.removeItem(DRAFT_KEY + path);
  } catch {
    // Storage may be full or off; the draft then lives only in this screen.
  }
}

/** The state for a file as it is first shown, restoring a draft left behind when one is stored. */
function start(path: string, loaded: Loaded): Draft {
  const stored = readStored(path);
  if (!stored || stored.text === loaded.text) {
    if (stored) writeStored(path, null);
    return { path, base: loaded, draft: loaded.text, newer: null, keepMine: false };
  }
  if (stored.base === loaded.text) return { path, base: loaded, draft: stored.text, newer: null, keepMine: false };
  // The file changed on disk while the draft was away.
  return { path, base: { text: stored.base, etag: stored.etag }, draft: stored.text, newer: loaded, keepMine: false };
}

/**
 * Edits one file and saves it with a `change` action. The core previews the write (it overwrites a file,
 * so the person confirms it) before anything is saved.
 *
 * The draft is kept apart from the query: when the query brings new text and the draft has no edits it
 * takes the new text; when it has edits, they stay and a bar says the file changed on disk. The save
 * sends the etag of the version it was built on, so the core refuses to write over a newer file unless
 * the person chose "Keep mine", which saves with `force` after the usual confirm.
 */
export function SourceEditor({ edit, save, title = "Edit source", note }: { edit: EditBlock; save: (text: string) => ActionDef; title?: string; note?: string }) {
  const path = edit.path ?? edit.rel ?? "";
  const loadedText = edit.text ?? "";
  const loadedEtag = edit.etag ?? null;
  const run = useRunAction();
  const queryClient = useQueryClient();
  const [s, setS] = useState<Draft>(() => start(path, { text: loadedText, etag: loadedEtag }));

  // The query's text changed under the draft (a refetch, or a different file).
  useEffect(() => {
    setS((cur) => {
      if (cur.path !== path) return start(path, { text: loadedText, etag: loadedEtag });
      if (loadedText === cur.base.text) return cur.base.etag === loadedEtag ? cur : { ...cur, base: { text: loadedText, etag: loadedEtag } };
      // Same as the version already seen and kept: nothing new.
      if (cur.newer && cur.newer.text === loadedText) return cur.newer.etag === loadedEtag ? cur : { ...cur, newer: { text: loadedText, etag: loadedEtag } };
      if (cur.draft === cur.base.text) return { ...cur, base: { text: loadedText, etag: loadedEtag }, draft: loadedText, newer: null, keepMine: false };
      return { ...cur, newer: { text: loadedText, etag: loadedEtag }, keepMine: false };
    });
  }, [path, loadedText, loadedEtag]);

  const dirty = s.draft !== s.base.text;
  const conflict = s.newer != null && !s.keepMine;

  // Keep the draft for when the person comes back; drop it once it matches the file.
  useEffect(() => {
    if (!path) return;
    writeStored(path, dirty ? { text: s.draft, base: s.base.text, etag: s.base.etag } : null);
  }, [path, dirty, s.draft, s.base.text, s.base.etag]);

  const adopt = (loaded: Loaded) => setS((cur) => ({ ...cur, base: loaded, draft: loaded.text, newer: null, keepMine: false }));
  const reload = () => adopt(s.newer ?? s.base);
  const keepMine = () => setS((cur) => ({ ...cur, keepMine: true }));

  const def = save(s.draft);
  const action: ActionDef = !edit.editable
    ? { ...def, disabled: true, reason: edit.reason ?? "This file cannot be edited here" }
    : {
        ...def,
        tone: def.tone ?? "primary",
        args: { ...def.args, ...(s.base.etag ? { etag: s.base.etag } : {}), ...(s.keepMine ? { force: true } : {}) },
        disabled: !dirty || conflict,
        reason: !dirty ? "No changes to save" : conflict ? "The file changed on disk. Reload it, or keep yours, first." : undefined,
      };

  const onSave = async () => {
    const result = await run(action);
    if (result?.done && result.ok !== false && !result.dryRun) {
      const etag = typeof result.etag === "string" ? result.etag : null;
      setS((cur) => ({ ...cur, base: { text: cur.draft, etag }, newer: null, keepMine: false }));
      if (path) writeStored(path, null);
    } else if (!result) {
      // Cancelled, or refused (for one, because the file changed on disk): read the file again so
      // the editor can show what is there now. The draft stays.
      void queryClient.invalidateQueries({ queryKey: ["config"] });
    }
  };

  const saveButton = (
    <Button
      size="xs"
      disabled={action.disabled}
      className={cn("border font-semibold", action.tone === "primary" ? "bg-act text-act-on hover:bg-act/85 border-act" : "bg-background text-foreground border-rule/40 hover:bg-tint")}
      onClick={() => void onSave()}
    >
      {action.label}
    </Button>
  );

  return (
    <Section
      title={title}
      note={
        <>
          {edit.path ? <Mono>{edit.path}</Mono> : null}
          {dirty ? <Tag tone="warn">Unsaved</Tag> : null}
          {dirty ? (
            <Button size="xs" variant="ghost" onClick={reload}>
              Discard edits
            </Button>
          ) : null}
          {action.disabled && action.reason ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={0}>{saveButton}</span>
              </TooltipTrigger>
              <TooltipContent>{action.reason}</TooltipContent>
            </Tooltip>
          ) : (
            saveButton
          )}
        </>
      }
    >
      {edit.text == null ? (
        <Empty title="Nothing to edit here" body={edit.reason ?? "The file has no text MacBolt can show."} />
      ) : (
        <>
          {!edit.editable && edit.reason ? <p className="border-b border-hair bg-warn-soft/60 px-4 py-1 text-xs">{edit.reason}</p> : null}
          {note ? <p className="border-b border-hair px-4 py-1 text-xs text-mute">{note}</p> : null}
          {conflict ? (
            <div role="status" className="flex flex-wrap items-center gap-3 border-b border-hair bg-warn-soft/70 px-4 py-1.5 text-xs">
              <span className="font-semibold">Changed on disk</span>
              <span className="text-mute">The file was changed since you opened it. Reload to see the new text, or keep yours and save over it.</span>
              <span className="flex-1" />
              <Button size="xs" variant="outline" onClick={reload}>
                Reload
              </Button>
              <Button size="xs" variant="outline" onClick={keepMine}>
                Keep mine
              </Button>
            </div>
          ) : s.keepMine && dirty ? (
            <p className="border-b border-hair px-4 py-1 text-xs text-mute">The file changed on disk. Saving replaces the newer copy with your edits, after you confirm.</p>
          ) : null}
          <CodeEditor value={s.draft} onChange={(text) => setS((cur) => ({ ...cur, draft: text }))} language={edit.language} readOnly={!edit.editable} height="420px" />
        </>
      )}
    </Section>
  );
}

type Commit = History["recent"][number];
const commitColumns: Column<Commit>[] = [
  { key: "subject", header: "Change", value: (c) => c.subject },
  { key: "at", header: "When", value: (c) => c.at, cell: (c) => fmt.dateTime(c.at) },
  { key: "author", header: "By", value: (c) => c.author },
  { key: "hash", header: "Commit", value: (c) => c.hash, mono: true },
];

const localDay = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * When it changed: commits by day, then the newest commits. A bar narrows the commits to its day (`?day=`).
 * A commit has no record of its own here, so the rows are plain; the hash is there to look up.
 */
export function HistorySection({ history, of }: { history: History; of: string }) {
  const [day, setDay] = useFilter("day");
  // The core counts each bar by the local day, so a bar's rows are the commits made on that local day.
  const rows = day ? history.recent.filter((c) => localDay(c.at) === day) : history.recent;
  return (
    <Section
      title="History"
      note={
        <>
          <HistoryNote total={history.total} first={history.first} last={history.last} />
          {day ? (
            <Button size="xs" variant="outline" onClick={() => setDay(null)}>
              Show every day
            </Button>
          ) : null}
        </>
      }
    >
      {history.total === 0 ? (
        <Empty title="No recorded changes" body={`Git has no commits for ${of}. It may be new, or kept outside a repository.`} />
      ) : (
        <>
          <Bars data={history.byDay} series={[{ key: "commits", label: "Commits" }]} height={160} onPick={(row) => setDay(String(row.day))} />
          <DataTable id="config.editor.commits"
            rows={rows}
            columns={commitColumns}
            rowKey={(c) => c.hash}
            searchable={false}
            empty={{ title: day ? `No commit on ${day} among the ${history.recent.length} newest` : "No commits" }}
          />
        </>
      )}
    </Section>
  );
}
