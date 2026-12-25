import {
  ActionButton, Actions, DataTable, Empty, Go, Loading, Mono, Page, Problem, Section, Status, fmt, type ActionDef, type Column,
} from "@/components/bolt";
import {
  ProjectLink, composeTo, containerActions, containerFailed, containerStateTone, containerTo, imageTo, others, suggestContainer, useLive,
} from "./parts";
import { filled } from "../filled";
import type { ComposeProject, Container, ContainerImage, ContainersList } from "./types";

export function containerColumns(canRestart: boolean): Column<Container>[] {
  return [
    { key: "name", header: "Name", value: (c) => c.name },
    { key: "suggested", header: "Suggested", value: (c) => suggestContainer(c).label, cell: (c) => <ActionButton action={suggestContainer(c)} />, plain: true },
    { key: "state", header: "State", value: (c) => c.state, cell: (c) => <Status tone={containerStateTone(c)}>{c.state}</Status> },
    { key: "project", header: "Project", value: (c) => c.projectName, cell: (c) => <ProjectLink project={c.project} name={c.projectName} /> },
    { key: "image", header: "Image", value: (c) => c.image, mono: true },
    { key: "ports", header: "Ports", value: (c) => c.ports, mono: true },
    { key: "url", header: "URL", value: (c) => c.url, mono: true },
    {
      key: "compose",
      header: "Compose",
      value: (c) => c.composeProject,
      cell: (c) => (c.composeProject ? <Go to={composeTo(c.composeProject)}>{c.composeProject}</Go> : null),
    },
    { key: "service", header: "Service", value: (c) => c.composeService },
    { key: "status", header: "Status", value: (c) => c.status },
    { key: "exit", header: "Exit", value: (c) => c.exitCode, align: "right", mono: true },
    { key: "created", header: "Created", value: (c) => c.created, cell: (c) => (c.created ? fmt.ago(c.created) : c.runningFor) },
    { key: "id", header: "ID", value: (c) => c.shortId, mono: true },
    {
      key: "actions",
      header: "",
      plain: true,
      cell: (c) => <Actions actions={others(suggestContainer(c), [...containerActions(c, canRestart), { label: "Logs", kind: "nav", to: containerTo(c) }])} />,
    },
  ];
}

const composeColumns: Column<ComposeProject>[] = [
  { key: "name", header: "Compose project", value: (p) => p.name },
  { key: "project", header: "Project", value: (p) => p.projectName, cell: (p) => <ProjectLink project={p.project} name={p.projectName} /> },
  { key: "running", header: "Running", value: (p) => p.running, align: "right" },
  { key: "containers", header: "Containers", value: (p) => p.containers, align: "right" },
  { key: "services", header: "Services", value: (p) => p.services.join(", ") },
  { key: "folder", header: "Folder", value: (p) => p.workingDirDisplay, mono: true },
];

const imageColumns: Column<ContainerImage>[] = [
  { key: "repository", header: "Image", value: (i) => i.repository },
  { key: "tag", header: "Tag", value: (i) => i.tag, mono: true },
  { key: "usedBy", header: "Used by", value: (i) => i.usedBy, align: "right" },
  { key: "size", header: "Size", value: (i) => i.size, align: "right" },
  { key: "created", header: "Created", value: (i) => i.created, cell: (i) => (i.created ? fmt.ago(i.created) : i.createdSince) },
  { key: "id", header: "ID", value: (i) => i.id.replace(/^sha256:/, "").slice(0, 12), mono: true },
];

/** What to show when no runtime is installed or its engine is off: the reason and the one fix. */
export function RuntimeMissing({ data }: { data: { reason?: string; fix?: string; runtime?: string | null; canStartRuntime?: boolean } }) {
  const start: ActionDef | undefined = data.canStartRuntime
    ? { label: `Start ${data.runtime ?? "the runtime"}`, kind: "launch", cmd: "containers.startRuntime", tone: "primary" }
    : undefined;
  return (
    <Empty
      title={data.reason ?? "No container runtime is available"}
      body={
        data.fix ? (
          <>
            To fix it, run <Mono>{data.fix}</Mono> in a terminal. Containers, images and compose projects show up here once it runs.
          </>
        ) : undefined
      }
      action={start}
    />
  );
}

export function ContainersScreen() {
  const q = useLive<ContainersList>("containers.list");
  const data = q.data;
  return (
    <Page
      title="Containers"
      sub="Containers, compose projects and images from the runtime on this Mac, each traced to its project."
      actions={[{ label: "Running", kind: "nav", to: "/running" }]}
    >
      {q.isLoading ? (
        <Loading what="Asking the container runtime" />
      ) : q.error || !data ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : !data.available ? (
        <Section title="Containers" note={data.runtime ? `${data.runtime} is not running` : "no runtime installed"}>
          <RuntimeMissing data={data} />
        </Section>
      ) : (
        <>
          <Section title="Containers" note={`${data.counts.running} running of ${data.counts.containers} · ${data.runtime}`}>
            <DataTable
              rows={data.containers}
              columns={filled(data.containers, containerColumns(data.canRestart !== false))}
              rowKey={(c) => c.id}
              rowTo={containerTo}
              tone={(c) => (containerFailed(c) ? "stop" : undefined)}
              projectOf={(c) => c.project}
              empty={{
                title: "No containers yet",
                body: (
                  <>
                    {data.runtime} is running but has no containers. Run <Mono>{data.tool} compose up -d</Mono> in a project that has a compose file.
                  </>
                ),
              }}
            />
          </Section>
          <Section title="Compose projects" note={`${data.composeProjects.length} found from container labels`}>
            <DataTable
              rows={data.composeProjects}
              columns={composeColumns}
              rowKey={(p) => p.name}
              rowTo={(p) => composeTo(p.name)}
              projectOf={(p) => p.project}
              empty={{ title: "No compose projects", body: "Containers started with compose are grouped here by their compose project." }}
            />
          </Section>
          <Section title="Images" note={`${data.images.length} on disk`}>
            <DataTable
              rows={data.images}
              columns={imageColumns}
              rowKey={(i) => `${i.id}:${i.repository}:${i.tag}`}
              rowTo={(i) => imageTo(i.id)}
              empty={{ title: "No images on disk" }}
            />
          </Section>
        </>
      )}
    </Page>
  );
}
