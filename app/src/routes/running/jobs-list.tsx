import { ActionButton, Actions, DataTable, Loading, Mono, Page, Problem, Section, Status, fmt, type Column } from "@/components/bolt";
import { filled } from "../filled";
import { ProcLink, ProjectLink, jobStateTone, jobTo, others, startJob, stopJob, suggestJob, useLive } from "./parts";
import type { Job, JobsList } from "./types";

const columns: Column<Job>[] = [
  { key: "label", header: "Label", value: (j) => j.label },
  { key: "suggested", header: "Suggested", value: (j) => suggestJob(j).label, cell: (j) => <ActionButton action={suggestJob(j)} />, plain: true },
  { key: "state", header: "State", value: (j) => j.state, cell: (j) => <Status tone={jobStateTone(j)}>{j.state}</Status> },
  { key: "lastExit", header: "Last exit", value: (j) => j.lastExitText },
  { key: "schedule", header: "Schedule", value: (j) => j.schedule },
  { key: "nextRun", header: "Next run", value: (j) => j.nextRun, cell: (j) => (j.nextRun ? fmt.dateTime(j.nextRun) : null) },
  { key: "project", header: "Project", value: (j) => j.projectName, cell: (j) => <ProjectLink project={j.project} name={j.projectName} /> },
  { key: "program", header: "Program", value: (j) => j.programDisplay, mono: true },
  { key: "runs", header: "Runs", value: (j) => j.runs, align: "right" },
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
          { label: "Details", kind: "nav", to: jobTo(j) },
        ])}
      />
    ),
  },
];

export function JobsScreen() {
  const q = useLive<JobsList>("jobs.list");
  const data = q.data;
  return (
    <Page
      title="Background jobs"
      sub="Jobs macOS starts and keeps running for you (launchd): what each runs, when, and how its last run ended."
      actions={[{ label: "Running", kind: "nav", to: "/running" }]}
    >
      {q.isLoading ? (
        <Loading what="Reading launchd jobs" />
      ) : q.error || !data ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : (
        <Section
          title="Jobs"
          note={`${data.counts.total} found · ${data.counts.running} running${data.counts.failed ? ` · ${data.counts.failed} failed` : ""} · ${data.counts.yours} yours`}
        >
          <DataTable
            rows={data.jobs}
            columns={filled(data.jobs, columns)}
            rowKey={(j) => j.id}
            rowTo={jobTo}
            tone={(j) => (j.failed ? "stop" : undefined)}
            projectOf={(j) => j.project}
            empty={{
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
            }}
          />
        </Section>
      )}
    </Page>
  );
}
