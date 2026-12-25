import { useParams } from "react-router-dom";
import {
  Bars, Empty, FieldTable, Flow, Loading, Mono, Page, Problem, Section, Split, Status, fmt,
  type ActionDef, type FieldRow, type FlowEdge, type FlowNode,
} from "@/components/bolt";
import { LogLines, NameList, PathText, ProcLink, ProjectLink, jobStateTone, startJob, stopJob, useLive } from "./parts";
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
  if (hasLog) actions.push({ label: "Open log file", kind: "launch", cmd: "jobs.openLog", args: { id: j.id, which: j.failed && j.stderrPath ? "err" : "out" }, project: j.project ?? undefined, refresh: [] });
  if (j.plistPath) actions.push({ label: "Show file in Finder", kind: "launch", cmd: "jobs.reveal", args: { id: j.id }, project: j.project ?? undefined, refresh: [] });

  const rows: FieldRow[] = [
    { field: "Label", value: <Mono>{j.label}</Mono> },
    { field: "State", value: <Status tone={jobStateTone(j)}>{j.state}</Status> },
    { field: "Last exit", value: j.lastExitText || (j.pid ? "Still running" : "Not known") },
    { field: "Runs", value: j.runs != null ? `${j.runs} since it was loaded` : "Not known" },
    { field: "PID", value: j.pid ? <ProcLink pid={j.pid} /> : "Not running" },
    { field: "Schedule", value: j.schedule },
    ...(j.nextRun || j.scheduleKind === "calendar" ? [{ field: "Next run", value: j.nextRun ? fmt.dateTime(j.nextRun) : "Not while it is unloaded" }] : []),
    { field: "Runs at login", value: j.runAtLoad ? "Yes" : "No" },
    { field: "Kept running", value: j.keepAlive ? "Yes, launchd restarts it" : "No" },
    { field: "Program", value: <PathText>{j.programDisplay || "Not known"}</PathText> },
    { field: "Command", value: <PathText>{j.commandLine || "Not known"}</PathText> },
    { field: "Working folder", value: j.workingDir ? <PathText>{j.workingDir}</PathText> : "Not set" },
    { field: "Project", value: <ProjectLink project={j.project} name={j.projectName} /> },
    { field: "Output log", value: j.stdoutPath ? <PathText>{j.stdoutPath}</PathText> : "Not kept" },
    { field: "Error log", value: j.stderrPath ? <PathText>{j.stderrPath}</PathText> : "Not kept" },
    { field: "File", value: j.plistDisplay ? <PathText>{j.plistDisplay}</PathText> : "None: it was loaded with launchctl" },
    { field: "Whose", value: j.canControl ? `${j.scopeLabel} (you can start and stop it)` : `${j.scopeLabel} (MacBolt does not change it)` },
  ];

  const flow = steps(j);
  const logs = d.logs ?? [];
  const byDay = d.logByDay ?? [];
  const fields = d.fields ?? [];
  const env = d.envNames ?? [];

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
        <Flow nodes={flow.nodes} edges={flow.edges} height={j.stdoutPath && j.stderrPath && j.stderrPath !== j.stdoutPath ? 170 : 110} />
      </Section>
      {byDay.length ? (
        <Section title="Log lines by day" note="from the end of its log">
          <Bars data={byDay.map((x) => ({ day: x.day, lines: x.lines }))} series={[{ key: "lines", label: "Log lines" }]} height={160} />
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
        logs.map((l) => (
          <Section key={l.which} title={l.kind === "Output" ? "Output log" : "Error log"} note={`${l.log.display}${l.log.modified ? ` · written ${fmt.ago(l.log.modified)}` : ""}`}>
            {!l.log.exists ? (
              <Empty title="The log file does not exist yet" body="It is created the first time the job writes to it." />
            ) : !l.log.readable ? (
              <Empty title="The log file cannot be read" body="It belongs to another user or the system." />
            ) : l.log.lines.length === 0 ? (
              <Empty title="The log is empty" />
            ) : (
              <LogLines lines={l.log.lines} label={`Last lines of ${l.log.display}`} />
            )}
          </Section>
        ))
      )}
      <Section title="Every key in its file" note={plist ?? "no plist file"}>
        {fields.length ? (
          <FieldTable rows={fields.map((f) => ({ field: f.key, value: <PathText>{f.value}</PathText> }))} />
        ) : (
          <Empty title="No plist file" body="This job was loaded straight into launchd, so there is no file to read. The facts above come from launchd itself." />
        )}
      </Section>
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
