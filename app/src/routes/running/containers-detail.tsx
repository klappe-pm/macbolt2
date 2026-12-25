import { useParams } from "react-router-dom";
import {
  ActionButton, Bars, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Split, Status, fmt, useRunAction,
  type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode,
} from "@/components/bolt";
import { Chips, FilterBar, useFilters } from "@/routes/planning/shared";
import { filled } from "../filled";
import { RuntimeMissing, containerColumns } from "./containers-list";
import {
  LogLines, NameList, PathText, ProjectLink, composeTo, containerActions, containerFailed, containerStateTone, containerStateWord, containerTo, findImage, imageTo,
  imageUsedBy, linesOfDay, openContainer, useLive,
} from "./parts";
import type { Container, ContainerDetail, ContainerLogs, ContainerNetwork, ContainersList, Mount, PortMap } from "./types";

const crumbs = [{ to: "/containers", label: "Containers" }];
const MORE = 2000;

/** A bind mount from a project folder can be shown in Finder; a named volume lives inside the runtime. */
const revealMount = (m: Mount): ActionDef | null =>
  m.kind === "bind" && m.project
    ? { label: "Show in Finder", kind: "launch", cmd: "inspect.reveal", args: { path: m.source }, project: m.project, refresh: [], subject: m.sourceDisplay }
    : null;

const mountColumns: Column<Mount>[] = [
  { key: "destination", header: "Inside the container", value: (m) => m.destination, mono: true },
  { key: "source", header: "On this Mac", value: (m) => m.sourceDisplay, mono: true },
  { key: "kind", header: "Kind", value: (m) => m.kind },
  { key: "access", header: "Access", value: (m) => (m.readOnly ? "Read only" : "Read and write") },
  { key: "project", header: "Project", value: (m) => m.projectName, cell: (m) => <ProjectLink project={m.project} name={m.projectName} /> },
  {
    key: "reveal",
    header: "",
    plain: true,
    cell: (m) => {
      const a = revealMount(m);
      return a ? <ActionButton action={a} /> : null;
    },
  },
];

const networkColumns: Column<ContainerNetwork>[] = [
  { key: "name", header: "Network", value: (n) => n.name },
  { key: "ip", header: "Address", value: (n) => n.ip, mono: true },
  { key: "gateway", header: "Gateway", value: (n) => n.gateway, mono: true },
  { key: "aliases", header: "Names", value: (n) => n.aliases, mono: true },
];

function portColumns(c: Container): Column<PortMap>[] {
  const columns: Column<PortMap>[] = [
    { key: "container", header: "Container port", value: (p) => p.container, mono: true },
    { key: "hostPort", header: "Port on this Mac", value: (p) => p.hostPort || "Not published", mono: true },
    { key: "hostIp", header: "Listens on", value: (p) => p.hostIp, mono: true },
    // The keyboard way to what the flowchart's port boxes do. Every published port of a running container can be
    // opened: `url` is only the guess behind the Suggested cell, and a web UI such as mongo-express has none.
    { key: "open", header: "", plain: true, cell: (p) => (p.hostPort ? <ActionButton action={openContainer(c, Number(p.hostPort))} /> : null) },
  ];
  return c.running ? columns : columns.filter((x) => x.key !== "open");
}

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
  nodes.push({ id: "container", label: c.name, detail: containerStateWord(c), tone: containerStateTone(c), col, row: 0 });
  edges.push({ from: "image", to: "container" });
  col += 1;
  c.hostPorts.slice(0, 5).forEach((port, i) => {
    nodes.push({ id: `port-${port}`, label: `localhost:${port}`, detail: c.running ? "published port · opens" : "published port", col, row: i });
    edges.push({ from: "container", to: `port-${port}` });
  });
  return { nodes, edges };
}

function ContainerScreen({ id }: { id: string }) {
  const q = useLive<ContainerDetail>("containers.get", { id });
  const d = q.data;
  const filters = useFilters();
  const run = useRunAction();
  const day = filters.get("day");
  // The chart counts the last 2000 lines while the detail carries only the last 80: a picked day needs the longer read.
  const tail = Number(filters.get("tail") ?? 0) || (day ? MORE : 0);
  // More lines are read only when asked for; the detail's own tail is enough most of the time.
  const more = useLive<ContainerLogs>("containers.logs", { id, tail }, tail > 0);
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

  const composeFile = i?.composeFiles?.split(",")[0]?.trim();
  const rows: FieldRow[] = [
    { field: "Name", value: c.name, source: src?.list },
    { field: "State", value: <Status tone={containerStateTone(c)}>{containerStateWord(c)}</Status>, source: src?.list },
    ...(c.status && c.status !== containerStateWord(c) ? [{ field: "Runtime says", value: c.status, source: src?.list }] : []),
    ...(i?.health ? [{ field: "Health", value: <Status tone={i.health === "healthy" ? "go" : i.health === "unhealthy" ? "stop" : "warn"}>{i.health}</Status>, source: src?.inspect }] : []),
    { field: "Image", value: c.image ? <Go to={imageTo(c.image)} className="font-mono text-xs">{c.image}</Go> : "Not known", source: src?.list },
    {
      field: "Compose project",
      value: c.composeProject ? <Go to={composeTo(c.composeProject)}>{c.composeProject}</Go> : "None",
      source: src?.list,
    },
    ...(c.composeService ? [{ field: "Service", value: c.composeService, source: src?.list }] : []),
    { field: "Project", value: <ProjectLink project={c.project} name={c.projectName} />, source: src?.list },
    ...(i?.composeFiles
      ? [
          {
            field: "Compose file",
            value: <PathText>{i.composeFiles}</PathText>,
            source: src?.inspect,
            action:
              composeFile && c.project
                ? ({ label: "Open", kind: "change", cmd: "inspect.open", args: { path: composeFile }, project: c.project, refresh: [], subject: composeFile } as ActionDef)
                : undefined,
          },
        ]
      : []),
    ...(c.url ? [{ field: "URL", value: <Mono>{c.url}</Mono>, source: src?.list, action: c.running ? openContainer(c) : undefined }] : []),
    { field: "Created", value: c.created ? fmt.dateTime(c.created) : c.runningFor || "Not known", source: src?.list },
    ...(i
      ? [
          { field: "Started", value: i.startedAt ? fmt.dateTime(i.startedAt) : "Never", source: src?.inspect },
          ...(i.startedAt && c.running ? [{ field: "Running for", value: fmt.ago(i.startedAt).replace(/ ago$/, ""), source: src?.inspect }] : []),
          { field: "Stopped", value: i.finishedAt ? fmt.dateTime(i.finishedAt) : "Not since it started", source: src?.inspect },
          { field: "Exit code", value: c.running ? "Still running" : String(i.exitCode ?? c.exitCode ?? "Not known"), source: src?.inspect },
          ...(i.error ? [{ field: "Error", value: i.error, source: src?.inspect }] : []),
          { field: "Restart rule", value: i.restartPolicy || "no", source: src?.inspect },
          { field: "Restarts", value: String(i.restartCount), source: src?.inspect },
          { field: "Command", value: <PathText>{[i.entrypoint, i.command].filter(Boolean).join(" ") || "Image default"}</PathText>, source: src?.inspect },
          { field: "Working folder", value: i.workingDir ? <Mono>{i.workingDir}</Mono> : "Image default", source: src?.inspect },
          { field: "User", value: i.user || "Image default", source: src?.inspect },
          { field: "Log driver", value: i.logDriver || "Not known", source: src?.inspect },
        ]
      : []),
    { field: "Size", value: c.size || "Not known", source: src?.list },
    { field: "Runtime", value: c.engine, source: src?.list },
    { field: "ID", value: <PathText>{c.id}</PathText>, source: src?.list },
  ];
  const flow = wiring(c);
  const allLines = tail > 0 && more.data?.lines?.length ? more.data.lines : (d.logLines ?? []);
  const lines = linesOfDay(allLines, day);
  const byDay = (tail > 0 && more.data?.byDay?.length ? more.data.byDay : d.logByDay) ?? [];
  const logProblem = tail > 0 ? (more.data?.logProblem ?? d.logProblem) : d.logProblem;
  const siblings = d.siblings ?? [];
  const showAll: ActionDef = { label: "Show every day", kind: "nav", to: containerTo(c) + `?tail=${tail || MORE}` };
  const showMore: ActionDef = { label: `Show the last ${MORE} lines`, kind: "nav", to: containerTo(c) + `?tail=${MORE}` + (day ? `&day=${day}` : "") };

  const pick = (nodeId: string) => {
    if (nodeId === "compose" && c.composeProject) return run({ label: c.composeProject, kind: "nav", to: composeTo(c.composeProject) });
    if (nodeId === "image" && c.image) return run({ label: c.image, kind: "nav", to: imageTo(c.image) });
    if (nodeId.startsWith("port-") && c.running) return run(openContainer(c, Number(nodeId.slice(5))));
    return undefined;
  };

  return (
    <Page title={c.name} sub={`${c.image}${c.projectName ? ` in ${c.projectName}` : ""}. ${containerStateWord(c)}.`} crumbs={crumbs} actions={actions}>
      <Split
        main={
          <>
            <Section title="How it is wired">
              <Flow nodes={flow.nodes} edges={flow.edges} height={Math.max(1, Math.min(5, c.hostPorts.length)) * 76 + 40} onPick={pick} />
            </Section>
            {byDay.length ? (
              <Section title="Log lines by day" note="from the last 2000 lines">
                <Bars
                  data={byDay.map((x) => ({ day: x.day, lines: x.lines }))}
                  series={[{ key: "lines", label: "Log lines" }]}
                  height={160}
                  onPick={(row) => filters.set({ day: String(row.day), tail: String(MORE) })}
                />
              </Section>
            ) : null}
            <Section
              title="Recent log"
              note={src?.logs}
              actions={allLines.length && tail < MORE ? [showMore] : undefined}
            >
              {byDay.length ? (
                <FilterBar>
                  <Chips<string>
                    label="Day"
                    value={day ?? "all"}
                    options={[{ value: "all", label: "Every day", count: allLines.length }, ...byDay.map((x) => ({ value: x.day, label: fmt.day(x.day), count: x.lines }))]}
                    onChange={(v) => filters.set({ day: v === "all" ? null : v, tail: v === "all" ? (tail ? String(tail) : null) : String(MORE) })}
                  />
                </FilterBar>
              ) : null}
              {tail > 0 && more.isLoading ? (
                <Loading what={`Reading the last ${tail} lines`} />
              ) : tail > 0 && more.error ? (
                // The long read failed: say so, instead of passing the detail's 80 lines off as the long tail.
                <Problem error={more.error} retry={() => more.refetch()} />
              ) : lines.length ? (
                <LogLines lines={lines} label={day ? `Log lines of ${c.name} on ${fmt.day(day)}` : `Last log lines of ${c.name}`} />
              ) : day && allLines.length ? (
                <Empty title={`No line is dated ${fmt.day(day)}`} body="Lines without a date at their start are counted on no day." action={showAll} />
              ) : logProblem ? (
                <Empty title="The log could not be read" body={logProblem} />
              ) : (
                <Empty title="No log lines" body="The container has written nothing to its output, or the runtime keeps no log for it." />
              )}
            </Section>
            {i ? (
              <>
                <Section title="Ports" note={`${i.ports.length}`}>
                  <DataTable id="container.ports" rows={i.ports} columns={portColumns(c)} rowKey={(p) => `${p.container}-${p.hostIp}-${p.hostPort}`} empty={{ title: "It exposes no ports" }} />
                </Section>
                <Section title="Mounts" note={`${i.mounts.length}`}>
                  <DataTable id="container.mounts" rows={i.mounts} columns={filled(i.mounts, mountColumns)} rowKey={(m) => m.destination} empty={{ title: "Nothing from this Mac is mounted into it" }} />
                </Section>
                <Section title="Networks" note={`${i.networks.length}`}>
                  <DataTable id="container.networks" rows={i.networks} columns={networkColumns} rowKey={(n) => n.name} empty={{ title: "It is on no network" }} />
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
                <DataTable id="container.siblings" rows={siblings} columns={filled(siblings, containerColumns(d.canRestart !== false))} rowKey={(s) => s.id} rowTo={containerTo} tone={(s) => (containerFailed(s) ? "stop" : undefined)} />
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
  const run = useRunAction();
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
  const list = data.sources?.list ?? data.source;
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
      nodes.push({ id: c.id, label: c.composeService ?? c.name, detail: containerStateWord(c), tone: containerStateTone(c), col: 1, row: i });
      edges.push({ from: "compose", to: c.id });
    });
    return (
      <Page
        title={project.name}
        sub={`Compose project with ${project.running} of ${project.containers} containers running.`}
        crumbs={crumbs}
        actions={project.project ? [{ label: "Open project", kind: "nav", to: `/projects/${fmt.enc(project.project)}` }] : undefined}
      >
        <Section title="Compose project" note={data.sources?.compose}>
          <FieldTable
            rows={[
              { field: "Name", value: project.name, source: data.sources?.compose ?? "label com.docker.compose.project" },
              { field: "Project", value: <ProjectLink project={project.project} name={project.projectName} />, source: "the compose working folder, matched to your project folders" },
              { field: "Folder", value: project.workingDirDisplay ? <PathText>{project.workingDirDisplay}</PathText> : "Not known", source: "label com.docker.compose.project.working_dir" },
              { field: "Services", value: project.services.join(", ") || "None named", source: "label com.docker.compose.service" },
              { field: "Running", value: `${project.running}`, source: list },
              { field: "Containers", value: `${project.containers}`, source: list },
            ]}
          />
        </Section>
        <Section title="Services">
          <Flow nodes={nodes} edges={edges} height={Math.max(1, Math.min(8, members.length)) * 76 + 40} onPick={(id) => {
            const c = members.find((m) => m.id === id);
            if (c) void run({ label: c.name, kind: "nav", to: containerTo(c) });
          }} />
        </Section>
        <Section title="Containers" note={`${members.length}`}>
          <DataTable id="compose.containers" rows={members} columns={filled(members, containerColumns(canRestart))} rowKey={(c) => c.id} rowTo={containerTo} tone={(c) => (containerFailed(c) ? "stop" : undefined)} />
        </Section>
      </Page>
    );
  }
  const image = findImage(data.images, name);
  if (!image) {
    return (
      <Page title={name} crumbs={crumbs}>
        <Empty
          title={data.imagesProblem ? "Images could not be listed" : "This image is no longer on disk"}
          body={data.imagesProblem ?? `${data.tool} images does not list ${name}.`}
          action={{ label: "Back to Containers", kind: "nav", to: "/containers" }}
        />
      </Page>
    );
  }
  const full = `${image.repository}:${image.tag}`;
  const users = data.containers.filter((c) => imageUsedBy(c, image));
  const imagesSource = data.sources?.images ?? `${data.tool} images`;
  return (
    <Page title={full} sub={`Image, ${image.size}, used by ${users.length} ${users.length === 1 ? "container" : "containers"}.`} crumbs={crumbs}>
      <Section title="Image" note={imagesSource}>
        <FieldTable
          rows={[
            { field: "Repository", value: image.repository, source: imagesSource },
            { field: "Tag", value: <Mono>{image.tag}</Mono>, source: imagesSource },
            { field: "Size", value: image.size, source: imagesSource },
            { field: "Created", value: image.created ? fmt.dateTime(image.created) : image.createdSince || "Not known", source: imagesSource },
            { field: "Used by", value: `${users.length}`, source: list },
            { field: "ID", value: <PathText>{image.id}</PathText>, source: imagesSource },
          ]}
        />
      </Section>
      <Section title="Containers made from it" note={`${users.length}`}>
        <DataTable id="image.containers"
          rows={users}
          columns={filled(users, containerColumns(canRestart))}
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
