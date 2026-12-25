import { useParams } from "react-router-dom";
import { Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Source, Status, fmt, useCall, type ActionDef, type FieldRow } from "@/components/bolt";
import { KindTag, crumbs, pullTo, tone } from "./shared";
import type { RunCheck, RunRow } from "./types";

const seconds = (ms?: number) => (ms == null ? "" : `${(ms / 1000).toFixed(1)} s`);

/** The log keeps a command as the program and its arguments. */
const line = (command: string | string[] | undefined) => (Array.isArray(command) ? command.join(" ") : (command ?? ""));

function CheckBlock({ c }: { c: RunCheck }) {
  const word = c.timedOut ? "Timed out" : c.passed ? "Passed" : `Failed, exit code ${c.exitCode ?? "?"}`;
  return (
    <div className="border-b border-rule/40 px-4 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-semibold">{c.script}</span>
        <Status tone={c.passed ? "go" : "stop"}>{word}</Status>
        <Mono className="text-mute">{line(c.command)}</Mono>
        <span className="text-xs text-mute">{seconds(c.ms)}</span>
      </div>
      {c.output ? <pre className="mt-1 max-h-80 overflow-auto rounded-sm bg-secondary p-2 font-mono text-xs whitespace-pre-wrap">{c.output}</pre> : null}
    </div>
  );
}

export function UpdateRunScreen() {
  const { id } = useParams();
  const runId = fmt.dec(id);
  const q = useCall<RunRow>("updates.run", { id: runId });
  const r = q.data;
  if (q.isLoading) {
    return (
      <Page title={runId} crumbs={crumbs}>
        <Loading what="Reading the run log" />
      </Page>
    );
  }
  if (q.error || !r) {
    return (
      <Page title={runId} crumbs={crumbs}>
        <Problem title="This run log could not be read" error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }
  const actions: ActionDef[] = [];
  if (r.command === "prepare" && r.state === "prepared" && r.passed && r.worktreeExists && r.projectPath && r.component) {
    actions.push({ label: "Publish", kind: "change", cmd: "updates.publish", args: { project: r.projectPath, component: r.component }, tone: "primary", refresh: ["updates", "deps"], subject: `${r.component} ${r.to ?? ""}` });
  }
  if (r.pullId) actions.push({ label: "Open the pull request", kind: "nav", to: pullTo(r.pullId) });
  const fields: FieldRow[] = [
    { field: "State", value: <Status tone={tone(r.tone) ?? "none"}>{r.stateLabel}</Status>, source: <Source value={r.logFile ?? r.file} className="font-mono text-xs" /> },
    { field: "Project", value: r.projectPath ? <Go to={`/dependencies/project/${fmt.enc(r.projectPath)}`}>{r.project}</Go> : r.project },
    { field: "Update", value: <span>{r.component} <Mono>{r.from ?? "?"}</Mono> to <Mono>{r.to ?? "?"}</Mono> {r.kind ? <KindTag kind={r.kind} breaking={r.breaking} /> : null}</span> },
    ...(r.branch ? [{ field: "Branch", value: <Mono>{r.branch}</Mono> }] : []),
    ...(r.worktree ? [{ field: "Worktree", value: r.worktreeExists ? <Source value={r.worktree} className="font-mono text-xs" /> : <span className="text-mute">{r.worktree} (removed)</span> }] : []),
    ...(r.commit ? [{ field: "Commit", value: <Mono>{r.commit.slice(0, 12)}</Mono> }] : []),
    { field: "Started", value: r.startedAt ? fmt.dateTime(r.startedAt) : "Not recorded" },
    ...(r.problem ? [{ field: "Problem", value: <span className="text-stop">{r.problem}</span> }] : []),
    ...(r.decision ? [{ field: "Auto-merge", value: `${r.decision.autoMerge ? "On" : "Off"}: ${r.decision.reason}` }] : []),
    ...(r.pullId ? [{ field: "Pull request", value: <Go to={pullTo(r.pullId)}>{r.pullId}</Go> }] : []),
  ];
  const checks = r.checks ?? [];
  return (
    <Page title={`${r.component ?? "Update"} ${r.to ?? ""} in ${r.project ?? "a project"}`} sub={r.command === "publish" ? "A publish: the branch pushed and its pull request opened." : "A prepare: the files copied into a worktree, the project's checks run there, and a local commit."} crumbs={crumbs} actions={actions}>
      <Section title="Run">
        <FieldTable rows={fields} />
      </Section>
      {r.command === "prepare" ? (
        <Section title="Checks" note={r.checksLabel}>
          {r.install ? (
            <div className="border-b border-rule/40 px-4 py-2 text-xs">
              Install: {r.install.ran ? <><Mono>{line(r.install.command)}</Mono> <Status tone={r.install.passed ? "go" : "stop"}>{r.install.passed ? "passed" : "failed"}</Status> {seconds(r.install.ms)}</> : <span className="text-mute">not run{r.install.reason ? `: ${r.install.reason}` : ""}</span>}
              {r.install.output && !r.install.passed ? <pre className="mt-1 max-h-60 overflow-auto rounded-sm bg-secondary p-2 font-mono whitespace-pre-wrap">{r.install.output}</pre> : null}
            </div>
          ) : null}
          {checks.length ? (
            checks.map((c) => <CheckBlock key={c.script} c={c} />)
          ) : (
            <Empty title="No checks ran" body="The project has no test, typecheck, lint, check or build script, so nothing checked this update here. Only the project's required checks on GitHub stand between it and a merge." />
          )}
        </Section>
      ) : null}
      {r.files?.length ? (
        <Section title="Files">
          <ul className="space-y-0.5 px-4 py-2 font-mono text-xs">
            {r.files.map((f) => (
              <li key={f.to}>
                {f.to} <span className="text-mute">from {f.from} · {f.status}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </Page>
  );
}
