import { useParams } from "react-router-dom";
import {
  Bars, Empty, FieldTable, Flow, Loading, Mono, Page, Problem, Section, Split, Status, fmt, useRunAction,
  type ActionDef, type FieldRow, type FlowEdge, type FlowNode,
} from "@/components/bolt";
import { Chips, FilterBar, useFilters } from "@/routes/planning/shared";
import { LogLines, NameList, PathText, ProcLink, ProjectLink, jobStateTone, linesOfDay, openJobFile, openJobLog, procTo, revealJob, startJob, stopJob, useLive } from "./parts";
import type { Job, JobDetail } from "./types";

const crumbs = [{ to: "/jobs", label: "Background jobs" }];

/** Trigger, launchd, the program, and where its output goes. */
function steps(j: Job): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const program = j.programDisplay.split("/").pop() || j.programDisplay || "program";
  const nodes: FlowNode[] = [
    { id: "trigger", label: j.schedule, detail: j.nextRun ? `next ${fmt.dateTime(j.nextRun)}` : "trigger", col: 0, row: 0 },
    { id: "launchd", label: "launchd", detail: j.loaded ? "loaded" : "not loaded", tone: j.loaded ? "none" : "warn", col: 1, row: 0 },
    { id: "program", label: program, detail: [j.pid ? `running, pid ${j.pid}` : j.lastExitText || j.state, j.runs != null ? `${j.runs} ${j.runs === 1 ? "run" : "runs"}` : ""].filter(Boolean).join(" · "), tone: jobStateTone(j), col: 2, row: 0 },
  ];
  const edges: FlowEdge[] = [
    { from: "trigger", to: "launchd" },
    { from: "launchd", to: "program" },
  ];
  let row = 0;
  if (j.stdoutPath) {
    nodes.push({ id: "out", label: j.stdoutPath.split("/").pop() ?? "output", detail: "output log", col: 3, row });
    edges.push({ from: "program", to: "out" });
    row += 1;
  }
  if (j.stderrPath && j.stderrPath !== j.stdoutPath) {
    nodes.push({ id: "err", label: j.stderrPath.split("/").pop() ?? "errors", detail: "error log", col: 3, row });
    edges.push({ from: "program", to: "err" });
  }
  return { nodes, edges };
}

export function JobDetailScreen() {
  const { id } = useParams();
  const key = fmt.dec(id);
  const q = useLive<JobDetail>("jobs.get", { id: key });
  const run = useRunAction();
  const filters = useFilters();
  const day = filters.get("day");
  const d = q.data;
  const title = key.replace(/^(user|all|system|loaded):/, "");
  if (q.isLoading) {
    return (
      <Page title={title} crumbs={crumbs}>
        <Loading what="Asking launchd" />
      </Page>
    );
  }
  if (q.error || !d) {
    return (
      <Page title={title} crumbs={crumbs}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }
  const j = d.job;
  if (!d.found || !j) {
    return (
      <Page title={title} crumbs={crumbs}>
        <Empty title="This job is gone" body={d.reason ?? "It is not loaded and its file was removed."} action={{ label: "Back to Background jobs", kind: "nav", to: "/jobs" }} />
      </Page>
    );
  }

  const plist = j.plistDisplay ?? undefined;
  const hasLog = !!(j.stdoutPath || j.stderrPath);
  const actions: ActionDef[] = [];
  if (j.canControl && j.pid == null) actions.push({ ...startJob(j), tone: j.failed ? "primary" : "plain" });
  if (j.canControl && j.pid != null) actions.push(stopJob(j));
  if (hasLog) actions.push(openJobLog(j, j.failed && j.stderrPath ? "err" : "out"));
  if (j.plistPath) actions.push({ ...revealJob(j), label: "Show file in Finder" });

  // Where each value comes from: the job's own `source` (launchctl or the plist) and the plist file.
  const from = j.source;
  const rows: FieldRow[] = [
    { field: "Label", value: <Mono>{j.label}</Mono>, source: from },
    { field: "State", value: <Status tone={jobStateTone(j)}>{j.state}</Status>, source: d.launchd?.source ?? from },
    { field: "Last exit", value: j.lastExitText || (j.pid ? "Still running" : "Not known"), source: d.launchd?.source ?? from },
    { field: "Runs", value: j.runs != null ? `${j.runs} since it was loaded` : "Not known", source: d.launchd?.source ?? from },
    { field: "PID", value: j.pid ? <ProcLink pid={j.pid} /> : "Not running", source: d.launchd?.source ?? from },
    { field: "Schedule", value: j.schedule, source: from },
    ...(j.nextRun || j.scheduleKind === "calendar"
      ? [{ field: "Next run", value: j.nextRun ? fmt.dateTime(j.nextRun) : j.loaded ? "Not worked out" : "Not while it is unloaded", source: from }]
      : []),
    { field: "Runs at login", value: j.runAtLoad ? "Yes" : "No", source: from },
    { field: "Kept running", value: j.keepAlive ? "Yes, launchd restarts it" : "No", source: from },
    { field: "Program", value: <PathText>{j.programDisplay || "Not known"}</PathText>, source: from },
    { field: "Command", value: <PathText>{j.commandLine || "Not known"}</PathText>, source: from },
    { field: "Working folder", value: j.workingDir ? <PathText>{j.workingDir}</PathText> : "Not set", source: from },
    { field: "Project", value: <ProjectLink project={j.project} name={j.projectName} />, source: "the working folder and program, matched to your project folders" },
    { field: "Output log", value: j.stdoutPath ? <PathText>{j.stdoutPath}</PathText> : "Not kept", source: from, action: j.stdoutPath ? { ...openJobLog(j, "out"), label: "Open" } : undefined },
    { field: "Error log", value: j.stderrPath ? <PathText>{j.stderrPath}</PathText> : "Not kept", source: from, action: j.stderrPath ? { ...openJobLog(j, "err"), label: "Open" } : undefined },
    { field: "File", value: j.plistDisplay ? <PathText>{j.plistDisplay}</PathText> : "None: it was loaded with launchctl", source: from, action: j.plistPath ? { ...revealJob(j), label: "Show in Finder" } : undefined },
    // Two facts, two rows: whose the job is, and what MacBolt may do with it.
    { field: "Whose", value: j.scopeLabel, source: from },
    { field: "MacBolt can", value: j.canControl ? "Start and stop it" : "Only read it", source: "its folder: only your own jobs are changed" },
  ];

  const flow = steps(j);
  const logs = d.logs ?? [];
  const byDay = d.logByDay ?? [];
  const fields = d.fields ?? [];
  const env = d.envNames ?? [];
  const launchd = d.launchd;
  const pick = (nodeId: string) => {
    if (nodeId === "program" && j.pid) return run({ label: "Program", kind: "nav", to: procTo({ pid: j.pid }) });
    if (nodeId === "out" && j.stdoutPath) return run(openJobLog(j, "out"));
    if (nodeId === "err" && j.stderrPath) return run(openJobLog(j, "err"));
    return undefined;
  };
  const canPick = !!(j.pid || j.stdoutPath || j.stderrPath);

  return (
    <Page
      title={j.label}
      sub={`${j.schedule}. ${j.failed ? `Its last run failed: ${j.lastExitText}.` : j.pid ? "Running now." : `${j.state}.`}`}
      crumbs={crumbs}
      actions={actions}
    >
      <Split
        main={
          <>
            <Section title="How it runs">
              <Flow nodes={flow.nodes} edges={flow.edges} height={j.stdoutPath && j.stderrPath && j.stderrPath !== j.stdoutPath ? 170 : 110} onPick={canPick ? pick : undefined} />
            </Section>
            {byDay.length ? (
              <Section title="Log lines by day" note={logs.length > 1 ? "its logs added together, from the end of each (the last 256 KB)" : "from the end of its log (the last 256 KB)"}>
                <Bars data={byDay.map((x) => ({ day: x.day, lines: x.lines }))} series={[{ key: "lines", label: "Log lines" }]} height={160} onPick={(row) => filters.set({ day: String(row.day) })} />
                <FilterBar>
                  <Chips<string>
                    label="Day"
                    value={day ?? "all"}
                    options={[{ value: "all", label: "Every day" }, ...byDay.map((x) => ({ value: x.day, label: fmt.day(x.day), count: x.lines }))]}
                    onChange={(v) => filters.set({ day: v === "all" ? null : v })}
                  />
                </FilterBar>
              </Section>
            ) : null}
            {logs.length === 0 ? (
              <Section title="Log">
                <Empty
                  title="This job keeps no log"
                  body={`Its plist sets no StandardOutPath or StandardErrorPath, so launchd throws its output away.${j.canControl ? " Add one to see why a run failed." : ""}`}
                />
              </Section>
            ) : (
              logs.map((l) => {
                const lines = linesOfDay(l.log.lines, day);
                // The chart counts the whole file; the page carries only its last lines. Only this log's own
                // counts say its lines of that day exist: the chart adds every log together.
                const furtherBack = !!day && lines.length === 0 && (l.byDay ?? []).some((x) => x.day === day && x.lines > 0);
                return (
                  <Section
                    key={l.which}
                    title={l.kind === "Output" ? "Output log" : "Error log"}
                    note={`${l.log.display}${l.log.modified ? ` · written ${fmt.ago(l.log.modified)}` : ""}`}
                    actions={l.log.exists ? [{ ...openJobLog(j, l.which), label: "Open file" }] : undefined}
                  >
                    {!l.log.exists ? (
                      <Empty title="The log file does not exist yet" body="It is created the first time the job writes to it." />
                    ) : !l.log.readable ? (
                      <Empty title="The log file cannot be read" body="It belongs to another user or the system." />
                    ) : l.log.lines.length === 0 ? (
                      <Empty title="The log is empty" />
                    ) : furtherBack ? (
                      <Empty
                        title={`The lines of ${fmt.day(day!)} are further back than the last ${l.log.lines.length} shown`}
                        body="Open the file to read them."
                        action={{ ...openJobLog(j, l.which), label: "Open file" }}
                      />
                    ) : lines.length === 0 ? (
                      <Empty title={`No line is dated ${day ? fmt.day(day) : ""}`} body="Lines without a date at their start are counted on no day." action={{ label: "Show every day", kind: "nav", to: `/jobs/${fmt.enc(j.id)}` }} />
                    ) : (
                      <LogLines lines={lines} label={day ? `Lines of ${l.log.display} on ${fmt.day(day)}` : `Last lines of ${l.log.display}`} />
                    )}
                  </Section>
                );
              })
            )}
            <Section title="Every key in its file" note={plist ?? "no plist file"} actions={j.plistPath ? [openJobFile(j)] : undefined}>
              {fields.length ? (
                <FieldTable rows={fields.map((f) => ({ field: f.key, value: <PathText>{f.value}</PathText>, source: f.source }))} />
              ) : (
                <Empty title="No plist file" body="This job was loaded straight into launchd, so there is no file to read. The facts above come from launchd itself." />
              )}
            </Section>
            {launchd ? (
              <Section title="From launchd" note={launchd.source}>
                <FieldTable
                  rows={[
                    { field: "State", value: launchd.state || "Not known", source: launchd.source },
                    { field: "Type", value: launchd.type || "Not known", source: launchd.source },
                    { field: "Runs", value: launchd.runs != null ? String(launchd.runs) : "Not known", source: launchd.source },
                    { field: "Last exit", value: launchd.lastExit != null ? String(launchd.lastExit) : "Not known", source: launchd.source },
                    { field: "PID", value: launchd.pid ? <ProcLink pid={launchd.pid} /> : "Not running", source: launchd.source },
                    { field: "Program", value: <PathText>{launchd.program || "Not known"}</PathText>, source: launchd.source },
                    { field: "Arguments", value: <PathText>{launchd.arguments.join(" ") || "None"}</PathText>, source: launchd.source },
                  ]}
                />
              </Section>
            ) : null}
            {env.length ? (
              <Section title="Environment" note={`${env.length} variable names · values are never read`}>
                <NameList names={env} />
              </Section>
            ) : null}
          </>
        }
        side={
          <Section title="Job" note={<Mono>{plist ? "launchctl print, plist" : "launchctl print"}</Mono>}>
            <FieldTable rows={rows} />
          </Section>
        }
      />
    </Page>
  );
}
