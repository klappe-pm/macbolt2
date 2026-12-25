import { useMemo } from "react";
import { useParams } from "react-router-dom";
import {
  Actions, Bars, DataTable, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Tag, fmt, useCall,
  type ActionDef, type Column, type FieldRow,
} from "@/components/bolt";
import { filled } from "../filled";
import { when } from "../when";
import { Anchor, ProjectLink, ReadNote, Source, Unavailable, localDay, readAgain, useFilters, useScrollToHash, yesNo } from "./shared";
import { deployTone } from "./vercel";
import type { Deployment, EnvName, ProjectDomain, VercelDetail, VercelProject } from "./types";

const crumbs = [{ to: "/vercel", label: "Vercel" }];

export const openDeployment = (p: VercelProject, d: Deployment, label = "Open on Vercel"): ActionDef => ({
  label,
  kind: "launch",
  cmd: "vercel.open",
  args: { id: p.id, what: "deployment", deployment: d.id },
  project: p.project ?? undefined,
  disabled: !d.inspectorUrl,
  reason: "Vercel gave no page for this deployment",
});

export const redeploy = (p: VercelProject, d: Deployment): ActionDef => ({
  label: "Redeploy",
  kind: "change",
  cmd: "vercel.redeploy",
  args: { id: p.id, deployment: d.id },
  tone: "stop",
  refresh: ["vercel"],
});

export const promote = (p: VercelProject, d: Deployment): ActionDef => ({
  label: "Promote",
  kind: "change",
  cmd: "vercel.promote",
  args: { id: p.id, deployment: d.id },
  tone: "stop",
  refresh: ["vercel"],
  disabled: d.state !== "READY" || isLive(p, d),
  reason: isLive(p, d) ? "This is already the production deployment" : "Only a ready deployment can be promoted",
});

/** The part of a deployment's address that tells it apart: "shop-n664gtu6t-acme.vercel.app" is n664gtu6t. */
export function shortName(url: string | null, project: string, id: string): string {
  if (!url) return id;
  const host = url.replace(/\.vercel\.app$/, "");
  const rest = host.startsWith(`${project}-`) ? host.slice(project.length + 1) : "";
  return /^[a-z0-9]{8,10}(?=-|$)/.exec(rest)?.[0] ?? /-(?=[a-z]*\d)([a-z0-9]{9})(?=-|$)/.exec(host)?.[1] ?? host;
}

const HOUR = 3_600_000;
/** The hour a deployment falls in, as the ISO moment the hour starts: the key the by-hour chart and the `?hour=` filter share. */
export const hourOf = (iso: string | null) => (iso ? new Date(Math.floor(Date.parse(iso) / HOUR) * HOUR).toISOString() : "");

/** Deploys per hour, for a project so busy that the newest 300 cover a day or two. */
export function byHour(deployments: Deployment[]) {
  const times = deployments.flatMap((d) => (d.createdAt ? [{ at: Math.floor(Date.parse(d.createdAt) / HOUR), state: d.state }] : []));
  if (!times.length) return [];
  const first = Math.min(...times.map((t) => t.at));
  const last = Math.max(...times.map((t) => t.at));
  const rows = Array.from({ length: last - first + 1 }, (_, i) => ({ hour: new Date((first + i) * HOUR).toISOString(), ready: 0, failed: 0, other: 0 }));
  for (const t of times) rows[t.at - first][t.state === "READY" ? "ready" : t.state === "ERROR" ? "failed" : "other"] += 1;
  return rows;
}

const hourLabel = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", hour: "numeric" });

/** Production or preview: what the deployment was built for. Whether it is the one serving production is the Live column. */
export const targetOf = (d: Deployment) => (d.target === "production" ? "Production" : "Preview");
/** The deployment serving production: the core's answer when it gave one, else the newest production deploy when it went live. */
export const liveId = (p: VercelProject) => (p.liveDeploymentId !== undefined ? p.liveDeploymentId : p.state === "READY" ? p.deploymentId : null);
export const isLive = (p: VercelProject, d: Deployment) => d.state === "READY" && d.id === liveId(p);

/** The source of every deployment fact: the list call that returned it. */
export const deploymentsWith = (projectId: string) => `vercel api '/v6/deployments?projectId=${projectId}&limit=100'`;
export const projectWith = (projectId: string) => `vercel api /v9/projects/${projectId}`;

function deploymentColumns(p: VercelProject): Column<Deployment>[] {
  return [
    { key: "url", header: "Deployment", value: (d) => d.url, cell: (d) => <Mono>{shortName(d.url, p.name, d.id)}</Mono> },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      value: (d) => (d.state === "ERROR" ? "Open build log" : "Open on Vercel"),
      cell: (d) => <Actions actions={[openDeployment(p, d, d.state === "ERROR" ? "Open build log" : "Open on Vercel")]} />,
    },
    { key: "state", header: "State", value: (d) => d.stateLabel, cell: (d) => <Tag tone={deployTone(d.state)}>{d.stateLabel}</Tag> },
    { key: "target", header: "For", value: targetOf },
    { key: "live", header: "Live", value: (d) => (isLive(p, d) ? "Yes" : ""), cell: (d) => (isLive(p, d) ? <Tag tone="go">Live</Tag> : <span className="text-mute/60">–</span>) },
    { key: "age", header: "Age", value: (d) => d.createdAt, cell: (d) => fmt.ago(d.createdAt) },
    { key: "took", header: "Took", value: (d) => d.buildSeconds, cell: (d) => fmt.duration(d.buildSeconds), align: "right" },
    { key: "branch", header: "Branch", value: (d) => d.branch, mono: true },
    { key: "commit", header: "Commit", value: (d) => d.commit },
    { key: "sha", header: "SHA", value: (d) => d.sha, mono: true },
    { key: "by", header: "By", value: (d) => d.by },
    { key: "source", header: "From", value: (d) => d.source },
    { key: "do", header: "", plain: true, cell: (d) => <Actions actions={[redeploy(p, d), promote(p, d)]} /> },
  ];
}

const domainColumns: Column<ProjectDomain>[] = [
  {
    key: "name",
    header: "Domain",
    value: (d) => d.name,
    cell: (d) => (d.apex && d.apex !== "vercel.app" ? <Go to={`/dns/${fmt.enc(d.apex)}`}>{d.name}</Go> : d.name),
  },
  { key: "verified", header: "Verified", value: (d) => yesNo(d.verified) },
  { key: "redirect", header: "Redirects to", value: (d) => d.redirect, mono: true },
  { key: "branch", header: "Branch", value: (d) => d.branch, mono: true },
  { key: "added", header: "Added", value: (d) => d.addedAt, cell: (d) => fmt.ago(d.addedAt) },
];

const mark = (on: boolean) => (on ? "Yes" : <span className="text-mute/60">–</span>);
const envColumns: Column<EnvName>[] = [
  { key: "key", header: "Name", value: (e) => e.key, mono: true },
  { key: "production", header: "Production", value: (e) => (e.production ? "Yes" : ""), cell: (e) => mark(e.production) },
  { key: "preview", header: "Preview", value: (e) => (e.preview ? "Yes" : ""), cell: (e) => mark(e.preview) },
  { key: "development", header: "Development", value: (e) => (e.development ? "Yes" : ""), cell: (e) => mark(e.development) },
  { key: "kind", header: "Kind", value: (e) => e.kind },
  { key: "branch", header: "Branch", value: (e) => e.branch, mono: true },
  { key: "changed", header: "Changed", value: (e) => e.updatedAt, cell: (e) => fmt.ago(e.updatedAt) },
];

export function VercelProjectScreen() {
  const id = fmt.dec(useParams().id);
  const { get, set } = useFilters();
  const day = get("day");
  const hour = get("hour");
  const q = useCall<VercelDetail>("vercel.get", { id });
  const d = q.data;
  const p = d?.project;
  useScrollToHash(!!p);
  const deployments = useMemo(() => {
    const all = d?.deployments ?? [];
    if (day) return all.filter((x) => localDay(x.createdAt) === day);
    if (hour) return all.filter((x) => hourOf(x.createdAt) === hour);
    return all;
  }, [d, day, hour]);
  const columns = useMemo(() => (p ? deploymentColumns(p) : []), [p]);

  if (q.isLoading) {
    return (
      <Page title="Vercel project" crumbs={crumbs}>
        <Loading what="Asking Vercel about this project" />
      </Page>
    );
  }
  if (q.error || !d) {
    return (
      <Page title="Vercel project" crumbs={crumbs}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }
  if (d.available === false || !p) {
    return (
      <Page title="Vercel project" crumbs={crumbs}>
        <Unavailable off={{ ...d, signIn: d.signIn ?? { label: "Sign in to Vercel", kind: "launch", cmd: "accounts.signIn", args: { id: "vercel" }, tone: "primary" } }} />
      </Page>
    );
  }

  const here = `/vercel/${fmt.enc(p.id)}`;
  const api = <Mono>{projectWith(p.id)}</Mono>;
  const live = (d.deployments ?? []).find((x) => x.id === p.deploymentId);
  const domainCount = d.domains?.length ?? 0;
  const fields: FieldRow[] = [
    {
      field: "Production",
      value: p.site ? <Mono>{p.site}</Mono> : "Never deployed",
      source: api,
      action: p.site ? { label: "Open site", kind: "launch", cmd: "vercel.open", args: { id: p.id }, project: p.project ?? undefined } : undefined,
    },
    {
      field: "State",
      value: live ? <Go to={`${here}/${fmt.enc(live.id)}`}><Tag tone={deployTone(p.state)}>{p.stateLabel}</Tag></Go> : <Tag tone={deployTone(p.state)}>{p.stateLabel}</Tag>,
      source: api,
      action: live ? redeploy(p, live) : undefined,
    },
    { field: "Deployed", value: when(p.deployedAt), source: api },
    { field: "Last commit", value: p.commit ?? "", source: api },
    { field: "Branch", value: p.branch ? <Mono>{p.branch}</Mono> : "", source: api },
    { field: "Git provider", value: p.gitRepo ? (p.gitProvider ?? "git") : "None: deployed by CLI upload", source: api },
    { field: "Repository", value: p.gitRepo ? <Mono>{p.gitRepo}</Mono> : "", source: api },
    { field: "Production branch", value: p.gitRepo ? <Mono>{p.productionBranch ?? "main"}</Mono> : "", source: api },
    { field: "Framework", value: p.framework ?? "None set", source: api },
    { field: "Node", value: p.nodeVersion ?? "", source: api },
    { field: "Root folder", value: p.rootDirectory ? <Mono>{p.rootDirectory}</Mono> : "Repository root", source: api },
    {
      field: "Local project",
      value: p.project ? <ProjectLink project={p.project} name={p.projectName} /> : "No folder on this Mac is linked",
      source: p.linkSource ? <Source of={p.linkSource} project={p.project} /> : <Mono>.vercel/project.json in each project</Mono>,
    },
    { field: "Linked folder", value: p.linkedDir ? <Source of={p.linkedDir} project={p.project} /> : "", source: p.linkSource ? <Source of={p.linkSource} project={p.project} /> : undefined },
    { field: "Domains", value: domainCount ? <Go to={`${here}#domains`}>{domainCount === 1 ? "1 domain" : `${domainCount} domains`}</Go> : "None", source: <Mono>{`vercel api /v9/projects/${p.id}/domains`}</Mono> },
    { field: "Env vars", value: p.envCount ? <Go to={`${here}#env`}>{`${p.envCount} names`}</Go> : "None", source: api },
    { field: "Created", value: when(p.createdAt), source: api },
    { field: "Project id", value: <Mono>{p.id}</Mono>, source: api },
  ];
  const days = d.byDay ?? [];
  const busy = !!d.deploymentsCapped && days.length <= 2;
  const hours = busy ? byHour(d.deployments ?? []) : [];
  const total = days.reduce((n, x) => n + x.ready + x.failed + x.other, 0);
  const actions: ActionDef[] = [
    ...(live?.state === "ERROR" ? [{ ...openDeployment(p, live, "Open build log"), tone: "primary" } as ActionDef] : []),
    ...(p.site ? [{ label: "Open site", kind: "launch", cmd: "vercel.open", args: { id: p.id }, project: p.project ?? undefined, tone: p.state === "ERROR" ? "plain" : "primary" } as ActionDef] : []),
    ...(d.dashboard ? [{ label: "Open on Vercel", kind: "launch", cmd: "vercel.open", args: { id: p.id, what: "dashboard" }, project: p.project ?? undefined } as ActionDef] : []),
    readAgain("vercel.get", { id: p.id }, ["vercel"]),
  ];
  const filtered = day ? `Deployments on ${fmt.day(day)}` : hour ? `Deployments in the hour from ${hourLabel(hour)}` : null;

  return (
    <Page title={p.name} sub={p.state === "ERROR" ? "The last production deploy failed" : p.site ? `${p.stateLabel} at ${p.site}` : p.stateLabel} crumbs={crumbs} actions={actions}>
      <Section title="Project" note={<ReadNote at={d.readAt} cachedAt={d.cachedAt} command={projectWith(p.id)} />}>
        <FieldTable rows={fields} />
      </Section>
      <Section
        title={busy ? "Deploys by hour" : `Deploys by day, last ${days.length} days`}
        note={!total ? undefined : `${busy ? "The newest" : d.deploymentsCapped ? "The newest " : ""}${busy ? ` ${total}, which is all MacBolt reads` : `${total} deploys`} · pick a bar to list ${busy ? "that hour" : "that day"}`}
      >
        {total ? (
          <Bars
            data={(busy ? hours : days) as never}
            xKey={busy ? "hour" : "day"}
            formatX={busy ? hourLabel : undefined}
            series={[
              { key: "ready", label: "Ready", tone: "go" },
              { key: "failed", label: "Failed", tone: "stop" },
              { key: "other", label: "Cancelled or building", tone: "none" },
            ]}
            height={180}
            onPick={(row) => (busy ? row.hour && set({ hour: String(row.hour), day: null }) : row.day && set({ day: String(row.day), hour: null }))}
          />
        ) : (
          <Empty title="No deploys in the last 30 days" body="Older deployments are in the table below." />
        )}
      </Section>
      <Anchor id="deployments">
        <Section
          title={filtered ?? "Deployments"}
          note={`${deployments.length}${d.deploymentsCapped && !filtered ? " newest" : ""}`}
          actions={filtered ? [{ label: busy ? "Show all hours" : "Show all days", kind: "nav", to: here }] : undefined}
        >
          <DataTable id="vercel.deployments"
            rows={deployments}
            columns={columns}
            rowKey={(x) => x.id}
            rowTo={(x) => `${here}/${fmt.enc(x.id)}`}
            tone={(x) => (x.state === "ERROR" ? "stop" : isLive(p, x) ? "go" : undefined)}
            initialSort={{ key: "age", desc: true }}
            empty={
              filtered
                ? { title: `No deployments ${day ? "on that day" : "in that hour"}`, action: { label: "Show all", kind: "nav", to: here } }
                : { title: "This project has never been deployed", body: <>Run <Mono>vercel</Mono> in its folder to make the first deployment.</> }
            }
          />
        </Section>
      </Anchor>
      <Anchor id="domains">
        <Section title="Domains" note={<span>{domainCount} on this project · <Mono>{`vercel api /v9/projects/${p.id}/domains`}</Mono></span>}>
          <DataTable id="vercel.domains"
            rows={d.domains ?? []}
            columns={filled(d.domains ?? [], domainColumns)}
            rowKey={(x) => x.name}
            rowTo={(x) => (x.apex && x.apex !== "vercel.app" ? `/dns/${fmt.enc(x.apex)}` : undefined)}
            empty={{ title: "No domains on this project" }}
          />
        </Section>
      </Anchor>
      <Anchor id="env">
        <Section title="Environment variables" note={<span>Names only. MacBolt never reads the values · {api}</span>}>
          <DataTable id="vercel.env"
            rows={d.env ?? []}
            columns={filled(d.env ?? [], envColumns)}
            rowKey={(e) => `${e.key}:${e.production}${e.preview}${e.development}:${e.branch ?? ""}`}
            empty={{ title: "No environment variables are set on this project" }}
          />
        </Section>
      </Anchor>
    </Page>
  );
}
