import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ActionButton, Bars, DataTable, Empty, Go, Loading, Mono, Page, Problem, Section, Split, Tag, fmt, useCall,
  type ActionDef, type Column,
} from "@/components/bolt";
import { Chips, FilterBar } from "@/routes/planning/shared";
import { filled } from "../filled";
import { AdoptedTag, CheckState, partTo, projectTo, releaseTo, rowTone, suggestedAction } from "./shared";
import { ComponentControlSection } from "./control";
import type { PartRow, Parts, ProjectRow, Release, Releases, Status } from "./types";

const dash = <span className="text-mute/60">–</span>;

/** Which projects "Projects on it" shows. Kept in the address as `?show=`, so a count in the sub line is a link. */
type Show = "all" | "behind" | "stale" | "lint";
const SHOW: Record<Show, (p: ProjectRow) => boolean> = {
  all: () => true,
  behind: (p) => (p.behind ?? 0) > 0,
  stale: (p) => p.stale === true,
  lint: (p) => (p.lint ?? 0) > 0,
};
/** Only SHOW's own keys: `in` would also take "__proto__" or "toString" from the prototype. */
export const asShow = (v: string | null): Show => (v && Object.hasOwn(SHOW, v) ? (v as Show) : "all");

const projectColumns: Column<ProjectRow>[] = [
  { key: "project", header: "Project", value: (p) => p.projectName, cell: (p) => <Go to={projectTo(p.project)}>{p.projectName}</Go> },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    value: (p) => p.suggested?.label,
    cell: (p) => {
      const a = suggestedAction(p);
      return a ? <ActionButton action={a} /> : dash;
    },
  },
  { key: "adopted", header: "Adopted", value: (p) => p.state, cell: (p) => (p.isSystem ? <Tag>The source</Tag> : <AdoptedTag state={p.state} />) },
  { key: "version", header: "Version", value: (p) => p.version, mono: true, cell: (p) => (p.version ? <Go to={releaseTo(p.version)}>{p.version}</Go> : dash) },
  {
    key: "behind",
    header: "Behind",
    value: (p) => p.behind,
    align: "right",
    // The releases between the version in use and the latest.
    cell: (p) => (p.behind ? <Go to={`/components/releases?after=${fmt.enc(p.version ?? "")}`}>{p.behind}</Go> : p.behind === 0 ? <span className="text-mute">0</span> : dash),
  },
  { key: "stale", header: "Generated files", value: (p) => (p.adopted ? (p.check ?? "unknown") : null), cell: (p) => <CheckState row={p} /> },
  { key: "lint", header: "Lint", value: (p) => p.lint, align: "right", cell: (p) => (p.lint ? <Go to={`${projectTo(p.project)}/lint`}>{p.lint}</Go> : p.lint === 0 ? <span className="text-mute">0</span> : dash) },
  { key: "parts", header: "Parts", value: (p) => p.parts, align: "right", cell: (p) => (p.parts ? <Go to={`${projectTo(p.project)}/components`}>{p.parts}</Go> : p.parts === 0 ? <span className="text-mute">0</span> : dash) },
  { key: "preset", header: "Preset", value: (p) => p.preset },
  { key: "lastSync", header: "Last sync", value: (p) => p.lastSync, cell: (p) => (p.lastSync ? fmt.ago(p.lastSync) : dash) },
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
  { key: "changed", header: "Changed", value: (p) => p.changed, cell: (p) => (p.changed ? fmt.ago(p.changed) : dash) },
];

export const releaseColumns: Column<Release>[] = [
  { key: "version", header: "Version", value: (r) => r.version, cell: (r) => <Go to={releaseTo(r.version)}>{r.version}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (r) => <ActionButton action={{ label: "Read changes", kind: "nav", to: releaseTo(r.version) }} /> },
  { key: "latest", header: "Latest", value: (r) => (r.latest ? "Yes" : ""), cell: (r) => (r.latest ? <Tag tone="go">Latest</Tag> : dash) },
  { key: "date", header: "Released", value: (r) => r.date, cell: (r) => (r.date ? fmt.day(r.date) : dash) },
  { key: "projects", header: "Projects", value: (r) => r.projects, align: "right" },
  { key: "sections", header: "Changes", value: (r) => r.sections },
  { key: "breaking", header: "Breaking", value: (r) => (r.breaking ? "Yes" : ""), cell: (r) => (r.breaking ? <Tag tone="warn">Breaking</Tag> : dash) },
  { key: "file", header: "File", value: (r) => r.file, mono: true },
  { key: "size", header: "Size", value: (r) => r.size, cell: (r) => (r.size != null ? fmt.bytes(r.size) : dash), align: "right" },
];

/** The short release table on the overview: version, what to do, whether it is the latest, and when. */
const shortReleaseColumns = releaseColumns.filter((c) => ["version", "suggested", "latest", "date"].includes(c.key));

export function Overview() {
  const navigate = useNavigate();
  const status = useCall<Status>("ds.status");
  const parts = useCall<Parts>("ds.parts");
  const releases = useCall<Releases>("ds.releases");

  const s = status.data;
  const [params, setParams] = useSearchParams();
  const show = asShow(params.get("show"));
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value == null) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };
  const using = (s?.projects ?? []).filter((p) => p.adopted || p.isSystem || p.state === "partial");
  const shown = using.filter(SHOW[show]);
  const others = (s?.projects ?? []).filter((p) => !using.includes(p));
  const could = others.filter((p) => p.suggested);
  const everyone = params.get("others") === "all";
  const actions: ActionDef[] = [
    { label: "Read again", kind: "change", cmd: "ds.refresh" },
    { label: "Releases", kind: "nav", to: "/components/releases" },
    { label: "Component control", kind: "nav", to: "/components/control" },
  ];
  const plainSub = "Which projects use the shared design system, and which have fallen behind.";
  const sub = s?.available ? (
    <>
      @klappe/design-system {s.latest ?? ""} is the latest. {s.counts.adopted} of {s.counts.projects} projects use it,{" "}
      <Go to="/components?show=behind">{s.counts.behind} behind</Go>, <Go to="/components?show=stale">{s.counts.stale} with stale files</Go>.
    </>
  ) : (
    plainSub
  );
  const counts = (filter: Show) => using.filter(SHOW[filter]).length;

  return (
    <Page title="Design system" sub={sub} actions={actions}>
      {s && !s.available ? (
        <Empty title={s.reason ?? "The design system checkout was not found"} body={s.fix ?? undefined} action={{ label: "Open projects", kind: "nav", to: "/projects" }} />
      ) : null}
      <Section
        title="Projects on it"
        note={
          s ? (
            <>
              Read {fmt.ago(s.readAt)}
              {s.worktreesHidden ? (
                <>
                  , <Go to="/projects?state=worktrees">{s.worktreesHidden} worktrees</Go> left out
                </>
              ) : null}
            </>
          ) : undefined
        }
      >
        {status.isLoading ? (
          <Loading what="Checking every project" />
        ) : status.error ? (
          <Problem error={status.error} retry={() => status.refetch()} />
        ) : (
          <>
            {using.length ? (
              <FilterBar>
                <Chips
                  label="Show"
                  value={show}
                  onChange={(v) => setParam("show", v === "all" ? null : v)}
                  options={[
                    { value: "all", label: "All", count: using.length },
                    { value: "behind", label: "Behind", count: counts("behind") },
                    { value: "stale", label: "Stale files", count: counts("stale") },
                    { value: "lint", label: "Lint findings", count: counts("lint") },
                  ]}
                />
              </FilterBar>
            ) : null}
            <DataTable
              id="ds.projects"
              rows={shown}
              columns={filled(shown, projectColumns)}
              rowKey={(p) => p.project}
              rowTo={(p) => projectTo(p.project)}
              tone={rowTone}
              projectOf={(p) => p.project}
              searchable
              empty={
                show !== "all" && using.length
                  ? { title: show === "behind" ? "No project is behind" : show === "stale" ? "No project has stale files" : "No project has lint findings", action: { label: "Show all", kind: "nav", to: "/components" } }
                  : {
                      title: others.length ? "No project uses it yet" : "No projects found",
                      body: others.length ? "Adopt it in one of the projects below." : "MacBolt looks for git projects in your code folders. Add a folder in Settings.",
                      action: others.length ? undefined : { label: "Open Settings", kind: "nav", to: "/settings" },
                    }
              }
            />
          </>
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
                  id="ds.parts"
                  rows={parts.data?.parts ?? []}
                  columns={filled(parts.data?.parts ?? [], partColumns)}
                  rowKey={(p) => p.id}
                  rowTo={(p) => partTo(p.id)}
                  initialSort={{ key: "declared", desc: true }}
                  empty={{ title: parts.data?.reason ?? "The design system has no parts", body: parts.data?.fix }}
                />
              )}
            </Section>
            {others.length ? (
              <Section
                title={everyone ? "Projects without it" : "Projects that could adopt it"}
                note={
                  others.length > could.length ? (
                    <Chips
                      label="Which projects"
                      value={everyone ? "all" : "could"}
                      onChange={(v) => setParam("others", v === "all" ? "all" : null)}
                      options={[
                        { value: "could", label: "With a web interface", count: could.length },
                        { value: "all", label: "All", count: others.length },
                      ]}
                    />
                  ) : undefined
                }
              >
                <DataTable id="ds.rest"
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
                      onPick={(row) => navigate(`/components/releases?day=${row.day}`)}
                    />
                  ) : null}
                  <DataTable id="ds.recentReleases"
                    rows={releases.data.releases.slice(0, 6)}
                    columns={filled(releases.data.releases.slice(0, 6), shortReleaseColumns)}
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
