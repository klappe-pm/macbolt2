import { useNavigate, useParams } from "react-router-dom";
import {
  ActionButton, Bars, CodeEditor, DataTable, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Split, Tag, fmt, useCall,
  type Column, type FieldRow,
} from "@/components/bolt";
import { filled } from "../filled";
import { when } from "../when";
import { releaseColumns } from "./overview";
import { CheckState, projectTo, releaseTo, rowTone, upgradeAction } from "./shared";
import type { ProjectRow, Releases, Status } from "./types";

const crumbs = [{ to: "/components", label: "Design system" }];
const dash = <span className="text-mute/60">–</span>;

export function ReleasesScreen() {
  const navigate = useNavigate();
  const q = useCall<Releases>("ds.releases");
  const d = q.data;
  return (
    <Page
      title="Releases"
      sub={d?.available ? `Every version of @klappe/design-system. ${d.latest ?? "None"} is the one projects should be on.` : "Every version of the design system."}
      crumbs={crumbs}
    >
      {q.isLoading ? (
        <Loading what="Reading the releases" />
      ) : q.error ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : !d?.available ? (
        <Empty title={d?.reason ?? "The design system checkout was not found"} body={d?.fix} action={{ label: "Back to the design system", kind: "nav", to: "/components" }} />
      ) : (
        <>
          <Section title="Work on the design system by day" note={d.system ? <Mono>{d.system.path}</Mono> : undefined}>
            {d.commitsByDay.length ? (
              <Bars data={d.commitsByDay} series={[{ key: "commits", label: "Commits" }]} height={180} />
            ) : (
              <Empty title="No commits found" body="git log returned nothing for the design system checkout." />
            )}
          </Section>
          <Section title="Releases" note={d.changelogFile ? <Mono>{d.changelogFile}</Mono> : undefined}>
            <DataTable
              rows={d.releases}
              columns={filled(d.releases, releaseColumns)}
              rowKey={(r) => r.version}
              rowTo={(r) => releaseTo(r.version)}
              searchable={false}
              empty={{ title: "No releases yet", body: "Releases are the files in the design system's releases folder and the versions in its changelog." }}
            />
          </Section>
        </>
      )}
    </Page>
  );
}

function compare(a: string, b: string) {
  return a.localeCompare(b, undefined, { numeric: true });
}

export function ReleaseScreen() {
  const version = fmt.dec(useParams().version);
  const q = useCall<Releases>("ds.releases");
  const status = useCall<Status>("ds.status");
  const all = [...crumbs, { to: "/components/releases", label: "Releases" }];
  if (q.isLoading) {
    return (
      <Page title={version} crumbs={all}>
        <Loading what="Reading this release" />
      </Page>
    );
  }
  if (q.error) {
    return (
      <Page title={version} crumbs={all}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }
  const r = q.data?.releases.find((x) => x.version === version);
  if (!r) {
    return (
      <Page title={version} crumbs={all}>
        <Empty
          title={`There is no release ${version}`}
          body={q.data?.reason ?? "It is not in the design system's changelog or its releases folder."}
          action={{ label: "All releases", kind: "nav", to: "/components/releases" }}
        />
      </Page>
    );
  }
  const adopted = (status.data?.projects ?? []).filter((p) => p.adopted);
  const on = adopted.filter((p) => p.version === version);
  const older = adopted.filter((p) => p.version && compare(p.version, version) < 0);
  const canUpgrade = !!r.file;
  const fields: FieldRow[] = [
    { field: "Version", value: r.latest ? <>{r.version} <Tag tone="go">Latest</Tag></> : r.version, source: q.data?.changelogFile },
    { field: "Released", value: r.date ? when(r.date) : "Not known", source: r.dateFrom },
    { field: "Release file", value: r.path ? <Mono>{r.path}</Mono> : "Not kept (only the latest release file is in the checkout)", source: q.data?.releasesDir },
    { field: "Size", value: r.size != null ? fmt.bytes(r.size) : dash },
    { field: "Kind of change", value: r.sections || dash },
    { field: "Breaking", value: r.breaking ? <Tag tone="warn">Has breaking changes</Tag> : "No" },
    { field: "Projects on it", value: on.length },
    { field: "Projects on older versions", value: older.length },
  ];
  const columns: Column<ProjectRow>[] = [
    { key: "project", header: "Project", value: (p) => p.projectName, cell: (p) => <Go to={projectTo(p.project)}>{p.projectName}</Go> },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      cell: (p) =>
        p.version !== version && canUpgrade ? <ActionButton action={upgradeAction(p, version)} /> : <ActionButton action={{ label: "Open", kind: "nav", to: projectTo(p.project) }} />,
    },
    { key: "version", header: "Version", value: (p) => p.version, mono: true },
    { key: "stale", header: "Files", value: (p) => p.check ?? "unknown", cell: (p) => <CheckState row={p} /> },
    { key: "preset", header: "Preset", value: (p) => p.preset },
    { key: "lastSync", header: "Last sync", value: (p) => p.lastSync, cell: (p) => (p.lastSync ? fmt.ago(p.lastSync) : dash) },
  ];
  return (
    <Page title={`Release ${r.version}`} sub={`${r.date ? `Released ${fmt.ago(r.date)}. ` : ""}${on.length === 1 ? "1 project is" : `${on.length} projects are`} on it${older.length ? `, ${older.length} on older versions` : ""}.`} crumbs={all}>
      <Split
        main={
          <>
            <Section title="Release">
              <FieldTable rows={fields} />
            </Section>
            <Section title="Release notes" note={q.data?.changelogFile ? <Mono>{q.data.changelogFile}</Mono> : undefined}>
              {r.notes ? (
                <CodeEditor value={r.notes} language="markdown" readOnly height={`${Math.min(480, Math.max(80, r.notes.split("\n").reduce((n, line) => n + 1 + Math.floor(line.length / 60), 0) * 15 + 24))}px`} />
              ) : (
                <Empty title="No notes for this version" body="CHANGELOG.md has no entry under this version." />
              )}
            </Section>
          </>
        }
        side={
          <>
            <Section title="Projects on this version" note={`${on.length}`}>
              {status.isLoading ? (
                <Loading what="Checking every project" />
              ) : status.error ? (
                <Problem error={status.error} retry={() => status.refetch()} />
              ) : (
                <DataTable
                  rows={on}
                  columns={filled(on, columns.filter((c) => !["version", "preset"].includes(c.key)))}
                  rowKey={(p) => p.project}
                  rowTo={(p) => projectTo(p.project)}
                  projectOf={(p) => p.project}
                  tone={rowTone}
                  searchable={false}
                  empty={{ title: "No project is on this version", action: { label: "See all projects", kind: "nav", to: "/components" } }}
                />
              )}
            </Section>
            <Section title="Projects on older versions" note={!older.length ? undefined : canUpgrade ? "can upgrade to this one" : "this release file is not in the checkout"}>
              {status.isLoading ? (
                <Loading what="Checking every project" />
              ) : (
                <DataTable
                  rows={older}
                  columns={columns}
                  rowKey={(p) => p.project}
                  rowTo={(p) => projectTo(p.project)}
                  projectOf={(p) => p.project}
                  tone={() => "warn"}
                  searchable={false}
                  empty={{ title: "No project is on an older version", body: "Every project that uses the design system is on this version or a newer one." }}
                />
              )}
            </Section>
          </>
        }
      />
    </Page>
  );
}
