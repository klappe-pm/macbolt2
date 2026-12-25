import {
  ActionButton, DataTable, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Source, Status, fmt, useCall,
  type ActionDef, type Column, type FieldRow,
} from "@/components/bolt";
import { KindTag, pullTo, runTo, tone } from "./shared";
import type { RunRow, UpdateRow, UpdatesPlan, UpdatesRuns, UpdatesStatus } from "./types";

/** The project's dependencies screen: where a row without a run leads. */
const projectDepsTo = (path: string) => `/dependencies/project/${fmt.enc(path)}`;

const updateColumns: Column<UpdateRow>[] = [
  { key: "project", header: "Project", value: (r) => r.project, cell: (r) => <Go to={projectDepsTo(r.projectPath)}>{r.project}</Go> },
  { key: "suggested", header: "Suggested", plain: true, value: (r) => r.suggested.label, cell: (r) => <ActionButton action={r.suggested} /> },
  { key: "component", header: "Component", value: (r) => r.component },
  { key: "from", header: "From", value: (r) => r.from, mono: true },
  { key: "to", header: "To", value: (r) => r.to, mono: true },
  { key: "kind", header: "Kind", value: (r) => r.kind, cell: (r) => <KindTag kind={r.kind} breaking={r.breaking} /> },
  {
    key: "checks",
    header: "Checks",
    value: (r) => r.checks,
    cell: (r) => (r.run ? <Go to={runTo(r.run)}><Status tone={r.checksTone}>{r.checks}</Status></Go> : <Status tone={r.checksTone}>{r.checks}</Status>),
  },
  { key: "files", header: "Files changed", align: "right", value: (r) => r.filesChanged },
  { key: "reason", header: "Why", value: (r) => r.reason, hideBlank: true },
];

const runColumns: Column<RunRow>[] = [
  { key: "startedAt", header: "Started", value: (r) => r.startedAt, cell: (r) => (r.startedAt ? <span title={fmt.dateTime(r.startedAt)}>{fmt.ago(r.startedAt)}</span> : null) },
  { key: "project", header: "Project", value: (r) => r.project },
  { key: "component", header: "Component", value: (r) => r.component },
  { key: "to", header: "To", value: (r) => r.to, mono: true },
  { key: "command", header: "Step", value: (r) => (r.command === "publish" ? "Publish" : "Prepare") },
  { key: "state", header: "State", value: (r) => r.stateLabel, cell: (r) => <Status tone={tone(r.tone) ?? "none"}>{r.stateLabel}</Status> },
  { key: "checks", header: "Checks", value: (r) => r.checksLabel, hideBlank: true },
  { key: "pull", header: "Pull request", plain: true, value: (r) => r.pullId, cell: (r) => (r.pullId ? <Go to={pullTo(r.pullId)}>{r.pullId}</Go> : null), hideBlank: true },
  { key: "problem", header: "Problem", value: (r) => r.problem, hideBlank: true },
];

function onOff(on: boolean) {
  return <Status tone={on ? "go" : "none"}>{on ? "On" : "Off"}</Status>;
}

function statusRows(s: UpdatesStatus): FieldRow[] {
  const auto: ActionDef = s.auto.installed
    ? { label: "Turn off", kind: "change", cmd: "updates.auto", args: { on: false }, refresh: ["updates"] }
    : { label: "Turn on", kind: "change", cmd: "updates.auto", args: { on: true }, tone: "primary", refresh: ["updates"], disabled: !s.available, reason: s.available ? undefined : (s.fix ?? undefined) };
  const publish: ActionDef = {
    label: s.publish ? "Turn off" : "Turn on",
    kind: "change",
    cmd: "settings.save",
    args: { patch: { componentUpdatesPublish: !s.publish } },
    refresh: ["updates", "settings"],
  };
  const last = s.lastRun;
  const gh = !s.gh.installed ? (
    <Status tone="warn">Not installed: brew install gh</Status>
  ) : !s.gh.signedIn ? (
    <Status tone="warn">Not signed in: gh auth login</Status>
  ) : (
    <Status tone="go">Signed in</Status>
  );
  return [
    {
      field: "Automatic runs",
      value: (
        <span>
          {onOff(s.auto.installed)}
          <span className="ml-2 text-xs text-mute">
            every {s.auto.intervalMinutes} minutes: fetch, prepare and check new updates{s.auto.installed && s.auto.loaded === false ? " · installed but not loaded by launchd" : ""}
          </span>
        </span>
      ),
      source: <Source value={s.auto.plist} className="font-mono text-xs" />,
      action: auto,
    },
    {
      field: "Publish automatically",
      value: (
        <span>
          {onOff(s.publish)}
          <span className="ml-2 text-xs text-mute">push passing branches and open pull requests; auto-merge only a patch or minor on a branch with required checks</span>
        </span>
      ),
      source: "settings.json · componentUpdatesPublish",
      action: publish,
    },
    {
      field: "Last run",
      value: last?.at ? (
        <span>
          <span title={fmt.dateTime(last.at)}>{fmt.ago(last.at)}</span>{" "}
          <Status tone={last.ok ? "go" : "stop"}>{last.ok ? "Finished" : `Exit code ${last.exitCode ?? "?"}`}</Status>
          {last.problem ? <span className="ml-2 font-mono text-xs text-mute">{last.problem}</span> : null}
        </span>
      ) : (
        "Not run yet"
      ),
      source: last ? <Source value={last.file} className="font-mono text-xs" /> : s.stateDir,
    },
    {
      field: "Command line",
      value: s.available ? (
        <span>
          <Mono>{s.cli}</Mono>
          {s.viaNote ? <span className="ml-2 text-xs text-warn">{s.viaNote}</span> : null}
        </span>
      ) : (
        <Status tone="stop">{s.reason}</Status>
      ),
      source: s.checkout ?? "updates.status",
    },
    { field: "GitHub (gh)", value: gh, source: "gh auth status" },
  ];
}

export function UpdatesScreen() {
  const status = useCall<UpdatesStatus>("updates.status");
  const plan = useCall<UpdatesPlan>("updates.plan");
  const runs = useCall<UpdatesRuns>("updates.runs");
  const s = status.data;
  const p = plan.data;

  return (
    <Page title="Component updates" sub="New versions of shared components, carried to each project that uses them: prepared and checked in a worktree beside the project, then published as a pull request.">
      <Section title="Status">
        {status.isLoading ? (
          <Loading what="Reading the update settings" />
        ) : status.error || !s ? (
          <Problem title="The update status could not be read" error={status.error} retry={() => status.refetch()} />
        ) : (
          <>
            {!s.available ? <Problem title={s.reason ?? "component-updates is not installed"} error={s.fix ?? undefined} /> : null}
            <FieldTable rows={statusRows(s)} />
          </>
        )}
      </Section>

      <Section title="Pending updates" note={p?.summary ? `${p.updates?.length ?? 0} behind · ${p.summary.current ?? 0} current${p.readAt ? ` · read ${fmt.ago(p.readAt)}` : ""}` : undefined}>
        {plan.isLoading ? (
          <Loading what="Comparing each project's copies with shared-components" />
        ) : plan.error || !p ? (
          <Problem title="The plan could not be read" error={plan.error} retry={() => plan.refetch()} />
        ) : !p.available ? (
          <Empty title={p.reason ?? "component-updates is not installed"} body={p.fix} />
        ) : (
          <>
            <DataTable<UpdateRow>
              id="updates"
              rows={p.updates ?? []}
              columns={updateColumns}
              rowKey={(r) => r.id}
              rowTo={(r) => (r.run ? runTo(r.run) : projectDepsTo(r.projectPath))}
              projectOf={(r) => r.projectPath}
              tone={(r) => (r.kind === "major" ? "warn" : undefined)}
              empty={{ title: "Every project has the newest shared components", body: "Nothing is behind. A new release shows up here the next time the plan is read." }}
            />
            {(p.problems ?? []).length ? (
              <ul className="space-y-0.5 px-4 py-2 text-xs text-mute">
                {(p.problems ?? []).map((x) => (
                  <li key={x.project}>
                    {x.project}: {x.problem}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="max-w-[75ch] px-4 py-2 text-xs text-mute">
              Prepare makes a worktree beside the project on an sc-update/ branch, copies the new files in, runs the install and the project&apos;s checks, and commits there; nothing is pushed. Publish pushes the branch and opens a pull request. A major release waits for your approval.
            </p>
          </>
        )}
      </Section>

      <Section title="Runs" note={runs.data ? `${runs.data.runs.length} · ${runs.data.stateDir}` : undefined}>
        {runs.isLoading ? (
          <Loading what="Reading the run logs" />
        ) : runs.error || !runs.data ? (
          <Problem title="The run logs could not be read" error={runs.error} retry={() => runs.refetch()} />
        ) : (
          <DataTable<RunRow>
            id="update-runs"
            rows={runs.data.runs}
            columns={runColumns}
            rowKey={(r) => r.id}
            rowTo={(r) => runTo(r.id)}
            projectOf={(r) => r.projectPath}
            tone={(r) => tone(r.tone)}
            empty={{ title: "Nothing has been prepared yet", body: "Each prepare and publish leaves a log here, with the output of every check it ran." }}
          />
        )}
      </Section>
    </Page>
  );
}
