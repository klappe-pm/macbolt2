import { ActionButton, Actions, DataTable, Go, Loading, Mono, Page, Problem, Section, Status, fmt, type Column } from "@/components/bolt";
import { Chips, FilterBar, useFilters } from "@/routes/planning/shared";
import { filled } from "../filled";
import { ProcLink, ProjectLink, jobStateTone, jobTo, oneOf, others, revealJob, startJob, stopJob, suggestJob, useLive } from "./parts";
import type { Job, JobsList } from "./types";

const columns: Column<Job>[] = [
  { key: "label", header: "Label", value: (j) => j.label, cell: (j) => <Go to={jobTo(j)}>{j.label}</Go> },
  { key: "suggested", header: "Suggested", value: (j) => suggestJob(j).label, cell: (j) => <ActionButton action={suggestJob(j)} />, plain: true },
  { key: "state", header: "State", value: (j) => j.state, cell: (j) => <Status tone={jobStateTone(j)}>{j.state}</Status> },
  { key: "lastExit", header: "Last exit", value: (j) => j.lastExitText },
  { key: "schedule", header: "Schedule", value: (j) => j.schedule },
  { key: "nextRun", header: "Next run", value: (j) => j.nextRun, cell: (j) => (j.nextRun ? fmt.dateTime(j.nextRun) : null) },
  { key: "project", header: "Project", value: (j) => j.projectName, cell: (j) => <ProjectLink project={j.project} name={j.projectName} /> },
  { key: "program", header: "Program", value: (j) => j.programDisplay, mono: true },
  { key: "runs", header: "Runs", value: (j) => j.runs, align: "right" },
  // The running program has a record of its own.
  { key: "pid", header: "PID", value: (j) => j.pid, cell: (j) => (j.pid ? <ProcLink pid={j.pid} /> : null), mono: true, align: "right" },
  { key: "scope", header: "Whose", value: (j) => j.scopeLabel },
  { key: "file", header: "File", value: (j) => j.plistDisplay ?? j.source, mono: true },
  {
    key: "actions",
    header: "",
    plain: true,
    cell: (j) => (
      <Actions
        actions={others(suggestJob(j), [
          ...(j.canControl ? (j.pid != null ? [stopJob(j)] : [startJob(j)]) : []),
          { label: "Details", kind: "nav", to: jobTo(j), subject: j.label },
          ...(j.plistPath ? [revealJob(j)] : []),
        ])}
      />
    ),
  },
];

const SHOWS = ["all", "failed", "running", "yours"] as const;
type Show = (typeof SHOWS)[number];

/** The same rules as the core's counts, so a count and its filter agree: "yours" is what MacBolt can start and stop. */
export const jobShown = (j: Job, show: Show) => show === "all" || (show === "failed" ? j.failed : show === "running" ? j.pid != null : j.canControl);

export function JobsScreen() {
  const q = useLive<JobsList>("jobs.list");
  const data = q.data;
  const filters = useFilters();
  const show = oneOf(filters.get("show"), SHOWS, "all");
  const jobs = data?.jobs ?? [];
  const shown = jobs.filter((j) => jobShown(j, show));
  const counts = data?.counts;
  return (
    <Page
      title="Background jobs"
      sub="Jobs macOS starts and keeps running for you (launchd): what each runs, when, and how its last run ended."
      actions={[{ label: "Running", kind: "nav", to: "/running" }]}
    >
      {q.isLoading ? (
        <Loading what="Reading launchd jobs" />
      ) : q.error || !data || !counts ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : (
        <>
          <FilterBar>
            <Chips<Show>
              label="Show"
              value={show}
              options={[
                { value: "all", label: "All", count: counts.total },
                { value: "failed", label: "Failed", count: counts.failed },
                { value: "running", label: "Running", count: counts.running },
                { value: "yours", label: "Yours", count: counts.yours },
              ]}
              onChange={(v) => filters.set({ show: v === "all" ? null : v })}
            />
          </FilterBar>
          <Section
            title="Jobs"
            note={
              <>
                <Go to="/jobs">{counts.total} found</Go>
                {" · "}
                <Go to="/jobs?show=running">{counts.running} running</Go>
                {counts.failed ? (
                  <>
                    {" · "}
                    <Go to="/jobs?show=failed">{counts.failed} failed</Go>
                  </>
                ) : null}
                {" · "}
                <Go to="/jobs?show=yours">{counts.yours} yours</Go>
              </>
            }
          >
            <DataTable
              id="running.jobs"
              rows={shown}
              columns={filled(shown, columns)}
              rowKey={(j) => j.id}
              rowTo={jobTo}
              tone={(j) => (j.failed ? "stop" : undefined)}
              projectOf={(j) => j.project}
              empty={
                show !== "all" && jobs.length
                  ? {
                      title: show === "failed" ? "No job has failed" : show === "running" ? "No job is running right now" : "None of these jobs is yours to start or stop",
                      action: { label: "Show all jobs", kind: "nav", to: "/jobs" },
                    }
                  : {
                      title: "No background jobs",
                      body: (
                        <>
                          Nothing is in {data.folders.map((f, i) => (
                            <span key={f.path}>
                              {i > 0 ? ", " : ""}
                              <Mono>{f.path}</Mono>
                            </span>
                          ))}{" "}
                          and launchd has no job of yours loaded. A job appears here once its plist file is saved in one of those folders.
                        </>
                      ),
                    }
              }
            />
          </Section>
        </>
      )}
    </Page>
  );
}
