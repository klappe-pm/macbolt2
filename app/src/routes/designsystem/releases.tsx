import { useParams, useSearchParams } from "react-router-dom";
import {
  ActionButton, Bars, CodeEditor, DataTable, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Source, Split, Tag, fmt, useCall,
  type Column, type FieldRow,
} from "@/components/bolt";
import { filled } from "../filled";
import { when } from "../when";
import { releaseColumns } from "./overview";
import { CheckState, commitColumns, projectTo, releaseTo, rowTone, upgradeAction } from "./shared";
import type { Commits, ProjectRow, Releases, Status } from "./types";

const crumbs = [{ to: "/components", label: "Design system" }];
const dash = <span className="text-mute/60">–</span>;

function compare(a: string, b: string) {
  return a.localeCompare(b, undefined, { numeric: true });
}

/** The releases a project on `after` is behind by: newer than it, and no newer than the latest release, as the core counts Behind. */
export function releasesAfter<T extends { version: string }>(rows: T[], after: string, latest: string | null | undefined): T[] {
  return rows.filter((r) => compare(r.version, after) > 0 && (!latest || compare(r.version, latest) <= 0));
}

/** The commits of one day in the design system checkout, one part of it or one project's design files: what one bar of a chart counts. */
export function DayCommits({ day, part, id, clearTo }: { day: string; part?: string; id?: string; clearTo: string }) {
  const q = useCall<Commits>("ds.commits", { day, ...(part ? { part } : {}), ...(id ? { id } : {}) });
  return (
    <Section title={`Commits on ${fmt.day(day)}`} note={q.data?.cwd ? <Mono>{q.data.cwd}</Mono> : undefined} actions={[{ label: "Every day", kind: "nav", to: clearTo }]}>
      {q.isLoading ? (
        <Loading what={`Reading the commits of ${day}`} />
      ) : q.error ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : q.data && !q.data.available ? (
        <Empty title={q.data.reason ?? "The design system checkout was not found"} body={q.data.fix} />
      ) : (
        <DataTable id="ds.dayCommits"
          rows={q.data?.commits ?? []}
          columns={commitColumns}
          rowKey={(c) => c.hash}
          searchable={false}
          empty={{ title: `No commits on ${fmt.day(day)}`, body: "The chart counts author dates from git log; this day has none." }}
        />
      )}
    </Section>
  );
}

export function ReleasesScreen() {
  const q = useCall<Releases>("ds.releases");
  const [params, setParams] = useSearchParams();
  const day = params.get("day");
  const after = params.get("after");
  const d = q.data;
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value == null) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };
  // `?after=<version>`: the releases a project on that version is behind by.
  const rows = d?.releases ?? [];
  const shown = after ? releasesAfter(rows, after, d?.latest) : rows;
  // "Every day" closes the day and keeps the rest of the address, such as ?after= from a project's Behind link.
  const everyDay = (() => {
    const next = new URLSearchParams(params);
    next.delete("day");
    const rest = next.toString();
    return rest ? `/components/releases?${rest}` : "/components/releases";
  })();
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
          {day ? (
            <DayCommits day={day} clearTo={everyDay} />
          ) : (
            <Section title="Work on the design system by day" note={d.system ? <Source value={d.system.path} className="font-mono text-xs break-all" /> : undefined}>
              {d.commitsByDay.length ? (
                <Bars data={d.commitsByDay} series={[{ key: "commits", label: "Commits" }]} height={180} onPick={(row) => setParam("day", String(row.day))} />
              ) : (
                <Empty title="No commits in the last 90 days" body="git log has no commits in the design system checkout in that time." />
              )}
            </Section>
          )}
          <Section
            title={after ? `Releases after ${after}` : "Releases"}
            note={
              after ? (
                <>
                  {shown.length} {shown.length === 1 ? "release" : "releases"} between {after} and the latest · <Go to="/components/releases">All releases</Go>
                </>
              ) : d.changelogFile ? (
                <Source value={d.changelogFile} className="font-mono text-xs break-all" />
              ) : undefined
            }
          >
            <DataTable
              id="ds.releases"
              rows={shown}
              columns={filled(shown, releaseColumns)}
              rowKey={(r) => r.version}
              rowTo={(r) => releaseTo(r.version)}
              searchable={false}
              empty={
                after
                  ? { title: `Nothing is newer than ${after}`, body: "That is the latest release, or one the changelog does not know.", action: { label: "All releases", kind: "nav", to: "/components/releases" } }
                  : { title: "No releases yet", body: "Releases are the files in the design system's releases folder and the versions in its changelog." }
              }
            />
          </Section>
        </>
      )}
    </Page>
  );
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
  const repo = q.data?.system?.repo;
  const adopted = (status.data?.projects ?? []).filter((p) => p.adopted);
  const on = adopted.filter((p) => p.version === version);
  const older = adopted.filter((p) => p.version && compare(p.version, version) < 0);
  // The release answer counts its projects itself; the list of them waits for ds.status, and a count of 0 must not show meanwhile.
  const onCount = status.data ? on.length : r.projects;
  const canUpgrade = !!r.file;
  const fields: FieldRow[] = [
    { field: "Version", value: r.version, source: q.data?.changelogFile ?? undefined },
    { field: "Latest", value: r.latest ? <Tag tone="go">Latest</Tag> : "No", source: q.data?.releasesDir ?? undefined },
    { field: "Released", value: r.date ? when(r.date) : "Not known", source: r.dateFrom },
    {
      field: "Release file",
      value: r.path ? <Mono>{r.file}</Mono> : "Not kept (only the latest release file is in the checkout)",
      source: r.path ?? q.data?.releasesDir ?? undefined,
    },
    { field: "Size", value: r.size != null ? fmt.bytes(r.size) : dash, source: r.path ?? undefined },
    { field: "Kind of change", value: r.sections || dash, source: q.data?.changelogFile ?? undefined },
    { field: "Breaking", value: r.breaking ? <Tag tone="warn">Has breaking changes</Tag> : "No", source: q.data?.changelogFile ?? undefined },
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
    { key: "version", header: "Version", value: (p) => p.version, mono: true, cell: (p) => (p.version ? <Go to={releaseTo(p.version)}>{p.version}</Go> : dash) },
    { key: "stale", header: "Files", value: (p) => p.check ?? "unknown", cell: (p) => <CheckState row={p} /> },
    { key: "preset", header: "Preset", value: (p) => p.preset },
    { key: "lastSync", header: "Last sync", value: (p) => p.lastSync, cell: (p) => (p.lastSync ? fmt.ago(p.lastSync) : dash) },
  ];
  return (
    <Page title={`Release ${r.version}`} sub={`${r.date ? `Released ${fmt.ago(r.date)}. ` : ""}${onCount === 1 ? "1 project is" : `${onCount} projects are`} on it${status.data && older.length ? `, ${older.length} on older versions` : ""}.`} crumbs={all}>
      <Split
        main={
          <>
            <Section title="Release">
              <FieldTable rows={fields} />
            </Section>
            <Section title="Release notes" note={q.data?.changelogFile ? <Source value={q.data.changelogFile} className="font-mono text-xs break-all" /> : undefined}>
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
            <Section title="Projects on this version" note={`${onCount}`}>
              {status.isLoading ? (
                <Loading what="Checking every project" />
              ) : status.error ? (
                <Problem error={status.error} retry={() => status.refetch()} />
              ) : (
                <DataTable id="ds.release.on"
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
              ) : status.error ? (
                <Problem error={status.error} retry={() => status.refetch()} />
              ) : (
                <DataTable id="ds.release.older"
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
