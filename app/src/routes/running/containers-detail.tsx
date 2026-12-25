import { useParams } from "react-router-dom";
import {
  Bars, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Split, Status, fmt,
  type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode,
} from "@/components/bolt";
import { filled } from "../filled";
import { RuntimeMissing, containerColumns } from "./containers-list";
import {
  LogLines, NameList, PathText, ProjectLink, composeTo, containerActions, containerFailed, containerStateTone, containerTo, useLive,
} from "./parts";
import type { Container, ContainerDetail, ContainerNetwork, ContainersList, Mount, PortMap } from "./types";

const crumbs = [{ to: "/containers", label: "Containers" }];

const mountColumns: Column<Mount>[] = [
  { key: "destination", header: "Inside the container", value: (m) => m.destination, mono: true },
  { key: "source", header: "On this Mac", value: (m) => m.sourceDisplay, mono: true },
  { key: "kind", header: "Kind", value: (m) => m.kind },
  { key: "access", header: "Access", value: (m) => (m.readOnly ? "Read only" : "Read and write") },
  { key: "project", header: "Project", value: (m) => m.projectName, cell: (m) => <ProjectLink project={m.project} name={m.projectName} /> },
];

const networkColumns: Column<ContainerNetwork>[] = [
  { key: "name", header: "Network", value: (n) => n.name },
  { key: "ip", header: "Address", value: (n) => n.ip, mono: true },
  { key: "gateway", header: "Gateway", value: (n) => n.gateway, mono: true },
  { key: "aliases", header: "Names", value: (n) => n.aliases, mono: true },
];

const portColumns: Column<PortMap>[] = [
  { key: "container", header: "Container port", value: (p) => p.container, mono: true },
  { key: "hostPort", header: "Port on this Mac", value: (p) => p.hostPort || "Not published", mono: true },
  { key: "hostIp", header: "Listens on", value: (p) => p.hostIp, mono: true },
  { key: "url", header: "URL", value: (p) => (p.hostPort ? `http://localhost:${p.hostPort}` : ""), mono: true },
];

/** What the container is made from and where it can be reached. */
function wiring(c: Container): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  let col = 0;
  if (c.composeProject) {
    nodes.push({ id: "compose", label: c.composeProject, detail: "compose project", col, row: 0 });
    col += 1;
  }
  nodes.push({ id: "image", label: c.image || "image", detail: "image", col, row: 0 });
  if (c.composeProject) edges.push({ from: "compose", to: "image", label: c.composeService ?? undefined });
  col += 1;
  nodes.push({ id: "container", label: c.name, detail: c.status || c.state, tone: containerStateTone(c), col, row: 0 });
  edges.push({ from: "image", to: "container" });
  col += 1;
  c.hostPorts.slice(0, 5).forEach((port, i) => {
    nodes.push({ id: `port-${port}`, label: `localhost:${port}`, detail: "published port", col, row: i });
    edges.push({ from: "container", to: `port-${port}` });
  });
  return { nodes, edges };
}

function ContainerScreen({ id }: { id: string }) {
  const q = useLive<ContainerDetail>("containers.get", { id });
  const d = q.data;
  if (q.isLoading) {
    return (
      <Page title="Container" crumbs={crumbs}>
        <Loading what="Inspecting the container" />
      </Page>
    );
  }
  if (q.error || !d) {
    return (
      <Page title="Container" crumbs={crumbs}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }
  if (!d.available) {
    return (
      <Page title="Container" crumbs={crumbs}>
        <RuntimeMissing data={d} />
      </Page>
    );
  }
  const c = d.container;
  if (!d.found || !c) {
    return (
      <Page title="Container" crumbs={crumbs}>
        <Empty title="This container is gone" body={d.reason ?? "The runtime no longer lists it."} action={{ label: "Back to Containers", kind: "nav", to: "/containers" }} />
      </Page>
    );
  }
  const i = d.inspect;
  const src = d.sources;
  const actions: ActionDef[] = containerActions(c, d.canRestart !== false);
  if (c.project) actions.push({ label: "Open project", kind: "nav", to: `/projects/${fmt.enc(c.project)}` });

  const rows: FieldRow[] = [
    { field: "Name", value: c.name },
    { field: "State", value: <Status tone={containerStateTone(c)}>{c.status || c.state}</Status> },
    ...(i?.health ? [{ field: "Health", value: <Status tone={i.health === "healthy" ? "go" : i.health === "unhealthy" ? "stop" : "warn"}>{i.health}</Status> }] : []),
    { field: "Image", value: <Mono>{c.image}</Mono> },
    {
      field: "Compose project",
      value: c.composeProject ? <Go to={composeTo(c.composeProject)}>{c.composeProject}</Go> : "None"
    },
    ...(c.composeService ? [{ field: "Service", value: c.composeService }] : []),
    { field: "Project", value: <ProjectLink project={c.project} name={c.projectName} /> },
    ...(i?.composeFiles ? [{ field: "Compose file", value: <PathText>{i.composeFiles}</PathText> }] : []),
    { field: "Created", value: c.created ? fmt.dateTime(c.created) : c.runningFor || "Not known" },
    ...(i
      ? [
          { field: "Started", value: i.startedAt ? `${fmt.dateTime(i.startedAt)} (${fmt.ago(i.startedAt)})` : "Never" },
          { field: "Stopped", value: i.finishedAt ? `${fmt.dateTime(i.finishedAt)} (${fmt.ago(i.finishedAt)})` : "Not since it started" },
          { field: "Exit code", value: c.running ? "Still running" : String(i.exitCode ?? c.exitCode ?? "Not known") },
          ...(i.error ? [{ field: "Error", value: i.error }] : []),
          { field: "Restart rule", value: i.restartPolicy || "no" },
          { field: "Restarts", value: String(i.restartCount) },
          { field: "Command", value: <PathText>{[i.entrypoint, i.command].filter(Boolean).join(" ") || "Image default"}</PathText> },
          { field: "Working folder", value: i.workingDir ? <Mono>{i.workingDir}</Mono> : "Image default" },
          { field: "User", value: i.user || "Image default" },
          { field: "Log driver", value: i.logDriver || "Not known" },
        ]
      : []),
    { field: "Runtime", value: c.engine },
    { field: "ID", value: <PathText>{c.id}</PathText> },
  ];
  const flow = wiring(c);
  const lines = d.logLines ?? [];
  const byDay = d.logByDay ?? [];
  const siblings = d.siblings ?? [];

  return (
    <Page title={c.name} sub={`${c.image}${c.projectName ? ` in ${c.projectName}` : ""}. ${c.status || c.state}.`} crumbs={crumbs} actions={actions}>
      <Split
        main={
          <>
      <Section title="How it is wired">
        <Flow nodes={flow.nodes} edges={flow.edges} height={Math.max(1, Math.min(5, c.hostPorts.length)) * 76 + 40} />
      </Section>
      {byDay.length ? (
        <Section title="Log lines by day" note="from the last 2000 lines">
          <Bars data={byDay.map((x) => ({ day: x.day, lines: x.lines }))} series={[{ key: "lines", label: "Log lines" }]} height={160} />
        </Section>
      ) : null}
      <Section title="Recent log" note={src?.logs}>
        {lines.length ? (
          <LogLines lines={lines} label={`Last log lines of ${c.name}`} />
        ) : (
          <Empty title="No log lines" body="The container has written nothing to its output, or the runtime keeps no log for it." />
        )}
      </Section>
      {i ? (
        <>
          <Section title="Ports" note={`${i.ports.length}`}>
            <DataTable rows={i.ports} columns={portColumns} rowKey={(p) => `${p.container}-${p.hostIp}-${p.hostPort}`} empty={{ title: "It exposes no ports" }} />
          </Section>
          <Section title="Mounts" note={`${i.mounts.length}`}>
            <DataTable rows={i.mounts} columns={mountColumns} rowKey={(m) => m.destination} empty={{ title: "Nothing from this Mac is mounted into it" }} />
          </Section>
          <Section title="Networks" note={`${i.networks.length}`}>
            <DataTable rows={i.networks} columns={networkColumns} rowKey={(n) => n.name} empty={{ title: "It is on no network" }} />
          </Section>
          <Section title="Environment" note={`${i.envNames.length} variable names · values are never read`}>
            {i.envNames.length ? <NameList names={i.envNames} /> : <Empty title="No variables are set" />}
          </Section>
        </>
      ) : (
        <Section title="Inspect">
          <Empty title="The runtime gave no details for this container" body="Ports, mounts and networks are shown when the runtime can inspect it." />
        </Section>
      )}
      {siblings.length ? (
        <Section title={`Also in ${c.composeProject}`} note={`${siblings.length}`}>
          <DataTable rows={siblings} columns={filled(siblings, containerColumns(d.canRestart !== false))} rowKey={(s) => s.id} rowTo={containerTo} tone={(s) => (containerFailed(s) ? "stop" : undefined)} />
        </Section>
      ) : null}
          </>
        }
        side={
          <Section title="Container" note={src?.list}>
            <FieldTable rows={rows} />
          </Section>
        }
      />
    </Page>
  );
}

/** A compose project or an image: the containers that belong to it, from the list. */
function GroupScreen({ kind, name }: { kind: "compose" | "image"; name: string }) {
  const q = useLive<ContainersList>("containers.list");
  const data = q.data;
  const title = kind === "compose" ? name : "Image";
  if (q.isLoading) {
    return (
      <Page title={title} crumbs={crumbs}>
        <Loading what="Asking the container runtime" />
      </Page>
    );
  }
  if (q.error || !data) {
    return (
      <Page title={title} crumbs={crumbs}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }
  if (!data.available) {
    return (
      <Page title={title} crumbs={crumbs}>
        <RuntimeMissing data={data} />
      </Page>
    );
  }
  const canRestart = data.canRestart !== false;
  if (kind === "compose") {
    const project = data.composeProjects.find((p) => p.name === name);
    const members = data.containers.filter((c) => c.composeProject === name);
    if (!project) {
      return (
        <Page title={name} crumbs={crumbs}>
          <Empty title="This compose project has no containers any more" action={{ label: "Back to Containers", kind: "nav", to: "/containers" }} />
        </Page>
      );
    }
    const nodes: FlowNode[] = [{ id: "compose", label: project.name, detail: "compose project", col: 0, row: 0 }];
    const edges: FlowEdge[] = [];
    members.slice(0, 8).forEach((c, i) => {
      nodes.push({ id: c.id, label: c.composeService ?? c.name, detail: c.status || c.state, tone: containerStateTone(c), col: 1, row: i });
      edges.push({ from: "compose", to: c.id });
    });
    return (
      <Page
        title={project.name}
        sub={`Compose project with ${project.running} of ${project.containers} containers running.`}
        crumbs={crumbs}
        actions={project.project ? [{ label: "Open project", kind: "nav", to: `/projects/${fmt.enc(project.project)}` }] : undefined}
      >
        <Section title="Compose project">
          <FieldTable
            rows={[
              { field: "Name", value: project.name, source: "label com.docker.compose.project" },
              { field: "Project", value: <ProjectLink project={project.project} name={project.projectName} />, source: "the compose working folder" },
              { field: "Folder", value: project.workingDirDisplay ? <PathText>{project.workingDirDisplay}</PathText> : "Not known", source: "label com.docker.compose.project.working_dir" },
              { field: "Services", value: project.services.join(", ") || "None named", source: "label com.docker.compose.service" },
              { field: "Running", value: `${project.running} of ${project.containers}`, source: data.source },
            ]}
          />
        </Section>
        <Section title="Services">
          <Flow nodes={nodes} edges={edges} height={Math.max(1, Math.min(8, members.length)) * 76 + 40} />
        </Section>
        <Section title="Containers" note={`${members.length}`}>
          <DataTable rows={members} columns={filled(members, containerColumns(canRestart))} rowKey={(c) => c.id} rowTo={containerTo} tone={(c) => (containerFailed(c) ? "stop" : undefined)} />
        </Section>
      </Page>
    );
  }
  const image = data.images.find((i) => i.id === name);
  if (!image) {
    return (
      <Page title="Image" crumbs={crumbs}>
        <Empty title="This image is no longer on disk" action={{ label: "Back to Containers", kind: "nav", to: "/containers" }} />
      </Page>
    );
  }
  const full = `${image.repository}:${image.tag}`;
  const users = data.containers.filter((c) => c.image === full || c.image === image.repository);
  return (
    <Page title={full} sub={`Image, ${image.size}, used by ${image.usedBy} containers.`} crumbs={crumbs}>
      <Section title="Image">
        <FieldTable
          rows={[
            { field: "Repository", value: image.repository, source: `${data.tool} images` },
            { field: "Tag", value: <Mono>{image.tag}</Mono>, source: `${data.tool} images` },
            { field: "Size", value: image.size, source: `${data.tool} images` },
            { field: "Created", value: image.created ? fmt.dateTime(image.created) : image.createdSince || "Not known", source: `${data.tool} images` },
            { field: "ID", value: <PathText>{image.id}</PathText>, source: `${data.tool} images` },
          ]}
        />
      </Section>
      <Section title="Containers made from it" note={`${users.length}`}>
        <DataTable
          rows={users}
          columns={containerColumns(canRestart)}
          rowKey={(c) => c.id}
          rowTo={containerTo}
          projectOf={(c) => c.project}
          empty={{ title: "No container uses this image", body: "It only takes up disk space until a container is made from it." }}
        />
      </Section>
    </Page>
  );
}

export function ContainerDetailScreen() {
  const { id } = useParams();
  const key = fmt.dec(id);
  if (key.startsWith("compose:")) return <GroupScreen kind="compose" name={key.slice("compose:".length)} />;
  if (key.startsWith("image:")) return <GroupScreen kind="image" name={key.slice("image:".length)} />;
  return <ContainerScreen id={key} />;
}
