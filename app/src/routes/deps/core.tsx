import { useMemo } from "react";
import { useParams } from "react-router-dom";
import { DataTable, Empty, FieldTable, Loading, Page, Problem, Section, Source, Status, fmt, type FieldRow } from "@/components/bolt";
import { CORE_WORDS, componentColumns, componentFacts, crumbs, nodeTo, useGraph, type ComponentFacts } from "./shared";

/** The command that reads each core. */
const CORE_CMD: Record<string, string> = { source: "config.inventory", ds: "ds.status", shared: "ds.componentControl" };

/** One central core: where it lives, whether it is here, and the components it provides. */
export function DepsCoreScreen() {
  const { id } = useParams();
  const coreId = fmt.dec(id);
  const q = useGraph();
  const g = q.data;
  const core = g?.cores.find((c) => c.id === coreId);
  const comps = useMemo(() => (g ? componentFacts(g).filter((f) => f.node.core === coreId && !f.node.unresolved) : []), [g, coreId]);
  const title = core?.label ?? CORE_WORDS[coreId] ?? coreId;

  if (q.isLoading) {
    return (
      <Page title={title} crumbs={crumbs}>
        <Loading what="Reading the core" />
      </Page>
    );
  }
  if (q.error || !g) {
    return (
      <Page title={title} crumbs={crumbs}>
        <Problem title="The cores could not be read" error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }
  if (!core) {
    return (
      <Page title={title} crumbs={crumbs}>
        <Empty title="There is no such core" body="The cores are the source tree, the design system and shared components." action={{ label: "Back to Dependencies", kind: "nav", to: "/dependencies" }} />
      </Page>
    );
  }

  // Each core is read by its owning domain's command; deps.graph gathers them.
  const read = CORE_CMD[core.id] ?? "deps.graph";
  const rows: FieldRow[] = [
    { field: "Folder", value: core.path ? <Source value={core.path} className="font-mono text-xs" /> : "No folder is set for it", source: read },
    { field: "State", value: core.found ? <Status tone="go">Found</Status> : <Status tone="warn">Not found</Status>, source: read },
    ...(core.latest ? [{ field: "Latest version", value: core.latest, source: core.id === "ds" && core.path ? `${core.path}/releases` : read }] : []),
    ...(core.lastSync ? [{ field: "Runtimes last synced", value: <span title={fmt.dateTime(core.lastSync)}>{fmt.ago(core.lastSync)}</span>, source: `${core.path ?? "~/agent-runtime-config"}/workbench/control-plane/data/observed-state.json` }] : []),
    { field: "Components", value: core.components, source: "deps.graph" },
    ...(core.reason ? [{ field: "Why", value: core.reason, source: read }] : []),
    ...(core.fix ? [{ field: "Fix", value: core.fix, source: read }] : []),
  ];

  return (
    <Page
      title={core.label}
      sub="A central core: the components it provides, and how many projects take each."
      crumbs={crumbs}
      actions={[{ label: "Open its screen", kind: "nav", to: core.manageTo }]}
    >
      <Section title="Core" note={`read ${fmt.ago(g.readAt)}`}>
        <FieldTable rows={rows} />
      </Section>
      <Section title="Components" note={`${comps.length} provided`}>
        {core.found ? (
          <DataTable<ComponentFacts>
            id="deps-core-components"
            rows={comps}
            columns={componentColumns().filter((c) => c.key !== "core")}
            rowKey={(f) => f.node.id}
            rowTo={(f) => nodeTo(f.node)}
            initialSort={{ key: "outOfDate", desc: true }}
            empty={{ title: "No project takes a component from this core", body: "A component shows here once a project takes it." }}
          />
        ) : (
          <Empty
            title="This core is not on this Mac"
            body={`${core.path ? `MacBolt looked for it at ${core.path}. ` : ""}${core.fix ?? "Nothing can be compared against it until it is here."}`}
            action={{ label: "Open its screen", kind: "nav", to: core.manageTo }}
          />
        )}
      </Section>
    </Page>
  );
}
