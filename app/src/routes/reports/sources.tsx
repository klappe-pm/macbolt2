import { ActionButton, DataTable, Go, Mono, Section, type Column } from "@/components/bolt";
import { filled } from "../filled";
import { SourceStatus, sourceSuggested, sourceTo, sourceTone, stateWord } from "./parts";
import type { ReportSource } from "./types";

const columns: Column<ReportSource>[] = [
  { key: "kind", header: "Kind", value: (s) => s.kind, cell: (s) => <Go to={sourceTo(s)}>{s.kind}</Go> },
  { key: "suggested", header: "Suggested", value: (s) => sourceSuggested(s).label, cell: (s) => <ActionButton action={sourceSuggested(s)} />, plain: true },
  { key: "state", header: "State", value: (s) => stateWord(s.state), cell: (s) => <SourceStatus state={s.state} /> },
  { key: "files", header: "Files", value: (s) => s.files, align: "right" },
  // A folder, or `<project>/…` for every project: a place, not a file to open.
  { key: "where", header: "Where", value: (s) => s.where, cell: (s) => <Mono>{s.where}</Mono> },
  { key: "also", header: "Also", value: (s) => s.also, cell: (s) => (s.also ? <Mono>{s.also}</Mono> : null), hideBlank: true },
  { key: "pattern", header: "Files named", value: (s) => s.pattern, mono: true, hideBlank: true },
  { key: "producer", header: "Producer", value: (s) => s.producer },
  { key: "note", header: "Why none", value: (s) => s.note, hideBlank: true },
  { key: "fix", header: "Fix", value: (s) => s.fix, hideBlank: true },
];

/** Every kind of report, whether its writer is in place, and the fix when it is not. */
export function SourcesTable({ sources }: { sources: ReportSource[] }) {
  const missing = sources.filter((s) => s.state === "not deployed").length;
  return (
    <Section title="Where reports come from" note={`${sources.length} kinds${missing ? ` · ${missing} not deployed` : ""}`}>
      <DataTable
        id="report-sources"
        rows={sources}
        columns={filled(sources, columns)}
        rowKey={(s) => s.kind}
        rowTo={sourceTo}
        tone={sourceTone}
        empty={{ title: "No kinds of report are known", body: "The core lists every kind it reads, even with no files. An empty list means it answered without them." }}
      />
    </Section>
  );
}
