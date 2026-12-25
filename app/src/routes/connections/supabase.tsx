import { useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Actions, Bars, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Status, fmt, useCall,
  type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode,
} from "@/components/bolt";
import { filled } from "../filled";
import { when } from "../when";
import { Anchor, ProjectLink, ReadNote, Source, Suggested, Unavailable, localDay, readAgain, useFilters, useScrollToHash, yesNo } from "./shared";
import type { Migration, SupabaseBranch, SupabaseDetail, SupabaseFunction, SupabaseList, SupabaseLocal, SupabaseProject } from "./types";

const health = (p: { healthy: boolean; statusLabel: string }) => <Status tone={p.healthy ? "go" : "warn"}>{p.statusLabel}</Status>;

/** The command every fact on the list came from. */
const LIST_WITH = "supabase projects list --output json";

const columns: Column<SupabaseProject>[] = [
  { key: "name", header: "Project", value: (p) => p.name ?? p.ref },
  { key: "suggested", header: "Suggested", plain: true, value: (p) => p.suggested.label, cell: (p) => <Suggested action={p.suggested} project={p.project} /> },
  { key: "state", header: "State", value: (p) => p.statusLabel, cell: health },
  { key: "ref", header: "Ref", value: (p) => p.ref, mono: true },
  { key: "region", header: "Region", value: (p) => p.region },
  { key: "project", header: "Local project", value: (p) => p.projectName, cell: (p) => <ProjectLink project={p.project} name={p.projectName} /> },
  {
    key: "migrations",
    header: "Migrations",
    value: (p) => p.localMigrations,
    align: "right",
    cell: (p) => (p.localMigrations ? <Go to={`/supabase/${fmt.enc(p.ref)}#migrations`}>{p.localMigrations}</Go> : <span className="text-mute/60">–</span>),
  },
  { key: "postgres", header: "Postgres", value: (p) => p.postgres, mono: true },
  { key: "created", header: "Created", value: (p) => p.createdAt, cell: (p) => fmt.ago(p.createdAt) },
  { key: "managed", header: "Billed through", value: (p) => (p.viaVercel ? "Vercel" : "Supabase") },
];

/** Migrations written per day, with the quiet days in between, so the axis is true to time. */
export function migrationDays(rows: Migration[]): { day: string; files: number }[] {
  const days = rows.map((m) => localDay(m.writtenAt)).filter(Boolean).sort();
  if (!days.length) return [];
  const out: { day: string; files: number }[] = [];
  const at = new Date(`${days[0]}T12:00:00`);
  for (let day = days[0]; day <= days[days.length - 1] && out.length < 730; ) {
    out.push({ day, files: days.filter((d) => d === day).length });
    at.setDate(at.getDate() + 1);
    day = localDay(at.toISOString());
  }
  return out;
}

const localColumns: Column<SupabaseLocal>[] = [
  { key: "dir", header: "Folder", value: (l) => l.dirShown, mono: true },
  { key: "suggested", header: "Suggested", plain: true, value: (l) => l.suggested.label, cell: (l) => <Suggested action={l.suggested} project={l.project} /> },
  { key: "project", header: "Project", value: (l) => l.projectName, cell: (l) => <ProjectLink project={l.project} name={l.projectName} /> },
  { key: "local", header: "Local name", value: (l) => l.localId },
  { key: "migrations", header: "Migrations", value: (l) => l.migrations, align: "right" },
  { key: "source", header: "Config file", value: (l) => l.source, cell: (l) => <Source of={l.source} project={l.project} /> },
];

export function SupabaseScreen() {
  const q = useCall<SupabaseList>("supabase.projects");
  const d = q.data;
  const rows = d?.projects ?? [];
  return (
    <Page
      title="Supabase"
      sub="The hosted databases behind your projects, and the local folder each one belongs to."
      actions={d?.available === false ? undefined : [readAgain("supabase.projects")]}
    >
      <Section title={d?.available ? `${rows.length} hosted projects` : "Hosted projects"} note={d?.available ? <ReadNote at={d.readAt} cachedAt={d.cachedAt} command={d.readWith} /> : undefined}>
        {q.isLoading ? (
          <Loading what="Asking Supabase for your projects" />
        ) : q.error ? (
          <Problem error={q.error} retry={() => q.refetch()} />
        ) : d?.available === false ? (
          <Unavailable off={d} />
        ) : (
          <DataTable id="supabase"
            rows={rows}
            columns={columns}
            rowKey={(p) => p.ref}
            rowTo={(p) => `/supabase/${fmt.enc(p.ref)}`}
            tone={(p) => (p.healthy ? undefined : "warn")}
            projectOf={(p) => p.project}
            empty={{ title: "This Supabase account has no projects", body: "Create one at supabase.com and it shows here." }}
          />
        )}
      </Section>
      {d?.local?.length ? (
        <Section title="Local Supabase folders with no hosted project" note="They run a local database only until they are linked">
          <DataTable id="supabase.local" rows={d.local} columns={localColumns} rowKey={(l) => l.dir} rowTo={(l) => `/projects/${fmt.enc(l.project)}`} projectOf={(l) => l.project} />
        </Section>
      ) : null}
    </Page>
  );
}

/** The dashboard page for a project, or for one of its edge functions. The core checks the function is one it listed. */
const openDashboard = (p: SupabaseProject, label = "Open dashboard", fn?: string): ActionDef => ({
  label,
  kind: "launch",
  cmd: "supabase.open",
  args: fn ? { ref: p.ref, function: fn } : { ref: p.ref },
  project: p.project ?? undefined,
});

/** The same shape the core's `checked_ref` accepts, so a branch's own dashboard is offered only when the core will open it. */
const REF = /^[a-z]{20}$/;

/** A branch's own dashboard page when it has a ref of its own; else the project's, and the label says so. */
const openBranch = (p: SupabaseProject, b: SupabaseBranch): ActionDef =>
  b.ref && b.ref !== p.ref && REF.test(b.ref) ? { ...openDashboard(p, "Open branch dashboard"), args: { ref: b.ref } } : openDashboard(p, "Open project dashboard");

function branchColumns(p: SupabaseProject, listed: Set<string>): Column<SupabaseBranch>[] {
  return [
    { key: "name", header: "Branch", value: (b) => b.name, cell: (b) => (b.ref && b.ref !== p.ref && listed.has(b.ref) ? <Go to={`/supabase/${fmt.enc(b.ref)}`}>{b.name}</Go> : b.name) },
    { key: "suggested", header: "Suggested", plain: true, value: (b) => openBranch(p, b).label, cell: (b) => <Actions actions={[openBranch(p, b)]} /> },
    { key: "default", header: "Main", value: (b) => yesNo(b.isDefault) },
    { key: "git", header: "Git branch", value: (b) => b.gitBranch, mono: true },
    { key: "health", header: "State", value: (b) => b.health },
    { key: "status", header: "Last step", value: (b) => b.status?.replace(/_/g, " ").toLowerCase() },
    { key: "persistent", header: "Kept", value: (b) => yesNo(b.persistent) },
    { key: "ref", header: "Ref", value: (b) => b.ref, mono: true },
    { key: "updated", header: "Changed", value: (b) => b.updatedAt, cell: (b) => fmt.ago(b.updatedAt) },
  ];
}

function functionColumns(p: SupabaseProject): Column<SupabaseFunction>[] {
  return [
    { key: "slug", header: "Function", value: (f) => f.slug, mono: true },
    { key: "suggested", header: "Suggested", plain: true, value: () => "Open on dashboard", cell: (f) => <Actions actions={[openDashboard(p, "Open on dashboard", f.slug)]} /> },
    { key: "status", header: "State", value: (f) => f.status?.toLowerCase() },
    { key: "version", header: "Version", value: (f) => f.version, align: "right" },
    { key: "jwt", header: "Needs sign-in", value: (f) => yesNo(f.verifyJwt) },
    { key: "updated", header: "Changed", value: (f) => f.updatedAt, cell: (f) => fmt.ago(f.updatedAt) },
  ];
}

/** Opens the migration file in the editor. A change, not a launch: the file is under the project, so no context is asked for. */
const openFile = (m: Migration): ActionDef => ({ label: "Open file", kind: "change", cmd: "inspect.open", args: { path: m.path }, project: m.project ?? undefined, tone: "plain" });

const migrationColumns: Column<Migration>[] = [
  { key: "name", header: "Migration", value: (m) => m.name },
  { key: "suggested", header: "Suggested", plain: true, value: () => "Open file", cell: (m) => <Actions actions={[openFile(m)]} /> },
  { key: "written", header: "Written", value: (m) => m.writtenAt, cell: (m) => (m.writtenAt ? fmt.dateTime(m.writtenAt) : "") },
  { key: "version", header: "Version", value: (m) => m.version, mono: true },
  { key: "size", header: "Size", value: (m) => m.bytes, cell: (m) => fmt.bytes(m.bytes), align: "right" },
  { key: "path", header: "File", value: (m) => m.path, cell: (m) => <Source of={m.path} project={m.project} /> },
];

const crumbs = [{ to: "/supabase", label: "Supabase" }];

/** A sub-list the CLI would not give: the value is the state ("Not read"), and the CLI's words are its source, not its value. */
function notRead(field: string, note: string | null | undefined, none: string, command: string, again: ActionDef): FieldRow {
  if (!note) return { field, value: none, source: <Mono>{command}</Mono> };
  return { field, value: "Not read", source: <span className="break-words">{note}</span>, action: again };
}

export function SupabaseProjectScreen() {
  const ref = fmt.dec(useParams().id);
  const navigate = useNavigate();
  const { get, set } = useFilters();
  const day = get("day");
  const file = get("file");
  const q = useCall<SupabaseDetail>("supabase.get", { ref });
  const list = useCall<SupabaseList>("supabase.projects");
  const d = q.data;
  const p = d?.project;
  useScrollToHash(!!p);
  const listed = useMemo(() => new Set((list.data?.projects ?? []).map((x) => x.ref)), [list.data]);
  const flow = useMemo(() => {
    if (!p) return { nodes: [] as FlowNode[], edges: [] as FlowEdge[] };
    const nodes: FlowNode[] = [
      p.project
        ? { id: "local", label: p.projectName ?? "Local project", detail: `named in ${p.linkSource?.split("/").pop() ?? "its folder"}`, col: 0, row: 0 }
        : { id: "local", label: "No local folder", detail: "nothing on this Mac names it", tone: "warn", col: 0, row: 0 },
      { id: "hosted", label: p.name ?? p.ref, detail: `${p.region ?? ""} · ${p.statusLabel}`, tone: p.healthy ? "go" : "warn", col: 1, row: 0 },
      { id: "api", label: "API address", detail: "what the app calls", col: 2, row: 0 },
    ];
    const edges: FlowEdge[] = [
      { from: "local", to: "hosted" },
      { from: "hosted", to: "api" },
    ];
    if (p.viaVercel) {
      nodes.push({ id: "vercel", label: "Vercel", detail: "created it and bills it", col: 0, row: 1 });
      edges.push({ from: "vercel", to: "hosted" });
    }
    return { nodes, edges };
  }, [p]);

  if (q.isLoading) {
    return (
      <Page title="Supabase project" crumbs={crumbs}>
        <Loading what="Asking Supabase about this project" />
      </Page>
    );
  }
  if (q.error || !d) {
    return (
      <Page title="Supabase project" crumbs={crumbs}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }
  if (d.available === false) {
    return (
      <Page title="Supabase project" crumbs={crumbs}>
        <Unavailable off={d} />
      </Page>
    );
  }
  if (d.found === false || !p) {
    return (
      <Page title={ref} sub="Not in the signed-in account" crumbs={crumbs}>
        <Empty
          title={d.reason ?? `The signed-in Supabase account does not list a project ${ref}`}
          body="It may be a branch of another project, or a project in an organisation this account cannot see."
          action={{ label: "Open on the dashboard", kind: "launch", cmd: "supabase.open", args: { ref } }}
        />
      </Page>
    );
  }

  const here = `/supabase/${fmt.enc(p.ref)}`;
  const readAgainAction = readAgain("supabase.get", { ref: p.ref }, ["supabase"]);
  const dashboard = openDashboard(p);
  const listSource = <Mono>{LIST_WITH}</Mono>;
  const allMigrations = d.migrations ?? [];
  const migrations = day ? allMigrations.filter((m) => localDay(m.writtenAt) === day) : file ? allMigrations.filter((m) => m.file === file) : allMigrations;
  const days = migrationDays(allMigrations);
  const fields: FieldRow[] = [
    { field: "State", value: health(p), source: listSource, action: dashboard },
    { field: "Ref", value: <Mono>{p.ref}</Mono>, source: listSource },
    { field: "Region", value: p.region ?? "", source: listSource },
    { field: "API address", value: <Mono>{p.apiUrl}</Mono>, source: listSource },
    { field: "Postgres", value: p.postgres ?? "", source: listSource },
    { field: "Created", value: when(p.createdAt), source: listSource },
    { field: "Billed through", value: p.viaVercel ? "Vercel (created from the Vercel integration)" : "Supabase", source: listSource },
    {
      field: "Local project",
      value: p.project ? <ProjectLink project={p.project} name={p.projectName} /> : "No folder on this Mac names this project",
      source: p.linkSource ? <Source of={p.linkSource} project={p.project} /> : <Mono>supabase/.temp/project-ref and supabase/config.toml in each project</Mono>,
    },
    { field: "Found in", value: p.linkedDir ? <Source of={p.linkedDir} project={p.project} /> : "", source: p.linkSource ? <Source of={p.linkSource} project={p.project} /> : undefined },
    {
      field: "Migrations",
      value: allMigrations.length ? <Go to={`${here}#migrations`}>{allMigrations.length === 1 ? "1 file on this Mac" : `${allMigrations.length} files on this Mac`}</Go> : "None on this Mac",
      source: p.linkedDir ? <Source of={`${p.linkedDir}/supabase/migrations`} project={p.project} /> : undefined,
    },
    ...(d.branches?.length
      ? [{ field: "Branches", value: <Go to={`${here}#branches`}>{`${d.branches.length} branches`}</Go>, source: <Mono>supabase branches list</Mono> }]
      : [notRead("Branches", d.branchesNote, "None, only the main database", "supabase branches list", readAgainAction)]),
    ...(d.functions?.length
      ? [{ field: "Edge functions", value: <Go to={`${here}#functions`}>{`${d.functions.length} deployed`}</Go>, source: <Mono>supabase functions list</Mono> }]
      : [notRead("Edge functions", d.functionsNote, "None deployed", "supabase functions list", readAgainAction)]),
    { field: "Keys", value: "Not read", source: "MacBolt never asks Supabase for API keys or the database password", action: { ...dashboard, label: "Open dashboard" } },
  ];

  const filteredTitle = day ? `Migrations written on ${fmt.day(day)}` : file ? `Migration ${file}` : "Local migration files";

  return (
    <Page title={p.name ?? p.ref} sub={`${p.statusLabel} in ${p.region ?? "an unknown region"}`} crumbs={crumbs} actions={[{ ...dashboard, tone: "primary" }, readAgainAction]}>
      <Anchor id="project">
        <Section title="Project" note={<ReadNote at={d.readAt} cachedAt={d.cachedAt} command={LIST_WITH} />}>
          <FieldTable rows={fields} />
        </Section>
      </Anchor>
      <Section title="How it connects" note="Pick a box to go to it">
        <Flow
          nodes={flow.nodes}
          edges={flow.edges}
          height={p.viaVercel ? 210 : 150}
          onPick={(node) => {
            if (node === "local" && p.project) navigate(`/projects/${fmt.enc(p.project)}`);
            else if (node === "vercel") navigate("/vercel");
            else navigate(`${here}#project`);
          }}
        />
      </Section>
      {d.branches?.length ? (
        <Anchor id="branches">
          <Section title="Branches" note={<Mono>supabase branches list</Mono>}>
            <DataTable id="supabase.branches"
              rows={d.branches}
              columns={filled(d.branches, branchColumns(p, listed))}
              rowKey={(b) => b.id}
              rowTo={(b) => (b.ref && b.ref !== p.ref && listed.has(b.ref) ? `/supabase/${fmt.enc(b.ref)}` : undefined)}
            />
          </Section>
        </Anchor>
      ) : null}
      {d.functions?.length ? (
        <Anchor id="functions">
          <Section title="Edge functions" note={<Mono>supabase functions list</Mono>}>
            <DataTable id="supabase.functions" rows={d.functions} columns={filled(d.functions, functionColumns(p))} rowKey={(f) => f.slug} />
          </Section>
        </Anchor>
      ) : null}
      <Anchor id="migrations">
        <Section
          title={filteredTitle}
          note={allMigrations.length ? <span>{`${migrations.length}${day || file ? ` of ${allMigrations.length}` : ""} in `}<Source of={`${p.linkedDir}/supabase/migrations`} project={p.project} /></span> : undefined}
          actions={day || file ? [{ label: "Show all", kind: "nav", to: here }] : undefined}
        >
          {allMigrations.length ? (
            <>
              {days.length > 1 && !file ? (
                <Bars data={days as never} xKey="day" series={[{ key: "files", label: "Migrations written" }]} height={150} onPick={(row) => row.day && set({ day: String(row.day), file: null })} />
              ) : null}
              <DataTable id="supabase.migrations"
                rows={migrations}
                columns={filled(migrations, migrationColumns)}
                rowKey={(m) => m.file}
                rowTo={(m) => (file === m.file ? undefined : `${here}?file=${fmt.enc(m.file)}`)}
                empty={{ title: day ? "No migration was written that day" : "No migration file has that name", action: { label: "Show all", kind: "nav", to: here } }}
              />
            </>
          ) : (
            <Empty
              title="No migration files on this Mac for this project"
              body={p.project ? "The folder that names this project has no supabase/migrations folder." : "No local folder is linked to it."}
            />
          )}
          {d.remoteMigrations && !d.remoteMigrations.available ? (
            <div className="border-b border-hair px-4 py-1.5 text-xs text-mute">
              {d.remoteMigrations.reason} To compare by hand, run <Mono>{d.remoteMigrations.fix}</Mono>
            </div>
          ) : null}
        </Section>
      </Anchor>
    </Page>
  );
}
