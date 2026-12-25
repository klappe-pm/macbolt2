import { useMemo } from "react";
import { useParams } from "react-router-dom";
import {
  Bars, DataTable, Empty, FieldTable, Flow, Loading, Mono, Page, Problem, Section, Status, fmt, useCall,
  type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode,
} from "@/components/bolt";
import { filled } from "../filled";
import { when } from "../when";
import { ProjectLink, ReadNote, Suggested, Unavailable, localDay, readAgain, yesNo } from "./shared";
import type { Migration, SupabaseBranch, SupabaseDetail, SupabaseFunction, SupabaseList, SupabaseLocal, SupabaseProject } from "./types";

const health = (p: { healthy: boolean; statusLabel: string }) => <Status tone={p.healthy ? "go" : "warn"}>{p.statusLabel}</Status>;

const columns: Column<SupabaseProject>[] = [
  { key: "name", header: "Project", value: (p) => p.name ?? p.ref },
  { key: "suggested", header: "Suggested", plain: true, value: (p) => p.suggested.label, cell: (p) => <Suggested action={p.suggested} project={p.project} /> },
  { key: "state", header: "State", value: (p) => p.statusLabel, cell: health },
  { key: "ref", header: "Ref", value: (p) => p.ref, mono: true },
  { key: "region", header: "Region", value: (p) => p.region },
  { key: "project", header: "Local project", value: (p) => p.projectName, cell: (p) => <ProjectLink project={p.project} name={p.projectName} /> },
  { key: "migrations", header: "Migrations", value: (p) => p.localMigrations, align: "right" },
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
  { key: "source", header: "Config file", value: (l) => l.source, mono: true },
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
          <DataTable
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
          <DataTable
            rows={d.local}
            columns={localColumns}
            rowKey={(l) => l.dir}
            rowTo={(l) => `/projects/${fmt.enc(l.project)}`}
            projectOf={(l) => l.project}
          />
        </Section>
      ) : null}
    </Page>
  );
}

const branchColumns: Column<SupabaseBranch>[] = [
  { key: "name", header: "Branch", value: (b) => b.name },
  { key: "default", header: "Main", value: (b) => yesNo(b.isDefault) },
  { key: "git", header: "Git branch", value: (b) => b.gitBranch, mono: true },
  { key: "health", header: "State", value: (b) => b.health },
  { key: "status", header: "Last step", value: (b) => b.status?.replace(/_/g, " ").toLowerCase() },
  { key: "persistent", header: "Kept", value: (b) => yesNo(b.persistent) },
  { key: "ref", header: "Ref", value: (b) => b.ref, mono: true },
  { key: "updated", header: "Changed", value: (b) => b.updatedAt, cell: (b) => fmt.ago(b.updatedAt) },
];

const functionColumns: Column<SupabaseFunction>[] = [
  { key: "slug", header: "Function", value: (f) => f.slug, mono: true },
  { key: "status", header: "State", value: (f) => f.status?.toLowerCase() },
  { key: "version", header: "Version", value: (f) => f.version, align: "right" },
  { key: "jwt", header: "Needs sign-in", value: (f) => yesNo(f.verifyJwt) },
  { key: "updated", header: "Changed", value: (f) => f.updatedAt, cell: (f) => fmt.ago(f.updatedAt) },
];

const migrationColumns: Column<Migration>[] = [
  { key: "name", header: "Migration", value: (m) => m.name },
  { key: "written", header: "Written", value: (m) => m.writtenAt, cell: (m) => (m.writtenAt ? fmt.dateTime(m.writtenAt) : "") },
  { key: "version", header: "Version", value: (m) => m.version, mono: true },
  { key: "size", header: "Size", value: (m) => m.bytes, cell: (m) => fmt.bytes(m.bytes), align: "right" },
  { key: "path", header: "File", value: (m) => m.path, mono: true },
];

const crumbs = [{ to: "/supabase", label: "Supabase" }];

export function SupabaseProjectScreen() {
  const ref = fmt.dec(useParams().id);
  const q = useCall<SupabaseDetail>("supabase.get", { ref });
  const d = q.data;
  const p = d?.project;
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
  if (d.available === false || !p) {
    return (
      <Page title="Supabase project" crumbs={crumbs}>
        <Unavailable off={d} />
      </Page>
    );
  }

  const openDashboard: ActionDef = { label: "Open dashboard", kind: "launch", cmd: "supabase.open", args: { ref: p.ref }, project: p.project ?? undefined };
  const fields: FieldRow[] = [
    { field: "State", value: health(p), action: openDashboard },
    { field: "Ref", value: <Mono>{p.ref}</Mono> },
    { field: "Region", value: p.region ?? "" },
    { field: "API address", value: <Mono>{p.apiUrl}</Mono> },
    { field: "Postgres", value: p.postgres ?? "" },
    { field: "Created", value: when(p.createdAt) },
    { field: "Billed through", value: p.viaVercel ? "Vercel (created from the Vercel integration)" : "Supabase" },
    {
      field: "Local project",
      value: p.project ? <ProjectLink project={p.project} name={p.projectName} /> : "No folder on this Mac names this project",
      source: p.linkSource ? <Mono>{p.linkSource}</Mono> : undefined,
    },
    { field: "Found in", value: p.linkedDir ? <Mono>{p.linkedDir}</Mono> : "", source: p.linkSource ? <Mono>{p.linkSource}</Mono> : undefined },
    ...(!d.branches?.length ? [{ field: "Branches", value: d.branchesNote ?? "None, only the main database", source: <Mono>supabase branches list</Mono> }] : []),
    ...(!d.functions?.length ? [{ field: "Edge functions", value: d.functionsNote ?? "None deployed", source: <Mono>supabase functions list</Mono> }] : []),
    { field: "Keys", value: "Not read. MacBolt never asks Supabase for API keys or the database password." },
  ];
  const migrations = d.migrations ?? [];
  const days = migrationDays(migrations);

  return (
    <Page
      title={p.name ?? p.ref}
      sub={`${p.statusLabel} in ${p.region ?? "an unknown region"}`}
      crumbs={crumbs}
      actions={[{ ...openDashboard, tone: "primary" }, readAgain("supabase.get", { ref: p.ref }, ["supabase"])]}
    >
      <Section title="Project" note={<ReadNote at={d.readAt} cachedAt={d.cachedAt} />}>
        <FieldTable rows={fields} />
      </Section>
      <Section title="How it connects">
        <Flow nodes={flow.nodes} edges={flow.edges} height={p.viaVercel ? 210 : 150} />
      </Section>
      {d.branches?.length ? (
        <Section title="Branches" note={<Mono>supabase branches list</Mono>}>
          <DataTable rows={d.branches} columns={filled(d.branches, branchColumns)} rowKey={(b) => b.id} />
        </Section>
      ) : null}
      {d.functions?.length ? (
        <Section title="Edge functions" note={<Mono>supabase functions list</Mono>}>
          <DataTable rows={d.functions} columns={filled(d.functions, functionColumns)} rowKey={(f) => f.slug} />
        </Section>
      ) : null}
      <Section title="Local migration files" note={migrations.length ? `${migrations.length} in ${p.linkedDir}/supabase/migrations` : undefined}>
        {migrations.length ? (
          <>
            {days.length > 1 ? <Bars data={days as never} series={[{ key: "files", label: "Migrations written" }]} height={150} /> : null}
            <DataTable rows={migrations} columns={filled(migrations, migrationColumns)} rowKey={(m) => m.file} />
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
    </Page>
  );
}
