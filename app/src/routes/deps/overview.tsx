import { useMemo, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ActionButton, DataTable, Empty, FieldTable, Flow, Go, Loading, Page, Problem, Section, Status, Tag, fmt, useCall,
  type Column, type FieldRow,
} from "@/components/bolt";
import { Chips, FilterBar, useFilters } from "@/routes/planning/shared";
import {
  DEPS, KINDS, KIND_WORDS, OutOfDate, isCurrent, componentColumns, componentFacts, coreTo, flowHeight, nodeTo, projectDepTo, projectFacts, projectPath, useGraph,
  type ComponentFacts, type ProjectFacts,
} from "./shared";
import { picture, type Picture } from "./picture";
import type { Core, DepGraph, DepKind, DsStatusLite } from "./types";

type StateChip = "all" | "outOfDate" | "missing";

/** The cores, each with where it lives and whether it is on this Mac. */
function coreRows(cores: Core[]): FieldRow[] {
  return cores.map((c) => ({
    key: c.id,
    field: c.label,
    value: c.found ? <Status tone="go">Found</Status> : <Status tone="warn">Not found</Status>,
    source: c.path ?? "No folder is set for it",
    action: { label: c.found ? "Open" : "How to fix", kind: "nav", to: coreTo(c.id), subject: c.label, tone: c.found ? "plain" : "primary" },
  }));
}

/** The design-system cell: the version the project names, and a warn word when it is behind. */
function DsCell({ f, behindBy }: { f: ProjectFacts; behindBy: (project: string) => number | null }) {
  if (!f.ds) return <span className="text-mute/60">–</span>;
  if (f.ds.state !== "behind") return <span>{f.ds.label}</span>;
  const n = behindBy(f.node.project);
  return (
    <span className="inline-flex items-center gap-1.5">
      <span>{f.ds.label}</span>
      <Tag tone="warn">{n ? `${n} behind` : "behind"}</Tag>
    </span>
  );
}

function projectColumns(behindBy: (project: string) => number | null): Column<ProjectFacts>[] {
  return [
    { key: "project", header: "Project", value: (f) => f.node.label, cell: (f) => <Go to={projectDepTo(f.node.project)}>{f.node.label}</Go> },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      value: () => "Open",
      cell: (f) => <ActionButton action={{ label: "Open", kind: "nav", to: f.node.to ?? projectDepTo(f.node.project), subject: f.node.label }} />,
    },
    { key: "components", header: "Components", value: (f) => f.node.uses, align: "right" },
    { key: "outOfDate", header: "Out of date", value: (f) => f.node.outOfDate, cell: (f) => <OutOfDate n={f.node.outOfDate} />, align: "right" },
    { key: "ds", header: "Design system", value: (f) => f.ds?.label ?? null, cell: (f) => <DsCell f={f} behindBy={behindBy} /> },
    {
      key: "context",
      header: "Context",
      value: (f) => (f.node.outsideFilter ? "Outside the current context" : null),
      cell: (f) => (f.node.outsideFilter ? <span className="text-mute">Outside the current context</span> : null),
      hideBlank: true,
    },
  ];
}

/** What the chips pick: the components, and the projects they reach. */
function pick(g: DepGraph, kind: DepKind | null, state: StateChip) {
  const comps = componentFacts(g).filter(
    (f) => (!kind || f.node.kind === kind) && (state === "all" || (state === "outOfDate" ? f.outOfDate > 0 || f.node.unresolved : f.missing > 0)),
  );
  const chosen = kind != null || state !== "all";
  const listedIds = new Set(comps.map((f) => f.node.id));
  // A project is listed when one of its own uses of a listed component is in the picked state, not merely
  // because it takes a component that is out of date somewhere else.
  const reached = new Set(
    g.edges
      .filter((e) => listedIds.has(e.from) && (state === "all" || (state === "missing" ? e.state === "missing" : !isCurrent(e.state))))
      .map((e) => e.to),
  );
  const projects = projectFacts(g).filter((p) => !chosen || reached.has(p.node.id));
  return { comps, projects };
}

/** The line under the picture: what is drawn, what is folded, and the way to the rest. */
function GraphNote({ p, all, showAll, foldAgain }: { p: Picture; all: boolean; showAll: string; foldAgain: string }) {
  if (all) {
    return (
      <>
        Showing all {p.componentsDrawn} components. <Go to={foldAgain} className="whitespace-nowrap">Fold the current ones</Go>
      </>
    );
  }
  if (p.level === "kinds") {
    return (
      <>
        Grouped by kind: pick a kind to see its components. Showing {p.projectsDrawn} of {p.projects} projects; the ones that are current are folded. <Go to={showAll} className="whitespace-nowrap">Show all</Go>
      </>
    );
  }
  const folded = p.components - p.componentsDrawn;
  if (!folded) return <>Showing {p.componentsDrawn === 1 ? "the one component" : `all ${p.componentsDrawn} components`}.</>;
  return (
    <>
      Showing {p.componentsDrawn} of {p.components} components;{" "}
      {p.componentsOver ? `the worst first, ${p.componentsOver} more out of date are in the table` : "the ones that are current are folded"}
. <Go to={showAll} className="whitespace-nowrap">Show all</Go>
    </>
  );
}

export function DepsScreen() {
  const q = useGraph();
  const ds = useCall<DsStatusLite>("ds.status");
  const filters = useFilters();
  const navigate = useNavigate();
  const { search } = useLocation();
  const kindParam = filters.get("kind");
  const kind = (KINDS as string[]).includes(kindParam ?? "") ? (kindParam as DepKind) : null;
  const state = (["outOfDate", "missing"].includes(filters.get("state") ?? "") ? filters.get("state") : "all") as StateChip;
  const all = filters.get("all") === "1";
  const g = q.data;

  const behindBy = useMemo(() => {
    const m = new Map((ds.data?.projects ?? []).map((p) => [p.project, p.behind]));
    return (project: string) => m.get(project) ?? null;
  }, [ds.data]);
  const picked = useMemo(() => (g ? pick(g, kind, state) : null), [g, kind, state]);
  const counts = useMemo(() => {
    const facts = g ? componentFacts(g) : [];
    const byKind = new Map<DepKind, number>();
    for (const f of facts) byKind.set(f.node.kind, (byKind.get(f.node.kind) ?? 0) + 1);
    const inKind = facts.filter((f) => !kind || f.node.kind === kind);
    return {
      total: facts.length,
      byKind,
      outOfDate: inKind.filter((f) => f.outOfDate > 0 || f.node.unresolved).length,
      missing: inKind.filter((f) => f.missing > 0).length,
      inKind: inKind.length,
    };
  }, [g, kind]);

  const page = (body: ReactNode) => (
    <Page title="Dependencies" sub="What each project takes from the shared cores, and what is out of date.">
      {body}
    </Page>
  );
  if (q.isLoading) return page(<Loading what="Reading the cores, their components and the projects that use them" />);
  if (q.error || !g || !picked) return page(<Problem title="The dependency graph could not be read" error={q.error} retry={() => q.refetch()} />);

  const missingCores = g.cores.filter((c) => !c.found);
  const withAll = (on: boolean) => {
    const p = new URLSearchParams(search);
    if (on) p.set("all", "1");
    else p.delete("all");
    const s = p.toString();
    return s ? `${DEPS}?${s}` : DEPS;
  };
  const pic = picture(g, picked.comps, picked.projects, { kind, state, all, withAll: withAll(true) });

  const kindOptions = [
    { value: "all", label: "All kinds", count: counts.total },
    ...KINDS.filter((k) => counts.byKind.get(k)).map((k) => ({ value: k as string, label: KIND_WORDS[k], count: counts.byKind.get(k) })),
  ];

  return page(
    <>
      <Section title="Cores" note={missingCores.length ? `${missingCores.length} not found on this Mac` : `read ${fmt.ago(g.readAt)}`}>
        <FieldTable rows={coreRows(g.cores)} />
      </Section>
      <FilterBar>
        <Chips<string> label="Kind" value={kind ?? "all"} options={kindOptions} onChange={(v) => filters.set({ kind: v === "all" ? null : v })} />
        <Chips<StateChip>
          label="State"
          value={state}
          options={[
            { value: "all", label: "All", count: counts.inKind },
            { value: "outOfDate", label: "Out of date", count: counts.outOfDate },
            { value: "missing", label: "Missing", count: counts.missing },
          ]}
          onChange={(v) => filters.set({ state: v === "all" ? null : v })}
        />
      </FilterBar>
      <Section title="Graph" note={<GraphNote p={pic} all={all} showAll={withAll(true)} foldAgain={withAll(false)} />}>
        {picked.comps.length ? (
          <Flow
            label="Dependency graph: cores, what they provide and the projects that take it"
            nodes={pic.nodes}
            edges={pic.edges}
            height={flowHeight(pic.rows)}
            onPick={(id) => {
              const to = pic.links[id];
              if (to) navigate(to);
            }}
          />
        ) : (
          <Empty
            title={counts.total ? "No component matches these filters" : "No dependencies are recorded"}
            body={counts.total ? "Pick another kind or state above." : "Only matrix deliveries, components.json entries and design-system references count. Prose and URLs never do."}
            action={counts.total ? { label: "Show everything", kind: "nav", to: DEPS } : undefined}
          />
        )}
        {g.notes.length ? (
          <ul className="space-y-0.5 px-4 py-2 text-xs text-mute">
            {g.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </Section>
      <Section title="Components" note={`${picked.comps.length} of ${counts.total} · the graph's keyboard path`}>
        <DataTable<ComponentFacts>
          id="deps-components"
          rows={picked.comps}
          columns={componentColumns()}
          rowKey={(f) => f.node.id}
          rowTo={(f) => nodeTo(f.node)}
          initialSort={{ key: "outOfDate", desc: true }}
          empty={
            counts.total
              ? { title: "No component matches these filters", action: { label: "Show every component", kind: "nav", to: DEPS } }
              : { title: "No component is recorded", body: "A component shows here once a project takes it from a core." }
          }
        />
      </Section>
      <Section title="Projects" note={`${picked.projects.length} ${kind || state !== "all" ? "take what the chips pick; counts are each project's totals" : "take from the cores"}`}>
        <DataTable<ProjectFacts>
          id="deps-projects"
          rows={picked.projects}
          columns={projectColumns(behindBy)}
          rowKey={(f) => f.node.id}
          rowTo={(f) => projectDepTo(f.node.project)}
          projectOf={(f) => projectPath(f.node.project)}
          initialSort={{ key: "outOfDate", desc: true }}
          empty={{ title: "No project takes anything from the cores", body: "A project shows here once a delivery, a shared-components record or a design-system reference names it." }}
        />
      </Section>
    </>,
  );
}
