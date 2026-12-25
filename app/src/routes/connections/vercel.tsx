import { DataTable, Loading, Mono, Page, Problem, Section, Tag, fmt, useCall, type Column, type Tone } from "@/components/bolt";
import { filled } from "../filled";
import { ProjectLink, ReadNote, Suggested, Unavailable, readAgain } from "./shared";
import type { VercelList, VercelProject, VercelUnlisted } from "./types";

export const deployTone = (state: string | null): Tone =>
  state === "READY" ? "go" : state === "ERROR" ? "stop" : state === "BUILDING" || state === "QUEUED" || state === "INITIALIZING" ? "act" : "none";

const columns: Column<VercelProject>[] = [
  { key: "name", header: "Project", value: (p) => p.name },
  { key: "suggested", header: "Suggested", plain: true, value: (p) => p.suggested.label, cell: (p) => <Suggested action={p.suggested} project={p.project} /> },
  { key: "state", header: "State", value: (p) => p.stateLabel, cell: (p) => <Tag tone={deployTone(p.state)}>{p.stateLabel}</Tag> },
  { key: "age", header: "Age", value: (p) => p.deployedAt, cell: (p) => fmt.ago(p.deployedAt) || <span className="text-mute/60">–</span> },
  { key: "site", header: "Production", value: (p) => p.site, mono: true },
  { key: "project", header: "Local project", value: (p) => p.projectName, cell: (p) => <ProjectLink project={p.project} name={p.projectName} /> },
  { key: "domains", header: "Own domains", value: (p) => p.domainCount, align: "right" },
  { key: "branch", header: "Branch", value: (p) => p.branch, mono: true },
  { key: "commit", header: "Last commit", value: (p) => p.commit },
  { key: "framework", header: "Framework", value: (p) => p.framework },
];

const unlistedColumns: Column<VercelUnlisted>[] = [
  { key: "name", header: "Vercel project", value: (u) => u.name || u.id },
  { key: "project", header: "Local project", value: (u) => u.projectName, cell: (u) => <ProjectLink project={u.project} name={u.projectName} /> },
  { key: "dir", header: "Linked folder", value: (u) => u.linkedDir, mono: true },
  { key: "source", header: "Link file", value: (u) => u.linkSource, mono: true },
  { key: "id", header: "Project id", value: (u) => u.id, mono: true },
];

export function VercelScreen() {
  const q = useCall<VercelList>("vercel.projects");
  const d = q.data;
  // A production site that failed to build comes first; the rest stay newest first.
  const rows = [...(d?.projects ?? [])].sort((a, b) => Number(b.state === "ERROR") - Number(a.state === "ERROR"));
  const failed = rows.filter((p) => p.state === "ERROR").length;
  return (
    <Page
      title="Vercel"
      sub="What is live for each project that ships to Vercel, and the local folder it deploys from."
      actions={d?.available === false ? undefined : [readAgain("vercel.projects")]}
    >
      <Section
        title={d?.available ? `${rows.length} projects` : "Projects"}
        note={
          d?.available ? (
            <span>
              {failed ? `${failed} failed · ` : null}
              {d.team ? `team ${d.team} · ` : null}
              <ReadNote at={d.readAt} cachedAt={d.cachedAt} command={d.readWith} />
            </span>
          ) : undefined
        }
      >
        {q.isLoading ? (
          <Loading what="Asking Vercel for your projects" />
        ) : q.error ? (
          <Problem error={q.error} retry={() => q.refetch()} />
        ) : d?.available === false ? (
          <Unavailable off={d} />
        ) : (
          <DataTable
            rows={rows}
            columns={filled(rows, columns)}
            rowKey={(p) => p.id}
            rowTo={(p) => `/vercel/${fmt.enc(p.id)}`}
            tone={(p) => (p.state === "ERROR" ? "stop" : undefined)}
            projectOf={(p) => p.project}
            empty={{ title: "This Vercel team has no projects", body: <>Deploy a folder with <Mono>vercel</Mono> and it shows here.</> }}
          />
        )}
      </Section>
      {d?.unlisted?.length ? (
        <Section title="Linked folders this account did not list" note="Their link file names a project in another team, or one that was deleted">
          <DataTable
            rows={d.unlisted}
            columns={unlistedColumns}
            rowKey={(u) => u.linkedDir}
            rowTo={(u) => `/projects/${fmt.enc(u.project)}`}
            projectOf={(u) => u.project}
          />
        </Section>
      ) : null}
    </Page>
  );
}
