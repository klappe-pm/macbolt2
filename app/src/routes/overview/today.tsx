import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { ActionButton, DataTable, Go, Loading, Page, Problem, Section, Split, Tag, fmt, useUi, type ActionDef, type Column } from "@/components/bolt";
import { Chips, DAY_TABS, FilterBar, useFilters } from "@/routes/planning/shared";
import { ColourKey, Dash, Facts, HourBars, Notes, Num, ProjectName, checksTone, longDay, projectOf, since, stillReading, topNeeds, useOverview } from "./shared";
import type { Need, NotificationsAnswer, PickupRow, RunningRow, StartRow, TodayAnswer } from "./types";

/** Asks every source again. Changes nothing but MacBolt's own saved copy. */
export const READ_AGAIN: ActionDef = { label: "Read again", kind: "change", cmd: "overview.refresh" };

const needColumns: Column<Need>[] = [
  { key: "what", header: "What", value: (n) => n.title, cell: (n) => <Go to={n.to}>{n.title}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (n) => (n.action ? <ActionButton action={n.action} /> : <Dash />) },
  { key: "project", header: "Project", value: (n) => n.projectName, cell: (n) => <ProjectName row={n} /> },
  { key: "since", header: "Since", value: (n) => (n.when ? Date.parse(n.when) : null), cell: (n) => since(n.when) || <Dash /> },
  { key: "detail", header: "Detail", value: (n) => n.detail },
  { key: "source", header: "Source", value: (n) => n.source ?? null, mono: true, hideBlank: true },
  { key: "kind", header: "Kind", value: (n) => n.kind },
];

/** The running processes of one project, on the Running screen. */
const runningOf = (project: string | null | undefined) => (project ? `/running?project=${fmt.enc(project)}` : "/running");
/** The worktrees of one project, in this screen's own list. */
const worktreesOf = (project: string) => `/today?show=worktrees&of=${fmt.enc(project)}`;

const pickupBase: Column<PickupRow>[] = [
  { key: "suggested", header: "Suggested", value: (r) => r.suggested.label, plain: true, cell: (r) => <ActionButton action={r.suggested} /> },
  { key: "branch", header: "Branch", value: (r) => r.branch, mono: true },
  { key: "last", header: "Last worked", value: (r) => (r.lastWorked ? Date.parse(r.lastWorked) : null), cell: (r) => (r.lastWorked ? <span title={fmt.dateTime(r.lastWorked)}>{fmt.ago(r.lastWorked)}</span> : <Dash />) },
  { key: "by", header: "By", value: (r) => r.by },
  { key: "did", header: "Did", value: (r) => r.did, cell: (r) => (r.did ? <Go to={r.didTo}>{r.did}</Go> : <Dash />) },
  { key: "next", header: "Next", value: (r) => r.next, cell: (r) => (r.next && r.nextTo ? <Go to={r.nextTo}>{r.next}</Go> : <Dash />) },
  { key: "changed", header: "Changed", value: (r) => r.changed, align: "right", cell: (r) => <Num n={r.changed} to={r.repoTo} /> },
  { key: "unpushed", header: "Unpushed", value: (r) => r.unpushed, align: "right", cell: (r) => <Num n={r.unpushed} to={r.repoTo} /> },
  { key: "pr", header: "PR", value: (r) => r.pr, cell: (r) => (r.pr && r.prTo ? <Go to={r.prTo}>{r.pr}</Go> : <Dash />) },
  { key: "prTitle", header: "PR title", value: (r) => r.prTitle, hideBlank: true },
  { key: "checks", header: "Checks", value: (r) => r.checksText, cell: (r) => (r.checksText ? <Tag tone={checksTone(r.checks)}>{r.checksText}</Tag> : <Dash />) },
  { key: "servers", header: "Servers", value: (r) => r.servers || null, align: "right", hideBlank: true, cell: (r) => <Num n={r.servers} to={runningOf(r.project)} /> },
  { key: "agents", header: "Agents", value: (r) => r.agents || null, align: "right", hideBlank: true, cell: (r) => <Num n={r.agents} to={runningOf(r.project)} /> },
  { key: "space", header: "Space", value: (r) => r.space, cell: (r) => (r.space && r.spaceTo ? <Go to={r.spaceTo}>{r.space}</Go> : <Dash />) },
  {
    key: "session",
    header: "Newest session",
    value: (r) => r.sessionStatus,
    hideBlank: true,
    cell: (r) => (r.sessionStatus && r.sessionTo ? <Go to={r.sessionTo}>{SESSION_WORD[r.sessionStatus] ?? r.sessionStatus}</Go> : <Dash />),
  },
];
const SESSION_WORD: Record<string, string> = { waiting: "Waiting", running: "Running", ended: "Ended" };
const nameColumn: Column<PickupRow> = {
  key: "project",
  header: "Project",
  value: (r) => r.projectName,
  cell: (r) => (
    <span title={r.id}>
      <Go to={r.to}>{r.projectName}</Go>
    </span>
  ),
};
const projectColumns: Column<PickupRow>[] = [
  nameColumn,
  ...pickupBase,
  { key: "worktrees", header: "Worktrees", value: (r) => r.worktrees || null, align: "right", hideBlank: true, cell: (r) => <Num n={r.worktrees} to={worktreesOf(r.id)} /> },
  { key: "worktreesOpen", header: "With open work", value: (r) => r.worktreesOpen || null, align: "right", hideBlank: true, cell: (r) => <Num n={r.worktreesOpen} to={worktreesOf(r.id)} /> },
];
const worktreeColumns: Column<PickupRow>[] = [
  { ...nameColumn, header: "Worktree" },
  pickupBase[0],
  {
    key: "of",
    header: "Project",
    value: (r) => r.worktreeOfName,
    cell: (r) => (r.worktreeOf ? <Go to={`/projects/${fmt.enc(r.worktreeOf)}`}>{r.worktreeOfName}</Go> : <Dash />),
  },
  ...pickupBase.slice(1),
];

const startColumns: Column<StartRow>[] = [
  { key: "name", header: "Name", value: (r) => r.name, cell: (r) => <Go to={r.to}>{r.name}</Go> },
  { key: "suggested", header: "Suggested", value: (r) => r.action.label, plain: true, cell: (r) => <ActionButton action={r.action} /> },
  { key: "kind", header: "Kind", value: (r) => (r.kind === "Setup" ? "Session setup" : r.kind) },
  { key: "detail", header: "What it does", value: (r) => r.detail },
  { key: "project", header: "Project", value: (r) => r.projectName, cell: (r) => <ProjectName row={r} /> },
  { key: "last", header: "Last used", value: (r) => (r.last ? Date.parse(r.last) : null), hideBlank: true, cell: (r) => (r.last ? fmt.ago(r.last) : <span className="text-mute">Not yet</span>) },
  { key: "used", header: "Times", value: (r) => r.used || null, align: "right", hideBlank: true },
];

const runningColumns: Column<RunningRow>[] = [
  { key: "what", header: "What", value: (r) => r.title ?? r.name, cell: (r) => <Go to={r.to}>{r.title ?? r.name}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (r) => <ActionButton action={r.open ?? { label: "Details", kind: "nav", to: r.to }} /> },
  { key: "project", header: "Project", value: (r) => r.projectName, cell: (r) => <ProjectName row={r} /> },
  { key: "up", header: "Up", value: (r) => r.upSeconds, align: "right", cell: (r) => fmt.duration(r.upSeconds) },
  { key: "stop", header: "Stop", plain: true, cell: (r) => <ActionButton action={r.stop} /> },
  { key: "reach", header: "Reached from", value: (r) => (r.port == null ? null : r.exposed ? "Your network" : "This Mac"), hideBlank: true },
  { key: "by", header: "Program", value: (r) => (r.title ? r.name : null), hideBlank: true },
];
const RUNNING_SHOWN = 12;
/** Rows of "Pick up" before "show all", so what can be started stays within reach. */
const PICKUP_SHOWN = 12;

export function TodayScreen() {
  const q = useOverview<TodayAnswer>("overview.today");
  const navigate = useNavigate();
  const context = useUi((s) => s.context);
  const filter = useUi((s) => s.filterToContext);
  const filters = useFilters();
  const show = filters.get("show") === "worktrees" ? "worktrees" : "projects";
  // `of` narrows the worktree list to one project's, the way a count in the project list links to it.
  const of = show === "worktrees" ? filters.get("of") : null;
  const data = q.data;
  const needs = useMemo(() => topNeeds(data?.needs ?? [], context, filter), [data, context, filter]);
  const [projects, allTrees] = useMemo(() => {
    const rows = data?.pickup ?? [];
    return [rows.filter((r) => !r.worktreeOf), rows.filter((r) => r.worktreeOf)];
  }, [data]);
  const trees = of ? allTrees.filter((r) => r.worktreeOf === of) : allTrees;
  const ofName = of ? (trees[0]?.worktreeOfName ?? projects.find((p) => p.id === of)?.projectName ?? of) : null;

  const pickup = show === "projects" ? projects : trees;
  const hiddenNeeds = (data?.needs.length ?? 0) - needs.total;
  // A context filters the table by itself, so then it gets every row.
  const listed = context || filters.get("all") ? pickup : pickup.slice(0, PICKUP_SHOWN);

  if (q.isLoading) return <TodayFilling />;
  if (q.error || !data)
    return (
      <Page title="Today" tabs={DAY_TABS}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );

  return (
    <Page title="Today" sub={`${longDay(data.day)}. Where you stopped in each project, and the next thing to do.`} tabs={DAY_TABS} actions={[READ_AGAIN]}>
      <ColourKey />
      <Notes notes={data.notes} reads={data.reads} />
      <Split
        main={
          <>
            <Section
              title="Needs you"
              note={
                needs.total || hiddenNeeds > 0 ? (
                  <>
                    {needs.total ? <Go to="/inbox">{needs.rows.length < needs.total ? `See all ${needs.total}` : "Open the full list"}</Go> : null}
                    {hiddenNeeds > 0 && context ? (
                      <span>
                        {" "}
                        <Go to="/inbox">{hiddenNeeds === 1 ? "1 more" : `${hiddenNeeds} more`}</Go> outside {context.name}
                      </span>
                    ) : null}
                  </>
                ) : null
              }
            >
              {!needs.total && stillReading(data.notes) ? (
                <Loading what="Checking what needs you" />
              ) : (
                <DataTable id="today.needs"
                  rows={needs.rows}
                  columns={needColumns}
                  rowKey={(n) => n.id}
                  rowTo={(n) => n.to}
                  tone={(n) => n.tone}
                  searchable={false}
                  empty={{
                    title: context && filter && data.needs.length ? `Nothing in ${context.name} needs you` : "Nothing is waiting on you",
                    body: "Sessions that wait for an answer, failing checks, unpushed commits, drift and due dates show up here.",
                  }}
                />
              )}
            </Section>
            <Section title="Pick up where you left off" note="Last 14 days, newest first">
              {allTrees.length ? (
                <FilterBar>
                  <Chips
                    label="Show"
                    value={show}
                    onChange={(v) => filters.set({ show: v === "projects" ? null : v, all: null, of: null })}
                    options={[
                      { value: "projects", label: "Projects", count: projects.length },
                      { value: "worktrees", label: "Worktrees", count: allTrees.length },
                    ]}
                  />
                  {of ? (
                    <span className="flex items-center gap-2 text-xs text-mute">
                      Worktrees of {ofName}
                      <ActionButton action={{ label: "Show every worktree", kind: "nav", to: "/today?show=worktrees" }} />
                    </span>
                  ) : null}
                </FilterBar>
              ) : null}
              {!pickup.length && stillReading(data.notes, ["repos", "sessions"]) ? (
                <Loading what="Reading your projects" />
              ) : (
                <DataTable id={`today.pickup.${show}`}
                  key={show}
                  rows={listed}
                  columns={show === "projects" ? projectColumns : worktreeColumns}
                  rowKey={(r) => r.id}
                  rowTo={(r) => r.to}
                  tone={(r) => r.tone ?? undefined}
                  projectOf={projectOf}
                  searchable={listed.length > PICKUP_SHOWN}
                  empty={
                    data.projectsProblem
                      ? {
                          title: data.projectsProblem.reason,
                          body: `${data.projectsProblem.fix}. Commits and agent sessions in your project folders show up here once one is set.`,
                          action: { label: "Open Settings", kind: "nav", to: "/settings" },
                        }
                      : {
                          title: "No project was worked on in the last 14 days",
                          body: "Commits and agent sessions in your project folders show up here.",
                          action: { label: "See all projects", kind: "nav", to: "/projects" },
                        }
                  }
                />
              )}
              {listed.length < pickup.length ? (
                <p className="flex items-center gap-2 px-4 py-1 text-xs text-mute">
                  The {listed.length} newest.
                  <ActionButton action={{ label: `Show all ${pickup.length}`, kind: "nav", to: `/today?all=1${show === "worktrees" ? `&show=worktrees${of ? `&of=${fmt.enc(of)}` : ""}` : ""}` }} />
                </p>
              ) : null}
            </Section>
            <Section
              title="Start something"
              actions={[
                { label: "New session", kind: "launch", cmd: "sessions.new" },
                { label: "New space", kind: "nav", to: "/spaces/new" },
                { label: "All commands", kind: "nav", to: "/commands" },
              ]}
            >
              {!data.start.length && stillReading(data.notes, ["spaces", "setups", "commands"]) ? (
                <Loading what="Reading spaces, setups and commands" />
              ) : (
                <DataTable id="today.start"
                  rows={data.start}
                  columns={startColumns}
                  rowKey={(r) => r.id}
                  rowTo={(r) => r.to}
                  projectOf={projectOf}
                  searchable={false}
                  empty={{
                    title: "Nothing saved to start yet",
                    body: "Spaces you save, session setups and commands you have run are listed here, each with its start button.",
                  }}
                />
              )}
            </Section>
          </>
        }
        side={
          <>
            <Section title="Running now" note={<Go to="/running">{data.running.length ? `All ${data.running.length}` : "Running"}</Go>}>
              {!data.running.length && stillReading(data.notes, ["running"]) ? <Loading what="Reading running processes" /> : <RunningTable rows={data.running} />}
            </Section>
            <Section title="Today so far" note={<Go to={`/activity?day=${data.day}`}>Activity</Go>}>
              <HourBars rows={data.byHour} reading={stillReading(data.notes, ["commits"])} onPick={(hour) => navigate(`/activity?day=${data.day}&hour=${Number(hour)}`)} />
              <Facts facts={data.facts} />
            </Section>
          </>
        }
      />
    </Page>
  );
}

/** Today before its answer is in: the same frame, with what the bell already knows. */
function TodayFilling() {
  const notices = useOverview<NotificationsAnswer>("overview.notifications");
  const context = useUi((s) => s.context);
  const filter = useUi((s) => s.filterToContext);
  const needs = topNeeds(notices.data?.items ?? [], context, filter);
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return (
    <Page title="Today" sub={`${longDay(day)}. Where you stopped in each project, and the next thing to do.`} tabs={DAY_TABS} actions={[READ_AGAIN]}>
      <ColourKey />
      <Split
        main={
          <>
            <Section title="Needs you" note={needs.total ? <Go to="/inbox">See all {needs.total}</Go> : null}>
              {needs.rows.length ? (
                <DataTable id="today.needs" rows={needs.rows} columns={needColumns} rowKey={(n) => n.id} rowTo={(n) => n.to} tone={(n) => n.tone} searchable={false} />
              ) : (
                <Loading what="Checking what needs you" />
              )}
            </Section>
            <Section title="Pick up where you left off">
              <Loading what="Reading your projects" />
            </Section>
            <Section title="Start something">
              <Loading what="Reading spaces, setups and commands" />
            </Section>
          </>
        }
        side={
          <Section title="Running now">
            <Loading what="Reading running processes" />
          </Section>
        }
      />
    </Page>
  );
}

function RunningTable({ rows }: { rows: RunningRow[] }) {
  const context = useUi((s) => s.context);
  // With a context set the table filters itself, so it gets every row; without one, the first dozen.
  const shown = context ? rows : rows.slice(0, RUNNING_SHOWN);
  return (
    <>
      <DataTable id="today.running"
        rows={shown}
        columns={runningColumns}
        rowKey={(r) => `${r.kind}:${r.id}`}
        rowTo={(r) => r.to}
        projectOf={projectOf}
        tone={(r) => (r.waiting ? "act" : r.exposed ? "warn" : undefined)}
        searchable={false}
        empty={{ title: "Nothing is running", body: "Local servers and agent sessions show up here.", action: { label: "See projects to start", kind: "nav", to: "/projects" } }}
      />
      {shown.length < rows.length ? (
        <p className="px-4 py-1 text-xs text-mute">
          The first {shown.length}. <Go to="/running">See all {rows.length}</Go>
        </p>
      ) : null}
    </>
  );
}
