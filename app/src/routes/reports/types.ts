/**
 * The JSON of `reports.*`, as `crates/bolt-core/src/domains/reports.rs` documents it in its header.
 * `id` is the file's real path: it is what `get`, `open` and `reveal` take and what the record's address
 * carries. `path` is the same file written for people (`~/…`).
 */

export type ReportFormat = "markdown" | "json" | "jsonl" | "text";

export interface ReportRow {
  id: string;
  kind: string;
  title: string;
  project: string | null;
  projectName: string | null;
  /** RFC 3339 with this Mac's offset: the front matter date at local midnight, else the file's modification time. */
  when: string;
  size: number;
  path: string;
  format: ReportFormat;
  producer: string;
  /** The record's address, as the core spells it. */
  to?: string;
}

export type SourceState = "ok" | "empty" | "not deployed";

export interface ReportSource {
  kind: string;
  /** One folder, or the one file a hook writes. `<project>/…` stands for every known project. */
  where: string;
  pattern: string | null;
  also: string | null;
  producer: string;
  files: number;
  state: SourceState;
  /** Why there are no files. Null when the state is ok. */
  note: string | null;
  fix: string | null;
}

export interface ReportNote {
  source: string;
  problem: string;
  fix?: string | null;
}

export interface ReportsList {
  reports: ReportRow[];
  sources: ReportSource[];
  /** Files found before the `kinds` and `days` filters. */
  total: number;
  notes: ReportNote[];
}

export interface ReportDetail {
  id: string;
  path: string;
  kind: string;
  format: ReportFormat;
  title: string;
  project: string | null;
  projectName: string | null;
  when: string;
  size: number;
  producer?: string;
  /** Up to 512 KB of the file, front matter included. */
  text: string;
  truncated: boolean;
  lines: number;
  frontMatter: Record<string, string>;
  /** JSONL only: the last 500 lines, each parsed (a line that is not JSON stays a string). */
  rows?: unknown[];
}
