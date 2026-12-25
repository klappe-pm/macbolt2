import { useParams, useSearchParams } from "react-router-dom";
import {
  ActionButton, Bars, CodeEditor, DataTable, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Source, Split, Tag, fmt, useCall,
  type Column, type FieldRow,
} from "@/components/bolt";
import { filled } from "../filled";
import { when } from "../when";
import { DayCommits } from "./releases";
import { commitColumns, partTo, projectTo, releaseTo } from "./shared";
import type { PartDetail, PartUser } from "./types";

const dash = <span className="text-mute/60">–</span>;

const userColumns: Column<PartUser>[] = [
  { key: "project", header: "Project", value: (u) => u.projectName, cell: (u) => <Go to={projectTo(u.project)}>{u.projectName}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (u) => <ActionButton action={{ label: "See its components", kind: "nav", to: `${projectTo(u.project)}/components` }} /> },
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
  const [params, setParams] = useSearchParams();
  const day = params.get("day");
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
    // An unknown part, or no checkout: a state with a way back, not a failure.
    return (
      <Page title={id} crumbs={crumbs}>
        <Empty title={p.reason ?? "The design system checkout was not found"} body={p.fix} action={{ label: "All parts", kind: "nav", to: "/components" }} />
      </Page>
    );
  }
  const last = p.commits[0];
  const fields: FieldRow[] = [
    { field: "Kind", value: p.kind === "renderer" ? <Tag tone="go">Renders a part</Tag> : <Tag>Shared code</Tag>, source: p.path },
    { field: "Renders", value: list(p.materials), source: "material: in the file" },
    { field: "Import from", value: <Mono>{p.entry}</Mono>, source: "package.json exports" },
    { field: "Exports", value: list(p.exports), source: p.path },
    { field: "Reads from a part", value: list(p.reads), source: "render({ ... })" },
    { field: "Variants", value: list(p.variants), source: "material: Name:variant in DESIGN.md" },
    { field: "Depends on", value: list(p.imports), source: "import lines" },
    { field: "Last change", value: last ? last.subject : "Not committed yet", source: last ? `git show ${last.hash}` : undefined },
    { field: "When", value: last ? when(last.date) : dash, source: last ? `git log -- ${p.file}` : undefined },
    { field: "File", value: <Mono>{p.file}</Mono>, source: p.path },
    { field: "Size", value: p.size != null ? fmt.bytes(p.size) : dash, source: p.path },
  ];
  return (
    <Page title={p.id} sub={p.summary || "A shared part of the design system."} crumbs={crumbs} actions={[{ label: "All parts", kind: "nav", to: "/components" }]}>
      <Split
        main={
          <>
            <Section title="Part">
              <FieldTable rows={fields} />
            </Section>
            <Section title="Used by" note={`${p.usage.length} ${p.usage.length === 1 ? "project" : "projects"} style it in DESIGN.md or use it in source`}>
              <DataTable id="ds.part.usage"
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
          <>
            <Section title="Changes by day" note="commits to this file, last 90 days">
              {p.history.length ? (
                <Bars
                  data={p.history}
                  series={[{ key: "commits", label: "Commits to this file" }]}
                  height={180}
                  onPick={(row) => {
                    const next = new URLSearchParams(params);
                    next.set("day", String(row.day));
                    setParams(next, { replace: true });
                  }}
                />
              ) : (
                <Empty title="No commits in the last 90 days" body="This file has no commits in the design system in that time." />
              )}
            </Section>
            {day ? (
              <DayCommits day={day} part={p.id} clearTo={partTo(p.id)} />
            ) : (
              <Section title="Commits" note={p.commits.length === 30 ? "the 30 most recent; pick a day above for all of it" : `${p.commits.length} ${p.commits.length === 1 ? "commit" : "commits"}`}>
                <DataTable id="ds.part.commits"
                  rows={p.commits}
                  columns={commitColumns}
                  rowKey={(c) => c.hash}
                  searchable={false}
                  empty={{ title: "No commits yet", body: "This file has not been committed in the design system." }}
                />
              </Section>
            )}
          </>
        }
      />
      <Section title="Source" note={<Source value={p.path} className="font-mono text-xs break-all" />}>
        <CodeEditor value={p.source} language="text" readOnly height="420px" />
      </Section>
    </Page>
  );
}
