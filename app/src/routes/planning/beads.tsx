import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { BeadsVisualizer } from "@/components/beads/beads-visualizer";
import type { BeadsGraph } from "@/components/beads/model";
import { Empty, Go, Loading, Page, Problem, useCall, useRunAction, type ActionDef } from "@/components/bolt";
import { BeadsTable } from "./beads-list";
import { DAY_TABS, SELECT_CLASS, projectTo, useInContext } from "./shared";
import "@shared-components/viz/viz.css";
import "./beads.css";

interface BeadsList {
  projects: { project: string; projectName: string }[];
}
interface BeadsAnswer {
  available: boolean;
  reason?: string;
  fix?: string;
  graph?: BeadsGraph;
}

/** One project's queue. Keyed by project, so another one starts with a fresh view. */
function Queue({ project }: { project: string }) {
  const q = useCall<BeadsAnswer>("beads.graph", { project });
  const run = useRunAction();
  if (q.isLoading) return <Loading what="Reading the work queue" />;
  if (q.error || !q.data) return <Problem title="The work queue could not be read" error={q.error} retry={() => q.refetch()} />;
  if (!q.data.available || !q.data.graph) return <Empty title={q.data.reason ?? "The work queue could not be read"} body={q.data.fix} />;
  const openFile = (path: string) => run({ label: "Open file", kind: "launch", cmd: "beads.open", args: { project, path }, project } satisfies ActionDef);
  return (
    <div className="beads-screen p-4">
      <BeadsVisualizer embedded labelCase="sentence" graph={q.data.graph} onOpenFile={openFile} renderList={(list) => <BeadsTable {...list} />} />
    </div>
  );
}

/** A project's beads tied to its roadmap, features, plans and agent files: as a tree, as connections or as a list. */
export function BeadsScreen() {
  const [params, setParams] = useSearchParams();
  const q = useCall<BeadsList>("beads.list");
  const inContext = useInContext();
  const projects = useMemo(() => (q.data?.projects ?? []).filter((p) => inContext(p.project)), [q.data, inContext]);
  const shown = projects.find((p) => p.project === params.get("project")) ?? projects[0];
  const page = (body: React.ReactNode, sub?: React.ReactNode) => (
    <Page title="Beads" sub={sub} tabs={DAY_TABS}>
      {body}
    </Page>
  );
  if (q.isLoading) return page(<Loading what="Looking for work queues" />);
  if (q.error || !q.data) return page(<Problem error={q.error} retry={() => q.refetch()} />);
  if (!shown)
    return page(
      q.data.projects.length ? (
        <Empty title="No work queue in this context" body="Other projects have one. Clear the context at the top to see them." />
      ) : (
        <Empty title="No project has a work queue" body="A project gets one with bd init. MacBolt then shows its beads here." />
      ),
    );
  return page(
    <>
      <div className="flex flex-wrap items-center gap-3 border-b border-hair px-4 py-2">
        <label className="flex items-center gap-2">
          <span className="font-semibold">Project</span>
          <select className={SELECT_CLASS} value={shown.project} onChange={(e) => setParams({ project: e.target.value }, { replace: true })}>
            {projects.map((p) => (
              <option key={p.project} value={p.project}>
                {p.projectName}
              </option>
            ))}
          </select>
        </label>
        <Go to={projectTo(shown.project)}>Open project</Go>
      </div>
      <Queue key={shown.project} project={shown.project} />
    </>,
    "What each piece of work is for, and what it waits on",
  );
}
