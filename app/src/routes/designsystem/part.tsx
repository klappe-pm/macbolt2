import { useParams } from "react-router-dom";
import {
  Bars, CodeEditor, DataTable, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Split, Tag, fmt, useCall,
  type Column, type FieldRow,
} from "@/components/bolt";
import { filled } from "../filled";
import { projectTo, releaseTo } from "./shared";
import type { PartDetail, PartUser } from "./types";

const dash = <span className="text-mute/60">–</span>;

const userColumns: Column<PartUser>[] = [
  { key: "project", header: "Project", value: (u) => u.projectName, cell: (u) => <Go to={projectTo(u.project)}>{u.projectName}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (u) => <Go to={`${projectTo(u.project)}/components`}>See its components</Go> },
  { key: "version", header: "Version", value: (u) => u.version, cell: (u) => (u.version ? <Go to={releaseTo(u.version)}>{u.version}</Go> : dash), mono: true },
  { key: "declared", header: "In DESIGN.md", value: (u) => u.declared || "", align: "right" },
  { key: "named", header: "By name", value: (u) => u.named || "", align: "right" },
  { key: "mui", header: "As a tag", value: (u) => u.mui || "", align: "right" },
  { key: "imports", header: "Imported", value: (u) => u.imports || "", align: "right" },
];

const list = (items: string[]) => (items.length ? items.join(", ") : dash);

export function PartScreen() {
  const id = fmt.dec(useParams().id);
  const q = useCall<PartDetail>("ds.part", { id });
  const crumbs = [{ to: "/components", label: "Design system" }];
  if (q.isLoading) {
    return (
      <Page title={id} crumbs={crumbs}>
        <Loading what="Reading this part" />
      </Page>
    );
  }
  if (q.error || !q.data) {
    return (
      <Page title={id} crumbs={crumbs}>
        <Problem title="This part could not be read" error={q.error ?? "Nothing came back"} retry={() => q.refetch()} />
      </Page>
    );
  }
  const p = q.data;
  if (!p.available) {
    return (
      <Page title={id} crumbs={crumbs}>
        <Empty title={p.reason ?? "The design system checkout was not found"} body={p.fix} action={{ label: "Back to the design system", kind: "nav", to: "/components" }} />
      </Page>
    );
  }
  const last = p.commits[0];
  const fields: FieldRow[] = [
    { field: "Kind", value: p.kind === "renderer" ? <Tag tone="go">Renders a part</Tag> : <Tag>Shared code</Tag> },
    { field: "Renders", value: list(p.materials), source: "material: in the file" },
    { field: "Import from", value: <Mono>{p.entry}</Mono>, source: "package.json exports" },
    { field: "Exports", value: list(p.exports), source: p.file },
    { field: "Reads from a part", value: list(p.reads), source: "render({ ... })" },
    { field: "Variants", value: list(p.variants), source: "material: Name:variant in DESIGN.md" },
    { field: "Depends on", value: list(p.imports), source: "import lines" },
    { field: "Used by", value: `${p.usage.length} ${p.usage.length === 1 ? "project" : "projects"}` },
    { field: "Last change", value: last ? `${last.subject} (${fmt.ago(last.date)})` : "Not committed yet", source: last ? `git ${last.hash}` : undefined },
    { field: "File", value: <Mono>{p.path}</Mono>, source: p.size != null ? fmt.bytes(p.size) : undefined },
  ];
  return (
    <Page title={p.id} sub={p.summary || "A shared part of the design system."} crumbs={crumbs} actions={[{ label: "All parts", kind: "nav", to: "/components" }]}>
      <Split
        main={
          <>
            <Section title="Part">
              <FieldTable rows={fields} />
            </Section>
            <Section title="Used by" note="How often each project styles it in DESIGN.md and uses it in source">
              <DataTable
                rows={p.usage}
                columns={filled(p.usage, userColumns)}
                rowKey={(u) => u.project}
                rowTo={(u) => projectTo(u.project)}
                projectOf={(u) => u.project}
                initialSort={{ key: "declared", desc: true }}
                searchable={false}
                empty={{
                  title: "No project uses this part",
                  body: "No project declares a component for it in DESIGN.md or uses it in source.",
                  action: { label: "See all projects", kind: "nav", to: "/components" },
                }}
              />
            </Section>
          </>
        }
        side={
          <Section title="Changes by day" note={`${p.commits.length} recent ${p.commits.length === 1 ? "commit" : "commits"}`}>
            {p.history.length ? (
              <Bars data={p.history} series={[{ key: "commits", label: "Commits to this file" }]} height={180} />
            ) : (
              <Empty title="No commits yet" body="This file has not been committed in the design system." />
            )}
          </Section>
        }
      />
      <Section title="Source" note={<Mono>{p.file}</Mono>}>
        <CodeEditor value={p.source} language="text" readOnly height="420px" />
      </Section>
    </Page>
  );
}
