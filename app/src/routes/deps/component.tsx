import { useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ActionButton, DataTable, Empty, FieldTable, Flow, Go, Loading, Page, Problem, Section, Source, Status, fmt, useCall,
  type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode,
} from "@/components/bolt";
import { useFilters } from "@/routes/planning/shared";
import { MAX_PROJECTS } from "./picture";
import { StateCell, componentTo, coreAction, coreTo, crumbs, flowHeight, isCurrent, projectDepTo, projectPath, tone, worstTone } from "./shared";
import type { ComponentUse, DepComponent } from "./types";

/** The row's next step: its push when it is out of date and has one, else the project's dependency screen. */
function suggested(u: ComponentUse): ActionDef {
  if (u.push && !isCurrent(u.state)) return coreAction(u.push, u.projectName);
  return { label: "Open", kind: "nav", to: projectDepTo(u.project), subject: u.projectName };
}

/** The command a component's record is read with. */
const COMPONENT_CMD = "deps.component";

const columns: Column<ComponentUse>[] = [
  { key: "project", header: "Project", value: (u) => u.projectName, cell: (u) => <Go to={projectDepTo(u.project)}>{u.projectName}</Go> },
  { key: "suggested", header: "Suggested", plain: true, value: (u) => suggested(u).label, cell: (u) => <ActionButton action={suggested(u)} /> },
  { key: "adopted", header: "Adopted", value: (u) => u.adopted },
  { key: "state", header: "State", value: (u) => u.stateLabel, cell: (u) => <StateCell state={u.state} label={u.stateLabel} tone={u.tone} /> },
  { key: "since", header: "Since", value: (u) => u.since, cell: (u) => (u.since ? <span title={fmt.dateTime(u.since)}>{fmt.ago(u.since)}</span> : null), hideBlank: true },
  { key: "drift", header: "Drift record", value: (u) => (u.driftTo ? "Compare" : null), cell: (u) => (u.driftTo ? <Go to={u.driftTo}>Compare</Go> : null), hideBlank: true },
  // A push can come with a note of its own (a major shared component waits for approval): both are shown.
  { key: "detail", header: "Why", value: (u) => (u.push && u.pushNote ? [u.detail, u.pushNote].filter(Boolean).join(" ") : u.detail || u.pushNote), hideBlank: true },
  { key: "source", header: "Source", value: (u) => u.source, cell: (u) => (u.source ? <Source value={u.source} className="font-mono text-xs" /> : null), hideBlank: true },
];

/** Core → this component → every project that uses it. */
function graph(d: DepComponent, all: boolean): { nodes: FlowNode[]; edges: FlowEdge[]; rows: number; folded: number } {
  const me = `component:${d.id}`;
  const users = all ? d.usedBy : d.usedBy.slice(0, MAX_PROJECTS);
  const nodes: FlowNode[] = [
    { id: `core:${d.core}`, label: d.coreLabel, detail: d.coreFound ? undefined : "Not found on this Mac", tone: d.coreFound ? "none" : "warn", col: 0, row: 0 },
    { id: me, label: d.component, detail: d.unresolved ? "Not in source" : d.kindLabel, tone: d.unresolved ? "stop" : worstTone(d.usedBy.map((u) => tone(u.tone))), col: 1, row: 0 },
    ...users.map((u, i) => ({ id: `project:${u.project}`, label: u.projectName, detail: u.stateLabel, tone: tone(u.tone), col: 2, row: i })),
  ];
  const edges: FlowEdge[] = [
    ...(d.unresolved ? [] : [{ from: `core:${d.core}`, to: me }]),
    // The project's box already says its state; a version is the one label worth drawing on the line.
    ...users.map((u) => ({ from: me, to: `project:${u.project}`, label: /\d/.test(u.adopted) ? u.adopted : undefined })),
  ];
  return { nodes, edges, rows: Math.max(1, users.length), folded: d.usedBy.length - users.length };
}

export function DepsComponentScreen() {
  const { id } = useParams();
  const cid = fmt.dec(id);
  const navigate = useNavigate();
  const q = useCall<DepComponent>("deps.component", { id: cid });
  const d = q.data;
  const all = useFilters().get("all") === "1";
  const flow = useMemo(() => (d ? graph(d, all) : null), [d, all]);
  const fallback = cid.split("/").pop() || cid;

  if (q.isLoading) {
    return (
      <Page title={fallback} crumbs={crumbs}>
        <Loading what="Reading who uses this component" />
      </Page>
    );
  }
  if (q.error || !d) {
    return (
      <Page title={fallback} crumbs={crumbs}>
        <Problem title="This component could not be read" error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }

  const fields: FieldRow[] = [
    ...(d.description ? [{ field: "About", value: <span className="font-normal">{d.description}</span>, source: COMPONENT_CMD }] : []),
    { field: "Kind", value: d.kindLabel, source: COMPONENT_CMD },
    { field: "Core", value: <Go to={coreTo(d.core)}>{d.coreLabel}</Go>, source: COMPONENT_CMD },
    ...(d.coreFound ? [] : [{ field: "Core state", value: <Status tone="warn">Not found on this Mac</Status>, source: COMPONENT_CMD }]),
    {
      field: "Source file",
      value: d.unresolved ? <Status tone="stop">Not in source</Status> : d.source ? <Source value={d.source} className="font-mono text-xs" /> : "No file at the centre",
      source: COMPONENT_CMD,
    },
    // The latest version and the time it changed are read from the component's own file or folder at the centre.
    ...(d.latest ? [{ field: "Latest", value: d.latest, source: d.source ?? COMPONENT_CMD }] : []),
    ...(d.changed ? [{ field: "Source changed", value: <span title={fmt.dateTime(d.changed)}>{fmt.ago(d.changed)}</span>, source: d.source ?? COMPONENT_CMD }] : []),
    { field: "Used by", value: `${d.counts.usedBy} ${d.counts.usedBy === 1 ? "project" : "projects"}`, source: COMPONENT_CMD },
    { field: "Out of date", value: d.counts.outOfDate ? <span className="text-warn">{d.counts.outOfDate}</span> : 0, source: COMPONENT_CMD },
  ];

  return (
    <Page
      title={d.component}
      sub={`${d.kindLabel} from the ${d.coreLabel.toLowerCase()}, and every project that takes it.`}
      crumbs={[...crumbs, { to: coreTo(d.core), label: d.coreLabel }]}
      actions={[{ label: "Open its screen", kind: "nav", to: d.to }]}
    >
      <Section title="Component" note={`read ${fmt.ago(d.readAt)}`}>
        <FieldTable rows={fields} />
        {d.notes.length ? (
          <ul className="space-y-0.5 px-4 py-2 text-xs text-mute">
            {d.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </Section>
      {flow && d.usedBy.length ? (
        <Section
          title="Graph"
          note={
            flow.folded > 0 ? (
              <>
                Showing {d.usedBy.length - flow.folded} of {d.usedBy.length} projects, worst first; the table lists them all.{" "}
                <Go to={`${componentTo(d.id)}?all=1`} className="whitespace-nowrap">Show all</Go>
              </>
            ) : undefined
          }
        >
          <Flow
            label={`Which projects take ${d.component}`}
            nodes={flow.nodes}
            edges={flow.edges}
            height={flowHeight(flow.rows)}
            onPick={(pick) => {
              if (pick.startsWith("project:")) navigate(projectDepTo(pick));
              else if (pick.startsWith("core:")) navigate(coreTo(pick));
              else document.getElementById("used-by")?.scrollIntoView({ block: "start" });
            }}
          />
        </Section>
      ) : null}
      <div id="used-by" className="scroll-mt-4">
      <Section title="Used by" note={`${d.counts.usedBy} projects · ${d.counts.outOfDate} out of date`}>
        {d.usedBy.length ? (
          <DataTable<ComponentUse>
            id="deps-component-uses"
            rows={d.usedBy}
            columns={columns}
            rowKey={(u) => u.project}
            rowTo={(u) => projectDepTo(u.project)}
            tone={(u) => tone(u.tone)}
            projectOf={(u) => projectPath(u.project)}
          />
        ) : (
          <Empty title="No project uses it" body="It is at the centre, but no delivery, shared-components record or design-system reference names it." action={{ label: "Open its screen", kind: "nav", to: d.to }} />
        )}
      </Section>
      </div>
    </Page>
  );
}
