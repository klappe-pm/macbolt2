import {
  ActionButton, Actions, DataTable, Empty, Go, Loading, Mono, Page, Problem, Section, Status, fmt, type ActionDef, type Column,
} from "@/components/bolt";
import { Chips, FilterBar, useFilters } from "@/routes/planning/shared";
import {
  ProjectLink, composeTo, oneOf, containerActions, containerFailed, containerStateTone, containerStateWord, containerTo, imageKey, imageTo, others, suggestContainer, useLive,
} from "./parts";
import { filled } from "../filled";
import type { ComposeProject, Container, ContainerImage, ContainersList } from "./types";

export function containerColumns(canRestart: boolean): Column<Container>[] {
  return [
    { key: "name", header: "Name", value: (c) => c.name, cell: (c) => <Go to={containerTo(c)}>{c.name}</Go> },
    { key: "suggested", header: "Suggested", value: (c) => suggestContainer(c).label, cell: (c) => <ActionButton action={suggestContainer(c)} />, plain: true },
    { key: "state", header: "State", value: (c) => containerStateWord(c), cell: (c) => <Status tone={containerStateTone(c)}>{containerStateWord(c)}</Status> },
    { key: "project", header: "Project", value: (c) => c.projectName, cell: (c) => <ProjectLink project={c.project} name={c.projectName} /> },
    // The image has a screen of its own, keyed on its name as the container names it.
    { key: "image", header: "Image", value: (c) => c.image, cell: (c) => (c.image ? <Go to={imageTo(c.image)} className="font-mono text-xs">{c.image}</Go> : null) },
    { key: "ports", header: "Ports", value: (c) => c.ports, mono: true },
    { key: "url", header: "URL", value: (c) => c.url, mono: true },
    {
      key: "compose",
      header: "Compose",
      value: (c) => c.composeProject,
      cell: (c) => (c.composeProject ? <Go to={composeTo(c.composeProject)}>{c.composeProject}</Go> : null),
    },
    { key: "service", header: "Service", value: (c) => c.composeService },
    { key: "status", header: "Runtime says", value: (c) => c.status },
    { key: "exit", header: "Exit", value: (c) => c.exitCode, align: "right", mono: true },
    { key: "created", header: "Created", value: (c) => c.created, cell: (c) => (c.created ? fmt.ago(c.created) : c.runningFor) },
    { key: "size", header: "Size", value: (c) => c.sizeBytes ?? c.size, cell: (c) => c.size, align: "right" },
    { key: "id", header: "ID", value: (c) => c.shortId, mono: true },
    {
      key: "actions",
      header: "",
      plain: true,
      cell: (c) => <Actions actions={others(suggestContainer(c), [...containerActions(c, canRestart), { label: "See log", kind: "nav", to: containerTo(c), subject: c.name }])} />,
    },
  ];
}

const composeColumns: Column<ComposeProject>[] = [
  { key: "name", header: "Compose project", value: (p) => p.name, cell: (p) => <Go to={composeTo(p.name)}>{p.name}</Go> },
  { key: "project", header: "Project", value: (p) => p.projectName, cell: (p) => <ProjectLink project={p.project} name={p.projectName} /> },
  { key: "running", header: "Running", value: (p) => p.running, align: "right" },
  { key: "containers", header: "Containers", value: (p) => p.containers, align: "right" },
  { key: "services", header: "Services", value: (p) => p.services.join(", ") },
  { key: "folder", header: "Folder", value: (p) => p.workingDirDisplay, mono: true },
];

const imageColumns: Column<ContainerImage>[] = [
  { key: "repository", header: "Image", value: (i) => i.repository, cell: (i) => <Go to={imageTo(imageKey(i))}>{i.repository}</Go> },
  { key: "tag", header: "Tag", value: (i) => i.tag, mono: true },
  { key: "usedBy", header: "Used by", value: (i) => i.usedBy, align: "right" },
  // Sorts on the bytes the core worked out; shows the runtime's own words.
  { key: "size", header: "Size", value: (i) => i.sizeBytes ?? i.size, cell: (i) => i.size, align: "right" },
  { key: "created", header: "Created", value: (i) => i.created, cell: (i) => (i.created ? fmt.ago(i.created) : i.createdSince) },
  { key: "id", header: "ID", value: (i) => i.id.replace(/^sha256:/, "").slice(0, 12), mono: true },
];

/** What to show when no runtime is installed or its engine is off: the reason and the one fix. */
export function RuntimeMissing({ data }: { data: { reason?: string; fix?: string; fixIsCommand?: boolean; runtime?: string | null; canStartRuntime?: boolean } }) {
  const start: ActionDef | undefined = data.canStartRuntime
    ? // The core starts the runtime it found and reads no context: a `change`, so no "Which context?" dialog.
      { label: `Start ${data.runtime ?? "the runtime"}`, kind: "change", cmd: "containers.startRuntime", tone: "primary" }
    : undefined;
  return (
    <Empty
      title={data.reason ?? "No container runtime is available"}
      body={
        data.fix && data.fixIsCommand === false ? (
          <>{data.fix} Containers, images and compose projects show up here once it runs.</>
        ) : data.fix ? (
          <>
            To fix it, run <Mono>{data.fix}</Mono> in a terminal. Containers, images and compose projects show up here once it runs.
          </>
        ) : undefined
      }
      action={start}
    />
  );
}

const SHOWS = ["all", "running", "stopped", "failed"] as const;
type Show = (typeof SHOWS)[number];

/** The same rules as the counts in the section note, so a count and its filter agree. */
export const containerShown = (c: Container, show: Show) =>
  show === "all" || (show === "running" ? c.running : show === "failed" ? containerFailed(c) : !c.running);

export function ContainersScreen() {
  const q = useLive<ContainersList>("containers.list");
  const data = q.data;
  const filters = useFilters();
  const show = oneOf(filters.get("state"), SHOWS, "all");
  const all = data?.containers ?? [];
  const running = all.filter((c) => c.running).length;
  const failed = all.filter(containerFailed).length;
  const shown = all.filter((c) => containerShown(c, show));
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
          <FilterBar>
            <Chips<Show>
              label="Containers"
              value={show}
              options={[
                { value: "all", label: "All", count: all.length },
                { value: "running", label: "Running", count: running },
                { value: "stopped", label: "Stopped", count: all.length - running },
                { value: "failed", label: "Crashed", count: failed },
              ]}
              onChange={(v) => filters.set({ state: v === "all" ? null : v })}
            />
          </FilterBar>
          <Section
            title="Containers"
            note={
              <>
                <Go to="/containers?state=running">{running} running</Go>
                {" of "}
                <Go to="/containers">{all.length}</Go>
                {failed ? (
                  <>
                    {" · "}
                    <Go to="/containers?state=failed">{failed} crashed</Go>
                  </>
                ) : null}
                {` · ${data.runtime}`}
              </>
            }
          >
            <DataTable
              id="running.containers"
              rows={shown}
              columns={filled(shown, containerColumns(data.canRestart !== false))}
              rowKey={(c) => c.id}
              rowTo={containerTo}
              tone={(c) => (containerFailed(c) ? "stop" : undefined)}
              projectOf={(c) => c.project}
              empty={
                show !== "all" && all.length
                  ? { title: `No container is ${show === "failed" ? "crashed" : show}`, action: { label: "Show all containers", kind: "nav", to: "/containers" } }
                  : {
                      title: "No containers yet",
                      body: (
                        <>
                          {data.runtime} is running but has no containers. Run <Mono>{data.tool} compose up -d</Mono> in a project that has a compose file.
                        </>
                      ),
                    }
              }
            />
          </Section>
          <Section title="Compose projects" note={`${data.composeProjects.length} found from container labels`}>
            <DataTable
              id="running.composeProjects"
              rows={data.composeProjects}
              columns={composeColumns}
              rowKey={(p) => p.name}
              rowTo={(p) => composeTo(p.name)}
              projectOf={(p) => p.project}
              empty={{ title: "No compose projects", body: "Containers started with compose are grouped here by their compose project." }}
            />
          </Section>
          <Section title="Images" note={data.imagesProblem ? data.sources?.images : `${data.images.length} on disk`}>
            <DataTable
              id="running.images"
              rows={data.images}
              columns={imageColumns}
              rowKey={(i) => `${i.id}:${i.repository}:${i.tag}`}
              rowTo={(i) => imageTo(imageKey(i))}
              empty={
                data.imagesProblem
                  ? { title: "Images could not be listed", body: data.imagesProblem }
                  : { title: "No images on disk", body: `${data.tool} images lists nothing. An image appears once a container is pulled or built.` }
              }
            />
          </Section>
        </>
      )}
    </Page>
  );
}
