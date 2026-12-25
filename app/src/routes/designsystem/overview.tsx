import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ActionButton, Bars, DataTable, Empty, Go, Loading, Mono, Page, Problem, Section, Split, Tag, fmt, useCall,
  type ActionDef, type Column,
} from "@/components/bolt";
import { filled } from "../filled";
import { AdoptedTag, CheckState, partTo, projectTo, releaseTo, rowTone, suggestedAction } from "./shared";
import { ComponentControlSection } from "./control";
import type { PartRow, Parts, ProjectRow, Release, Releases, Status } from "./types";

const projectColumns: Column<ProjectRow>[] = [
  { key: "project", header: "Project", value: (p) => p.projectName, cell: (p) => <Go to={projectTo(p.project)}>{p.projectName}</Go> },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    value: (p) => p.suggested?.label,
    cell: (p) => {
      const a = suggestedAction(p);
      return a ? <ActionButton action={a} /> : <span className="text-mute/60">–</span>;
    },
  },
  { key: "adopted", header: "Adopted", value: (p) => p.state, cell: (p) => (p.isSystem ? <Tag>The source</Tag> : <AdoptedTag state={p.state} />) },
  { key: "version", header: "Version", value: (p) => p.version, mono: true },
  { key: "behind", header: "Behind", value: (p) => p.behind, align: "right" },
  { key: "stale", header: "Generated files", value: (p) => (p.adopted ? (p.check ?? "unknown") : null), cell: (p) => <CheckState row={p} /> },
  { key: "lint", header: "Lint", value: (p) => p.lint, align: "right" },
  { key: "parts", header: "Parts", value: (p) => p.parts, align: "right" },
  { key: "preset", header: "Preset", value: (p) => p.preset },
  { key: "lastSync", header: "Last sync", value: (p) => p.lastSync, cell: (p) => (p.lastSync ? fmt.ago(p.lastSync) : <span className="text-mute/60">–</span>) },
  { key: "dsDir", header: "Subfolder", value: (p) => (p.adopted && p.dsDir !== "." ? p.dsDir : null), mono: true },
];

const restColumns = projectColumns.filter((c) => ["project", "suggested"].includes(c.key));

const partColumns: Column<PartRow>[] = [
  { key: "id", header: "Part", value: (p) => p.id, cell: (p) => <Go to={partTo(p.id)}>{p.id}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (p) => <ActionButton action={{ label: "See where used", kind: "nav", to: partTo(p.id) }} /> },
  { key: "usedBy", header: "Used by", value: (p) => p.usedBy, align: "right" },
  { key: "uses", header: "Uses", value: (p) => p.uses, align: "right" },
  { key: "declared", header: "Declared", value: (p) => p.declared, align: "right" },
  { key: "renders", header: "Renders", value: (p) => p.renders || (p.kind === "helper" ? "Shared code" : "") },
  { key: "changed", header: "Changed", value: (p) => p.changed, cell: (p) => (p.changed ? fmt.ago(p.changed) : <span className="text-mute/60">–</span>) },
];

export const releaseColumns: Column<Release>[] = [
  {
    key: "version",
    header: "Version",
    value: (r) => r.version,
    cell: (r) => (
      <>
        <Go to={releaseTo(r.version)}>{r.version}</Go>
        {r.latest ? <Tag tone="go" className="ml-1.5">Latest</Tag> : null}
      </>
    ),
  },
  { key: "suggested", header: "Suggested", plain: true, cell: (r) => <ActionButton action={{ label: "Read changes", kind: "nav", to: releaseTo(r.version) }} /> },
  { key: "date", header: "Released", value: (r) => r.date, cell: (r) => (r.date ? fmt.day(r.date) : <span className="text-mute/60">–</span>) },
  { key: "projects", header: "Projects", value: (r) => r.projects, align: "right" },
  { key: "sections", header: "Changes", value: (r) => r.sections },
  { key: "breaking", header: "Breaking", value: (r) => (r.breaking ? "Yes" : ""), cell: (r) => (r.breaking ? <Tag tone="warn">Breaking</Tag> : <span className="text-mute/60">–</span>) },
  { key: "file", header: "File", value: (r) => r.file, mono: true },
  { key: "size", header: "Size", value: (r) => r.size, cell: (r) => (r.size != null ? fmt.bytes(r.size) : <span className="text-mute/60">–</span>), align: "right" },
];

export function Overview() {
  const navigate = useNavigate();
  const status = useCall<Status>("ds.status");
  const parts = useCall<Parts>("ds.parts");
  const releases = useCall<Releases>("ds.releases");

  const s = status.data;
  const [params, setParams] = useSearchParams();
  const using = (s?.projects ?? []).filter((p) => p.adopted || p.isSystem || p.state === "partial");
  const others = (s?.projects ?? []).filter((p) => !using.includes(p));
  const could = others.filter((p) => p.suggested);
  const everyone = params.get("others") === "all";
  const actions: ActionDef[] = [
    { label: "Read again", kind: "change", cmd: "ds.refresh" },
    { label: "Releases", kind: "nav", to: "/components/releases" },
    { label: "Component control", kind: "nav", to: "/components/control" },
  ];
  const sub = s
    ? s.available
      ? `@klappe/design-system ${s.latest ?? ""} is the latest. ${s.counts.adopted} of ${s.counts.projects} projects use it, ${s.counts.behind} behind, ${s.counts.stale} with stale files.`
      : "Which projects use the shared design system, and which have fallen behind."
    : "Which projects use the shared design system, and which have fallen behind.";

  return (
    <Page title="Design system" sub={sub} actions={actions}>
      {s && !s.available ? (
        <Empty title={s.reason ?? "The design system checkout was not found"} body={s.fix ?? undefined} action={{ label: "Open projects", kind: "nav", to: "/projects" }} />
      ) : null}
      <Section
        title="Projects on it"
        note={
          s
            ? `Read ${fmt.ago(s.readAt)}${s.worktreesHidden ? `, ${s.worktreesHidden} worktrees left out` : ""}`
            : undefined
        }
      >
        {status.isLoading ? (
          <Loading what="Checking every project" />
        ) : status.error ? (
          <Problem error={status.error} retry={() => status.refetch()} />
        ) : (
          <DataTable
            rows={using}
            columns={filled(using, projectColumns)}
            rowKey={(p) => p.project}
            rowTo={(p) => projectTo(p.project)}
            tone={rowTone}
            projectOf={(p) => p.project}
            searchable
            empty={{
              title: others.length ? "No project uses it yet" : "No projects found",
              body: others.length ? "Adopt it in one of the projects below." : "MacBolt looks for git projects in your code folders. Add a folder in Settings.",
              action: others.length ? undefined : { label: "Open Settings", kind: "nav", to: "/settings" },
            }}
          />
        )}
      </Section>
      <Split
        main={
          <>
            <Section title="Shared parts" note={parts.data?.system ? <Mono>{parts.data.system.path}/src/parts</Mono> : undefined}>
              {parts.isLoading ? (
                <Loading what="Reading the shared parts" />
              ) : parts.error ? (
                <Problem error={parts.error} retry={() => parts.refetch()} />
              ) : (
                <DataTable
                  rows={parts.data?.parts ?? []}
                  columns={filled(parts.data?.parts ?? [], partColumns)}
                  rowKey={(p) => p.id}
                  rowTo={(p) => partTo(p.id)}
                  initialSort={{ key: "declared", desc: true }}
                  searchable={false}
                  empty={{ title: parts.data?.reason ?? "The design system has no parts", body: parts.data?.fix }}
                />
              )}
            </Section>
            {others.length ? (
              <Section
                title={everyone ? "Projects without it" : "Projects that could adopt it"}
                note={
                  others.length > could.length ? (
                    <button className="text-act underline-offset-2 hover:underline" onClick={() => setParams(everyone ? {} : { others: "all" }, { replace: true })}>
                      {everyone ? `Show only the ${could.length} with a web interface` : `Show all ${others.length} projects without it`}
                    </button>
                  ) : undefined
                }
              >
                <DataTable
                  rows={everyone ? others : could}
                  columns={restColumns}
                  rowKey={(p) => p.project}
                  rowTo={(p) => projectTo(p.project)}
                  projectOf={(p) => p.project}
                  searchable={everyone}
                  empty={{ title: "Every project with a web interface uses it" }}
                />
              </Section>
            ) : null}
          </>
        }
        side={
          <>
            <Section title="Releases" actions={[{ label: "All releases", kind: "nav", to: "/components/releases" }]}>
              {releases.isLoading ? (
                <Loading what="Reading the releases" />
              ) : releases.error ? (
                <Problem error={releases.error} retry={() => releases.refetch()} />
              ) : !releases.data?.available ? (
                <Empty title={releases.data?.reason ?? "No releases found"} body={releases.data?.fix} />
              ) : (
                <>
                  {releases.data.commitsByDay.length ? (
                    <Bars
                      data={releases.data.commitsByDay}
                      series={[{ key: "commits", label: "Commits to the design system" }]}
                      height={140}
                      onPick={() => navigate("/components/releases")}
                    />
                  ) : null}
                  <DataTable
                    rows={releases.data.releases.slice(0, 6)}
                    columns={releaseColumns.slice(0, 3)}
                    rowKey={(r) => r.version}
                    rowTo={(r) => releaseTo(r.version)}
                    searchable={false}
                    empty={{ title: "No releases yet", body: "Releases are the files in the design system's releases folder and the versions in its changelog." }}
                  />
                </>
              )}
            </Section>
            <ComponentControlSection />
          </>
        }
      />
    </Page>
  );
}
