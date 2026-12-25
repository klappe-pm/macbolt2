import { useParams } from "react-router-dom";
import { Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Tag, fmt, useCall, type ActionDef, type FieldRow } from "@/components/bolt";
import { when } from "../when";
import { ProjectLink, ReadNote, Unavailable, readAgain, yesNo } from "./shared";
import { deployTone } from "./vercel";
import { deploymentsWith, isLive, openDeployment, promote, redeploy, shortName, targetOf } from "./vercel-detail";
import type { VercelDetail } from "./types";

/**
 * One deployment of a Vercel project: `/vercel/:id/:deployment`. Read from the same `vercel.get` answer as the
 * project screen, so no second call; a deployment older than the newest 300 is not in it, and the screen says so.
 */
export function VercelDeploymentScreen() {
  const id = fmt.dec(useParams().id);
  const deploymentId = fmt.dec(useParams().deployment);
  const q = useCall<VercelDetail>("vercel.get", { id });
  const d = q.data;
  const p = d?.project;
  const projectTo = `/vercel/${fmt.enc(id)}`;
  const crumbs = [
    { to: "/vercel", label: "Vercel" },
    { to: projectTo, label: p?.name ?? "Project" },
  ];
  if (q.isLoading) {
    return (
      <Page title="Deployment" crumbs={crumbs}>
        <Loading what="Asking Vercel about this deployment" />
      </Page>
    );
  }
  if (q.error || !d) {
    return (
      <Page title="Deployment" crumbs={crumbs}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }
  if (d.available === false || !p) {
    return (
      <Page title="Deployment" crumbs={crumbs}>
        <Unavailable off={{ ...d, signIn: d.signIn ?? { label: "Sign in to Vercel", kind: "launch", cmd: "accounts.signIn", args: { id: "vercel" }, tone: "primary" } }} />
      </Page>
    );
  }
  const x = (d.deployments ?? []).find((row) => row.id === deploymentId);
  if (!x) {
    return (
      <Page title="Deployment" crumbs={crumbs}>
        <Empty
          title={`${p.name} has no deployment ${deploymentId} among the newest ${d.deployments?.length ?? 0} MacBolt reads`}
          body={d.deploymentsBroken ? "Vercel stopped answering partway through the list. Read it again to see the rest." : d.deploymentsCapped ? "Older deployments are on the Vercel dashboard." : "It may have been deleted."}
          action={d.dashboard ? { label: "Open on Vercel", kind: "launch", cmd: "vercel.open", args: { id: p.id, what: "dashboard" }, project: p.project ?? undefined } : { label: "Back to the project", kind: "nav", to: projectTo }}
        />
      </Page>
    );
  }
  const live = isLive(p, x);
  const source = <Mono>{deploymentsWith(p.id)}</Mono>;
  const fields: FieldRow[] = [
    { field: "State", value: <Tag tone={deployTone(x.state)}>{x.stateLabel}</Tag>, source },
    { field: "For", value: targetOf(x), source },
    { field: "Live", value: live ? <Tag tone="go">Serving production now</Tag> : "No", source: <Mono>{`vercel api /v9/projects/${p.id}`}</Mono> },
    { field: "Address", value: x.url ? <Mono>{x.url}</Mono> : "None", source },
    { field: "Created", value: when(x.createdAt), source },
    { field: "Took", value: fmt.duration(x.buildSeconds) || "", source },
    { field: "Branch", value: x.branch ? <Mono>{x.branch}</Mono> : "", source },
    { field: "Commit", value: x.commit ?? "", source },
    { field: "SHA", value: x.sha ? <Mono>{x.sha}</Mono> : "", source },
    { field: "By", value: x.by ?? "", source },
    { field: "From", value: x.source ?? "", source },
    { field: "Can roll back to", value: yesNo(x.canRollBack), source },
    { field: "Project", value: <Go to={projectTo}>{p.name}</Go>, source: <Mono>{`vercel api /v9/projects/${p.id}`}</Mono> },
    { field: "Local project", value: p.project ? <ProjectLink project={p.project} name={p.projectName} /> : "No folder on this Mac is linked", source: p.linkSource ? <Mono>{p.linkSource}</Mono> : undefined },
    { field: "Deployment id", value: <Mono>{x.id}</Mono>, source },
  ];
  const actions: ActionDef[] = [
    { ...openDeployment(p, x, x.state === "ERROR" ? "Open build log" : "Open on Vercel"), tone: "primary" },
    redeploy(p, x),
    promote(p, x),
    readAgain("vercel.get", { id: p.id }, ["vercel"]),
  ];
  return (
    <Page title={shortName(x.url, p.name, x.id)} sub={`${x.stateLabel} ${targetOf(x).toLowerCase()} deployment of ${p.name}${live ? ", serving production" : ""}`} crumbs={crumbs} actions={actions}>
      <Section title="Deployment" note={<ReadNote at={d.readAt} cachedAt={d.cachedAt} command={deploymentsWith(p.id)} />}>
        <FieldTable rows={fields} />
      </Section>
    </Page>
  );
}
