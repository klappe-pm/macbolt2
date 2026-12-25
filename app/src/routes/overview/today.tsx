import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { ActionButton, DataTable, Go, Loading, Page, Problem, Section, Split, Status, Tag, fmt, useUi, type ActionDef, type Column } from "@/components/bolt";
import { Chips, DAY_TABS, FilterBar, useFilters } from "@/routes/planning/shared";
import { Dash, Facts, HourBars, Notes, Num, ProjectName, checksTone, longDay, projectOf, since, stillReading, topNeeds, useOverview } from "./shared";
import type { Need, NotificationsAnswer, PickupRow, RunningRow, StartRow, TodayAnswer } from "./types";

/** Asks every source again. Changes nothing but MacBolt's own saved copy. */
export const READ_AGAIN: ActionDef = { label: "Read again", kind: "change", cmd: "overview.refresh" };

const needColumns: Column<Need>[] = [
  { key: "what", header: "What", value: (n) => n.title, cell: (n) => <Go to={n.to}>{n.title}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (n) => (n.action ? <ActionButton action={n.action} /> : <Dash />) },
  { key: "project", header: "Project", value: (n) => n.projectName, cell: (n) => <ProjectName row={n} /> },
  { key: "since", header: "Since", value: (n) => n.when, cell: (n) => since(n.when) || <Dash /> },
  { key: "detail", header: "Detail", value: (n) => n.detail },
  { key: "kind", header: "Kind", value: (n) => n.kind },
];

const pickupBase: Column<PickupRow>[] = [
  { key: "suggested", header: "Suggested", value: (r) => r.suggested.label, plain: true, cell: (r) => <ActionButton action={r.suggested} /> },
  { key: "branch", header: "Branch", value: (r) => r.branch, mono: true },
  { key: "last", header: "Last worked", value: (r) => (r.lastWorked ? Date.parse(r.lastWorked) : null), cell: (r) => (r.lastWorked ? <span title={fmt.dateTime(r.lastWorked)}>{fmt.ago(r.lastWorked)}</span> : <Dash />) },
  { key: "by", header: "By", value: (r) => r.by },
  { key: "did", header: "Did", value: (r) => r.did, cell: (r) => (r.did ? <Go to={r.didTo}>{r.did}</Go> : <Dash />) },
  { key: "next", header: "Next", value: (r) => r.next, cell: (r) => (r.next && r.nextTo ? <Go to={r.nextTo}>{r.next}</Go> : <Dash />) },
  { key: "changed", header: "Changed", value: (r) => r.changed, align: "right", cell: (r) => <Num n={r.changed} to={r.repoTo} /> },
  { key: "unpushed", header: "Unpushed", value: (r) => r.unpushed, align: "right", cell: (r) => <Num n={r.unpushed} to={r.repoTo} /> },
  { key: "pr", header: "PR", value: (r) => r.pr, cell: (r) => (r.pr && r.prTo ? <span title={r.prTitle ?? undefined}><Go to={r.prTo}>{r.pr}</Go></span> : <Dash />) },
  { key: "checks", header: "Checks", value: (r) => r.checksText, cell: (r) => (r.checksText ? <Tag tone={checksTone(r.checks)}>{r.checksText}</Tag> : <Dash />) },
  { key: "running", header: "Running", value: (r) => r.running, align: "right", cell: (r) => <Num n={r.running} to="/running" /> },
  { key: "space", header: "Space", value: (r) => r.space, cell: (r) => (r.space && r.spaceTo ? <Go to={r.spaceTo}>{r.space}</Go> : <Dash />) },
];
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
  { key: "worktrees", header: "Worktrees", value: (r) => r.worktrees, align: "right", cell: (r) => <Num n={r.worktrees} to="/today?show=worktrees" /> },
  { key: "worktreesOpen", header: "With open work", value: (r) => r.worktreesOpen, align: "right", cell: (r) => <Num n={r.worktreesOpen} to="/today?show=worktrees" /> },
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
  { key: "start", header: "Start", plain: true, cell: (r) => <ActionButton action={r.action} /> },
  { key: "kind", header: "Kind", value: (r) => (r.kind === "Setup" ? "Session setup" : r.kind) },
  { key: "detail", header: "What it does", value: (r) => r.detail },
  { key: "project", header: "Project", value: (r) => r.projectName, cell: (r) => <ProjectName row={r} /> },
  { key: "last", header: "Last used", value: (r) => (r.last ? Date.parse(r.last) : null), hideBlank: true, cell: (r) => (r.last ? fmt.ago(r.last) : <span className="text-mute">Not yet</span>) },
  { key: "used", header: "Times", value: (r) => r.used || null, align: "right", hideBlank: true },
];

const runningColumns: Column<RunningRow>[] = [
  { key: "what", header: "What", value: (r) => r.title ?? r.name, cell: (r) => <span className="block max-w-40 truncate" title={r.title ?? r.name}><Go to={r.to}>{r.title ?? r.name}</Go></span> },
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
  const data = q.data;
  const needs = useMemo(() => topNeeds(data?.needs ?? [], context, filter), [data, context, filter]);
  const [projects, trees] = useMemo(() => {
    const rows = data?.pickup ?? [];
    return [rows.filter((r) => !r.worktreeOf), rows.filter((r) => r.worktreeOf)];
  }, [data]);

  const pickup = show === "projects" ? projects : trees;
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
      <Notes notes={data.notes} />
      <Split
        main={
          <>
            <Section title="Needs you" note={needs.total ? <Go to="/inbox">{needs.rows.length < needs.total ? `See all ${needs.total}` : "Open the full list"}</Go> : null}>
              {!needs.total && stillReading(data.notes) ? (
                <Loading what="Checking what needs you" />
              ) : (
                <DataTable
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
              {trees.length ? (
                <FilterBar>
                  <Chips
                    label="Show"
                    value={show}
                    onChange={(v) => filters.set({ show: v === "projects" ? null : v, all: null })}
                    options={[
                      { value: "projects", label: "Projects", count: projects.length },
                      { value: "worktrees", label: "Worktrees", count: trees.length },
                    ]}
                  />
                </FilterBar>
              ) : null}
              {!pickup.length && stillReading(data.notes, ["repos", "sessions"]) ? (
                <Loading what="Reading your projects" />
              ) : (
                <DataTable
                  key={show}
                  rows={listed}
                  columns={show === "projects" ? projectColumns : worktreeColumns}
                  rowKey={(r) => r.id}
                  rowTo={(r) => r.to}
                  tone={(r) => r.tone ?? undefined}
                  projectOf={projectOf}
                  searchable={listed.length > PICKUP_SHOWN}
                  empty={{
                    title: "No project was worked on in the last 14 days",
                    body: "Commits and agent sessions in your project folders show up here.",
                    action: { label: "See all projects", kind: "nav", to: "/projects" },
                  }}
                />
              )}
              {listed.length < pickup.length ? (
                <p className="px-4 py-1 text-xs text-mute">
                  The {listed.length} newest.{" "}
                  <button className="underline" onClick={() => filters.set({ all: "1" })}>
                    Show all {pickup.length}
                  </button>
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
                <DataTable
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
            <Section title="Running now" note={<Go to="/running">All {data.running.length}</Go>}>
              {!data.running.length && stillReading(data.notes, ["running"]) ? <Loading what="Reading running processes" /> : <RunningTable rows={data.running} />}
            </Section>
            <Section title="Today so far" note={<Go to={`/activity?day=${data.day}`}>Activity</Go>}>
              <HourBars rows={data.byHour} reading={stillReading(data.notes, ["commits"])} onPick={() => navigate(`/activity?day=${data.day}`)} />
              <Facts facts={data.facts} />
            </Section>
          </>
        }
      />
    </Page>
  );
}

/** What the colours mean, once, where the day starts. */
function ColourKey() {
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-0.5 border-b border-hair px-4 py-1 text-xs text-mute">
      <Status tone="act">Do this next</Status>
      <Status tone="go">Running</Status>
      <Status tone="warn">Check this</Status>
      <Status tone="stop">Failing, or stops something</Status>
    </p>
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
                <DataTable rows={needs.rows} columns={needColumns} rowKey={(n) => n.id} rowTo={(n) => n.to} tone={(n) => n.tone} searchable={false} />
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
      <DataTable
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
