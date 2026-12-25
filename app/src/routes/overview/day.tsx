import { ActionButton, DataTable, Go, Loading, Page, Problem, Section, Split, Status, Tag, fmt, type ActionDef, type Column } from "@/components/bolt";
import { Chips, DAY_TABS, FilterBar, useFilters } from "@/routes/planning/shared";
import { Dash, Facts, checksTone, HourBars, Notes, Num, ProjectName, clock, longDay, projectOf, stillReading, useOverview } from "./shared";
import type { DayAnswer, DayCommit, DayProject, DayPull, DaySession } from "./types";

const projectColumns: Column<DayProject>[] = [
  { key: "project", header: "Project", value: (r) => r.projectName, cell: (r) => <Go to={r.to}>{r.projectName}</Go> },
  { key: "carryOn", header: "Suggested", plain: true, cell: (r) => <ActionButton action={r.suggested} /> },
  { key: "did", header: "Did", value: (r) => r.didThen },
  { key: "waiting", header: "Waiting", value: (r) => (r.waiting ? "Yes" : null), hideBlank: true, cell: (r) => (r.waiting ? <Tag tone="act">Yes</Tag> : <Dash />) },
  { key: "conflicts", header: "Conflicts", value: (r) => r.conflicts || null, align: "right", hideBlank: true },
  { key: "changed", header: "Changed", value: (r) => r.changed ?? null, align: "right", cell: (r) => <Num n={r.changed} to={r.project ? `/repos/${fmt.enc(r.project)}` : null} /> },
  { key: "unpushed", header: "Unpushed", value: (r) => r.unpushed ?? null, align: "right", cell: (r) => <Num n={r.unpushed} to={r.project ? `/repos/${fmt.enc(r.project)}` : null} /> },
  { key: "pr", header: "PR", value: (r) => r.pr ?? null, cell: (r) => (r.pr && r.prTo ? <Go to={r.prTo}>{r.pr}</Go> : <Dash />) },
  { key: "checks", header: "Checks", value: (r) => r.checksText ?? null, cell: (r) => (r.checksText ? <Tag tone={checksTone(r.checks ?? null)}>{r.checksText}</Tag> : <Dash />) },
  { key: "start", header: "Start", value: (r) => r.first, cell: (r) => clock(r.first) || <Dash /> },
  { key: "end", header: "End", value: (r) => r.last, cell: (r) => clock(r.last) || <Dash /> },
  { key: "by", header: "By", value: (r) => r.doneBy },
  { key: "commits", header: "Commits", value: (r) => r.commits, align: "right", cell: (r) => <Num n={r.commits} to={r.project ? `/repos/${fmt.enc(r.project)}` : null} /> },
  { key: "sessions", header: "Sessions", value: (r) => r.sessions, align: "right", cell: (r) => <Num n={r.sessions} /> },
  { key: "prompts", header: "Prompts", value: (r) => r.prompts, align: "right", cell: (r) => <Num n={r.prompts} /> },
  { key: "opened", header: "PRs opened", value: (r) => r.opened, align: "right", cell: (r) => <Num n={r.opened} /> },
  { key: "merged", header: "PRs merged", value: (r) => r.merged, align: "right", cell: (r) => <Num n={r.merged} /> },
  { key: "files", header: "Files", value: (r) => r.filesChanged, align: "right", cell: (r) => <Num n={r.filesChanged} /> },
  { key: "added", header: "Added", value: (r) => r.additions, align: "right", cell: (r) => <Num n={r.additions} /> },
  { key: "removed", header: "Removed", value: (r) => r.deletions, align: "right", cell: (r) => <Num n={r.deletions} /> },
];

function sessionAction(s: DaySession): ActionDef {
  const project = s.project ?? undefined;
  if (s.status === "waiting") return { label: "Answer", kind: "launch", cmd: "sessions.show", args: { id: s.id }, project, tone: "primary" };
  if (s.status === "running") return { label: "Show", kind: "launch", cmd: "sessions.show", args: { id: s.id }, project, tone: "go" };
  if (s.canResume) return { label: "Resume session", kind: "launch", cmd: "sessions.resume", args: { id: s.id }, project };
  return { label: "Read it", kind: "nav", to: s.to };
}

const sessionColumns: Column<DaySession>[] = [
  { key: "title", header: "Session", value: (s) => s.title, cell: (s) => <Go to={s.to}>{s.title}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (s) => <ActionButton action={sessionAction(s)} /> },
  { key: "project", header: "Project", value: (s) => s.projectName, cell: (s) => <ProjectName row={s} /> },
  { key: "runtime", header: "By", value: (s) => s.runtime },
  { key: "first", header: "First prompt that day", value: (s) => s.firstPrompt },
  { key: "prompts", header: "Prompts", value: (s) => s.prompts, align: "right" },
  { key: "started", header: "Started", value: (s) => s.started, cell: (s) => fmt.dateTime(s.started) || <Dash /> },
  { key: "last", header: "Last active", value: (s) => s.lastActive, cell: (s) => fmt.dateTime(s.lastActive) || <Dash /> },
  { key: "now", header: "Now", value: (s) => s.status, cell: (s) => <Status tone={s.status === "waiting" ? "act" : s.status === "running" ? "go" : "none"}>{s.status === "waiting" ? "Waiting" : s.status === "running" ? "Running" : "Ended"}</Status> },
];

const commitColumns: Column<DayCommit>[] = [
  { key: "subject", header: "Commit", value: (c) => c.subject, cell: (c) => <Go to={c.to}>{c.subject}</Go> },
  { key: "at", header: "Time", value: (c) => Date.parse(c.at), cell: (c) => clock(c.at) },
  { key: "project", header: "Project", value: (c) => c.projectName, cell: (c) => <ProjectName row={c} /> },
  { key: "by", header: "By", value: (c) => c.by },
  { key: "files", header: "Files", value: (c) => c.files, align: "right", cell: (c) => <Num n={c.files} /> },
  { key: "added", header: "Added", value: (c) => c.additions, align: "right", cell: (c) => <Num n={c.additions} /> },
  { key: "removed", header: "Removed", value: (c) => c.deletions, align: "right", cell: (c) => <Num n={c.deletions} /> },
  { key: "short", header: "Id", value: (c) => c.short, mono: true },
];

const pullColumns: Column<DayPull>[] = [
  { key: "title", header: "Pull request", value: (p) => p.title, cell: (p) => <Go to={p.to}>{p.title}</Go> },
  { key: "event", header: "What happened", value: (p) => p.event, cell: (p) => <Tag tone={p.event === "Merged" ? "go" : "none"}>{p.event}</Tag> },
  { key: "name", header: "Number", value: (p) => p.name },
  { key: "at", header: "Time", value: (p) => Date.parse(p.at), cell: (p) => clock(p.at) },
  { key: "project", header: "Project", value: (p) => p.projectName, cell: (p) => <ProjectName row={p} /> },
  { key: "branch", header: "Branch", value: (p) => p.branch, mono: true },
];

type Part = "sessions" | "pulls" | "commits";

/** Yesterday, or with `?day=` any day of the last month. */
export function DayScreen() {
  const filters = useFilters();
  const day = filters.get("day") ?? "yesterday";
  const q = useOverview<DayAnswer>("overview.day", { day });
  const data = q.data;
  const title = day === "yesterday" || !data ? "Yesterday" : longDay(data.day);

  if (q.isLoading)
    return (
      <Page title="Yesterday" tabs={DAY_TABS}>
        <Loading what="Reading commits, sessions and pull requests of that day" />
      </Page>
    );
  if (q.error || !data)
    return (
      <Page title="Yesterday" tabs={DAY_TABS} actions={[{ label: "Go to yesterday", kind: "nav", to: "/yesterday" }]}>
        <Problem title="That day could not be read" error={q.error} retry={() => q.refetch()} />
      </Page>
    );

  const part = (filters.get("part") as Part | null) ?? "sessions";
  const go = (label: string, to: string | null): ActionDef[] => (to ? [{ label, kind: "nav", to: `/yesterday?day=${to}` }] : []);
  return (
    <Page
      title={title}
      sub={`${day === "yesterday" ? `${longDay(data.day)}. ` : ""}What was done, and what is still open now.`}
      tabs={DAY_TABS}
      actions={[...go("Day before", data.previous), ...go("Day after", data.isToday ? null : data.next), { label: "Usage that day", kind: "nav", to: `/usage/days/${data.day}` }]}
    >
      <Notes notes={data.notes} />
      <Split
        main={
          <>
            <Section title="What was done" note="Changes, PR and checks are as they stand now">
              {!data.projects.length && stillReading(data.notes, ["commits", "sessions", "prompts"]) ? (
                <Loading what="Reading what was done" />
              ) : (
                <DataTable
                  rows={data.projects}
                  columns={projectColumns}
                  rowKey={(r) => r.id}
                  rowTo={(r) => r.to}
                  projectOf={projectOf}
                  tone={(r) => r.tone ?? undefined}
                  empty={{
                    title: "Nothing was done on this Mac that day",
                    body: "No commits, sessions, prompts or pull requests were found.",
                    action: data.previous ? { label: "See the day before", kind: "nav", to: `/yesterday?day=${data.previous}` } : undefined,
                  }}
                />
              )}
            </Section>
            <Section title="The details">
              <FilterBar>
                <Chips<Part>
                  label="Details"
                  value={part}
                  onChange={(v) => filters.set({ part: v === "sessions" ? null : v })}
                  options={[
                    { value: "sessions", label: "Sessions", count: data.sessions.length },
                    { value: "pulls", label: "Pull requests", count: data.pulls.length },
                    { value: "commits", label: "Commits", count: data.commits.length },
                  ]}
                />
              </FilterBar>
              {part === "sessions" ? (
                <DataTable rows={data.sessions} columns={sessionColumns} rowKey={(s) => s.id} rowTo={(s) => s.to} projectOf={projectOf} empty={{ title: "No agent session was worked in that day" }} />
              ) : part === "pulls" ? (
                <DataTable rows={data.pulls} columns={pullColumns} rowKey={(p) => p.id} rowTo={(p) => p.to} projectOf={projectOf} empty={{ title: "No pull request was opened, merged or closed that day" }} />
              ) : (
                <DataTable rows={data.commits} columns={commitColumns} rowKey={(c) => c.id} rowTo={(c) => c.to} projectOf={projectOf} empty={{ title: "No commit was made that day" }} />
              )}
            </Section>
          </>
        }
        side={
          <>
            <Section title="By hour">
              <HourBars rows={data.byHour} reading={stillReading(data.notes, ["commits"])} />
            </Section>
            <Section title="In numbers" note={<Go to={`/activity?day=${data.day}`}>Timeline</Go>}>
              <Facts facts={data.facts} />
            </Section>
          </>
        }
      />
    </Page>
  );
}
