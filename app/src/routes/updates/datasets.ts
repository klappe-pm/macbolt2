import type { Dataset } from "@/lib/datasets";
import { LIST, runTo, tone } from "./shared";
import type { RunRow, UpdateRow, UpdatesPlan, UpdatesRuns } from "./types";

/**
 * The component update datasets: the updates the plan finds (a project behind on a shared component) and the run
 * logs of each prepare and publish. A plan row leads to its last run, else to the list.
 */

const DOMAIN = "updates";

/** A dataset over a typed row, as the registry's untyped list wants it. */
const def = <T>(d: Dataset<T>): Dataset => d as unknown as Dataset;

export const pending = def<UpdateRow>({
  id: "updates.pending",
  domain: DOMAIN,
  title: "Pending component updates",
  about: "A project that is behind on a shared component: the version it records, the newer one, the kind of release and how its last check went.",
  cmd: "updates.plan",
  rows: (answer) => (answer as UpdatesPlan | undefined)?.updates ?? [],
  rowKey: (r) => r.id,
  fields: [
    { key: "project", label: "Project", kind: "text", groupable: true },
    { key: "component", label: "Component", kind: "text", groupable: true },
    { key: "from", label: "From", kind: "text", mono: true },
    { key: "to", label: "To", kind: "text", mono: true },
    { key: "kind", label: "Kind", kind: "enum", groupable: true },
    { key: "checks", label: "Checks", kind: "enum", groupable: true },
    { key: "filesChanged", label: "Files changed", kind: "number", numeric: true },
    { key: "breaking", label: "Breaking", kind: "boolean", secondary: true },
    { key: "projectPath", label: "Project folder", kind: "path", mono: true, secondary: true },
  ],
  nameField: "component",
  projectField: "projectPath",
  tone: (r) => (r.kind === "major" ? "warn" : tone(r.checksTone)),
  detailTo: (r) => (r.run ? runTo(r.run) : LIST),
  listTo: LIST,
});

export const runs = def<RunRow>({
  id: "updates.runs",
  domain: DOMAIN,
  title: "Component update runs",
  about: "One prepare or publish of a component update: when it ran, what state it ended in and how many checks passed.",
  cmd: "updates.runs",
  rows: (answer) => (answer as UpdatesRuns | undefined)?.runs ?? [],
  rowKey: (r) => r.id,
  fields: [
    { key: "startedAt", label: "Started", kind: "date" },
    { key: "project", label: "Project", kind: "text", groupable: true },
    { key: "component", label: "Component", kind: "text", groupable: true },
    { key: "to", label: "To", kind: "text", mono: true },
    { key: "command", label: "Step", kind: "enum", groupable: true },
    { key: "stateLabel", label: "State", kind: "enum", groupable: true },
    { key: "checksLabel", label: "Checks", kind: "text" },
    { key: "problem", label: "Problem", kind: "text", secondary: true },
    { key: "projectPath", label: "Project folder", kind: "path", mono: true, secondary: true },
  ],
  nameField: "component",
  projectField: "projectPath",
  dateField: "startedAt",
  tone: (r) => tone(r.tone),
  detailTo: (r) => runTo(r.id),
  listTo: LIST,
});

export const datasets: Dataset[] = [pending, runs];
