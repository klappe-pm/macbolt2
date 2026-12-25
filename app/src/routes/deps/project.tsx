import { useMemo, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ActionButton, DataTable, Empty, FieldTable, Flow, Go, Loading, Page, Problem, Section, Source, fmt, useCall,
  type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode,
} from "@/components/bolt";
import { useFilters } from "@/routes/planning/shared";
import { CORE_WORDS, StateCell, componentTo, coreAction, coreTo, crumbs, flowHeight, isCurrent, projectDepTo, tone } from "./shared";
import { MAX_COMPONENTS } from "./picture";
import type { DepProject, ProjectRow } from "./types";

/** Past this many components the picture folds the current ones, then keeps the worst; the table lists them all. */
const FOLD = MAX_COMPONENTS;

/** The command whose answer the project's own figures (folder, counts) come from. */
const PROJECT_CMD = "deps.project";

/** The design system's latest version comes from `ds.status`, which reads it from the design system's releases. */
function latestSource(ds: ProjectRow): ReactNode {
  if (!ds.latestSource) return "ds.status";
  return (
    <>
      ds.status · <Source value={ds.latestSource} />
    </>
  );
}

/** The row's next step: its push when it is out of date and has one, else the component's own screen. */
function suggested(r: ProjectRow): ActionDef {
  if (r.push && !isCurrent(r.state)) return coreAction(r.push, r.component);
  return { label: "Open", kind: "nav", to: r.to, subject: r.component };
}

const columns: Column<ProjectRow>[] = [
  { key: "component", header: "Component", value: (r) => r.component, cell: (r) => <Go to={componentTo(r.id)}>{r.component}</Go> },
  { key: "suggested", header: "Suggested", plain: true, value: (r) => suggested(r).label, cell: (r) => <ActionButton action={suggested(r)} /> },
  { key: "kind", header: "Kind", value: (r) => r.kindLabel },
  { key: "core", header: "Core", value: (r) => r.coreLabel, cell: (r) => <Go to={coreTo(r.core)}>{r.coreLabel}</Go> },
  { key: "adopted", header: "Adopted", value: (r) => r.adopted },
  { key: "latest", header: "Latest", value: (r) => r.latest, hideBlank: true },
  { key: "changed", header: "Source changed", value: (r) => r.changed, cell: (r) => (r.changed ? <span title={fmt.dateTime(r.changed)}>{fmt.ago(r.changed)}</span> : null), hideBlank: true },
  { key: "state", header: "State", value: (r) => r.stateLabel, cell: (r) => <StateCell state={r.state} label={r.stateLabel} tone={r.tone} /> },
  { key: "since", header: "Since", value: (r) => r.since, cell: (r) => (r.since ? <span title={fmt.dateTime(r.since)}>{fmt.ago(r.since)}</span> : null), hideBlank: true },
  { key: "source", header: "Source", value: (r) => r.source, cell: (r) => (r.source ? <Source value={r.source} className="font-mono text-xs" /> : null), hideBlank: true },
];

/** Core → component → this project. */
function graph(d: DepProject, all: boolean): { nodes: FlowNode[]; edges: FlowEdge[]; rows: number; folded: number } {
  const wanted = all || d.rows.length <= FOLD ? d.rows : d.rows.filter((r) => !isCurrent(r.state) || r.kind === "dsVersion");
  const rows = all ? wanted : wanted.slice(0, FOLD);
  const cores = [...new Set(rows.map((r) => r.core))];
  const me = `project:${d.project}`;
  const nodes: FlowNode[] = [
    ...cores.map((c, i) => ({ id: `core:${c}`, label: CORE_WORDS[c] ?? c, col: 0, row: i })),
    ...rows.map((r, i) => ({ id: `component:${r.id}`, label: r.component, detail: `${r.kindLabel} · ${r.stateLabel}`, tone: tone(r.tone), col: 1, row: i })),
    { id: me, label: d.projectName, detail: d.counts.outOfDate ? `${d.counts.outOfDate} of ${d.counts.rows} out of date` : `${d.counts.rows} current`, col: 2, row: 0 },
  ];
  const edges: FlowEdge[] = rows.flatMap((r) => [
    { from: `core:${r.core}`, to: `component:${r.id}` },
    // The component's box already says its state; a version is the one label worth drawing on the line.
    { from: `component:${r.id}`, to: me, label: /\d/.test(r.adopted) ? r.adopted : undefined },
  ]);
  return { nodes, edges, rows: Math.max(rows.length, cores.length, 1), folded: d.rows.length - rows.length };
}

export function DepsProjectScreen() {
  const { id } = useParams();
  const project = fmt.dec(id);
  const navigate = useNavigate();
  const filters = useFilters();
  const all = filters.get("all") === "1";
  const q = useCall<DepProject>("deps.project", { project });
  const d = q.data;
  const flow = useMemo(() => (d ? graph(d, all) : null), [d, all]);
  const fallback = project === "global" ? "Runtimes on this Mac" : project.replace(/^scope:/, "").split("/").pop() || project;

  if (q.isLoading) {
    return (
      <Page title={fallback} crumbs={crumbs}>
        <Loading what="Reading what this project takes from the cores" />
      </Page>
    );
  }
  if (q.error || !d) {
    return (
      <Page title={fallback} crumbs={crumbs}>
        <Problem title="This project's dependencies could not be read" error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }

  const ds = d.rows.find((r) => r.kind === "dsVersion");
  const pushes: ActionDef[] = [];
  if (d.pushAll) pushes.push(coreAction(d.pushAll, d.projectName));
  if (ds?.push) pushes.push(coreAction(ds.push, d.projectName));
  if (d.pushShared) pushes.push(coreAction(d.pushShared, d.projectName));
  // A row with a push can still carry a note (a major shared component waits for approval), so every note is listed.
  const notes = [...new Set(d.rows.filter((r) => r.pushNote && !isCurrent(r.state)).map((r) => r.pushNote!))];

  const fields: FieldRow[] = [
    {
      field: "Folder",
      value: d.project.startsWith("/") ? <Source value={d.project} className="font-mono text-xs" /> : d.project === "global" ? "~/.claude and the other runtimes" : "No checkout on this Mac",
      action: d.to ? { label: "Open project", kind: "nav", to: d.to } : undefined,
      source: PROJECT_CMD,
    },
    ...(d.scope ? [{ field: "Control-plane scope", value: d.scope, source: d.rows.find((r) => r.core === "source")?.source ?? PROJECT_CMD }] : []),
    ...(ds
      ? [
          { field: "Design system", value: ds.adopted, source: ds.source ?? PROJECT_CMD, action: ds.push ? coreAction(ds.push, d.projectName) : undefined },
          { field: "Latest design system", value: ds.latest ?? "Not known", source: latestSource(ds) },
        ]
      : []),
    { field: "Components", value: d.counts.rows, source: PROJECT_CMD },
    { field: "Out of date", value: d.counts.outOfDate ? <span className="text-warn">{d.counts.outOfDate}</span> : 0, source: PROJECT_CMD },
  ];

  return (
    <Page
      title={d.projectName}
      sub="What this project takes from the shared cores, and what is out of date against them."
      crumbs={crumbs}
      actions={d.to ? [{ label: "Open project", kind: "nav", to: d.to }] : undefined}
    >
      <Section title="Project" note={`read ${fmt.ago(d.readAt)}`}>
        <FieldTable rows={fields} />
      </Section>

      <Section title="Push updates" actions={pushes}>
        <p className="max-w-[75ch] px-4 py-2 text-mute">
          A push runs the owning command (Sync for source-tree components, Upgrade for the design system, Update shared components for shared ones, which prepares and tests a branch beside the project); MacBolt shows what it will change and asks before it runs.
        </p>
        {!pushes.length ? (
          <p className="px-4 pb-2">
            {d.counts.outOfDate === 0
              ? d.rows.length
                ? "Everything this project takes is current, so there is nothing to push."
                : "This project takes nothing from the cores, so there is nothing to push."
              : (notes[0] ?? "Nothing here can be pushed from the centre.")}
          </p>
        ) : notes.length ? (
          <ul className="space-y-0.5 px-4 pb-2 text-xs text-mute">
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </Section>

      {flow && d.rows.length ? (
        <Section
          title="Graph"
          note={
            flow.folded > 0 ? (
              <>
                Showing {d.rows.length - flow.folded} of {d.rows.length} components, worst first; the table lists them all. <Go to={`${projectDepTo(d.project)}?all=1`} className="whitespace-nowrap">Show all</Go>
              </>
            ) : undefined
          }
        >
          <Flow
            label={`What ${d.projectName} takes from the cores`}
            nodes={flow.nodes}
            edges={flow.edges}
            height={flowHeight(flow.rows)}
            onPick={(pick) => {
              if (pick.startsWith("component:")) navigate(componentTo(pick));
              else if (pick.startsWith("core:")) navigate(coreTo(pick));
              else document.getElementById("taken")?.scrollIntoView({ block: "start" });
            }}
          />
        </Section>
      ) : null}

      <div id="taken" className="scroll-mt-4">
      <Section title="Components" note={`${d.counts.rows} taken · ${d.counts.outOfDate} out of date`}>
        <DataTable<ProjectRow>
          id="deps-project-rows"
          rows={d.rows}
          columns={columns}
          rowKey={(r) => r.id}
          rowTo={(r) => componentTo(r.id)}
          tone={(r) => tone(r.tone)}
          empty={{
            title: "This project takes nothing from the cores",
            body: d.notes[0] ?? "Only matrix deliveries, components.json entries and design-system references count.",
            action: d.to ? { label: "Open project", kind: "nav", to: d.to } : undefined,
          }}
        />
        {d.notes.length && d.rows.length ? (
          <ul className="space-y-0.5 px-4 py-2 text-xs text-mute">
            {d.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </Section>
      </div>
    </Page>
  );
}
