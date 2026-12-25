import { useEffect, useState } from "react";
import { ActionButton, Bars, CodeEditor, DataTable, Empty, Mono, fmt, type ActionDef, type Column } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { HistoryNote, Section } from "./shared";
import type { EditBlock, History } from "./types";

/**
 * Edits one file and saves it with a `change` action. The core previews the write (it overwrites a file,
 * so the person confirms it) before anything is saved.
 */
export function SourceEditor({ edit, save, title = "Edit source", note }: { edit: EditBlock; save: (text: string) => ActionDef; title?: string; note?: string }) {
  const original = edit.text ?? "";
  const [text, setText] = useState(original);
  useEffect(() => setText(original), [original, edit.path]);
  const changed = text !== original;
  const action: ActionDef = edit.editable
    ? { ...save(text), disabled: !changed, reason: changed ? undefined : "No changes to save" }
    : { ...save(text), disabled: true, reason: edit.reason ?? "This file cannot be edited here" };
  return (
    <Section
      title={title}
      note={
        <>
          {edit.path ? <Mono>{edit.path}</Mono> : null}
          {changed ? (
            <Button size="xs" variant="ghost" onClick={() => setText(original)}>
              Discard edits
            </Button>
          ) : null}
          <ActionButton action={action} />
        </>
      }
    >
      {edit.text == null ? (
        <Empty title="Nothing to edit here" body={edit.reason ?? "The file has no text MacBolt can show."} />
      ) : (
        <>
          {!edit.editable && edit.reason ? <p className="border-b border-hair bg-warn-soft/60 px-4 py-1 text-xs">{edit.reason}</p> : null}
          {note ? <p className="border-b border-hair px-4 py-1 text-xs text-mute">{note}</p> : null}
          <CodeEditor value={text} onChange={setText} language={edit.language} readOnly={!edit.editable} height="420px" />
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

/** When it changed: commits by day, then the newest commits. `to` is where a commit row leads. */
export function HistorySection({ history, of, to }: { history: History; of: string; to?: string }) {
  return (
    <Section title="History" note={<HistoryNote total={history.total} first={history.first} last={history.last} />}>
      {history.total === 0 ? (
        <Empty title="No recorded changes" body={`Git has no commits for ${of}. It may be new, or kept outside a repository.`} />
      ) : (
        <>
          <Bars data={history.byDay} series={[{ key: "commits", label: "Commits" }]} height={160} />
          <DataTable rows={history.recent} columns={commitColumns} rowKey={(c) => c.hash} rowTo={to ? () => to : undefined} searchable={false} />
        </>
      )}
    </Section>
  );
}
