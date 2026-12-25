import { rowsAt, type Dataset } from "@/lib/datasets";
import { reportTo, sourceTone, sourceTo } from "./parts";
import type { ReportRow, ReportSource } from "./types";

/**
 * The reports a panel can show: every report file on this Mac (`reports.list` → `reports`) and, from the same
 * answer, one row per kind of report saying whether its writer is in place (`sources`).
 */
const define = <T,>(d: Dataset<T>): Dataset => d as unknown as Dataset;

export const datasets: Dataset[] = [
  define<ReportRow>({
    id: "reports.files",
    domain: "reports",
    title: "Reports",
    about: "A dated report file on this Mac: a command's saved output, a drift report, a hook's log or a hand-written document.",
    cmd: "reports.list",
    rows: rowsAt<ReportRow>("reports"),
    rowKey: (r) => r.id,
    fields: [
      { key: "title", label: "Title", kind: "text" },
      { key: "kind", label: "Kind", kind: "enum", groupable: true },
      { key: "projectName", label: "Project", kind: "text", groupable: true },
      { key: "when", label: "When", kind: "date" },
      { key: "size", label: "Size", kind: "bytes", numeric: true },
      { key: "producer", label: "Producer", kind: "text", groupable: true },
      { key: "format", label: "Format", kind: "enum", groupable: true, secondary: true },
      { key: "path", label: "Path", kind: "path", mono: true, secondary: true },
      { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
    ],
    nameField: "title",
    projectField: "project",
    dateField: "when",
    detailTo: reportTo,
    listTo: "/reports",
  }),
  define<ReportSource>({
    id: "reports.sources",
    domain: "reports",
    title: "Report sources",
    about: "A kind of report, where it is read from, what writes it, how many files there are, and what to do when there are none.",
    cmd: "reports.list",
    rows: rowsAt<ReportSource>("sources"),
    rowKey: (s) => s.kind,
    fields: [
      { key: "kind", label: "Kind", kind: "text" },
      { key: "state", label: "State", kind: "enum", groupable: true },
      { key: "files", label: "Files", kind: "number", numeric: true },
      { key: "where", label: "Where", kind: "path", mono: true },
      { key: "producer", label: "Producer", kind: "text", groupable: true },
      { key: "fix", label: "Fix", kind: "text" },
      { key: "note", label: "Note", kind: "text", secondary: true },
      { key: "pattern", label: "Pattern", kind: "text", mono: true, secondary: true },
    ],
    nameField: "kind",
    tone: sourceTone,
    detailTo: sourceTo,
    listTo: "/reports?view=sources",
  }),
];
