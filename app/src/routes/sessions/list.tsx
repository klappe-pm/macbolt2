import { useMemo } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ActionButton, Bars, DataTable, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Tag, fmt, useCall, type Column, type FieldRow } from "@/components/bolt";
import { filled } from "../filled";
import {
  Chips, ProjectCell, StatusCell, TABS, everyDay, localDay, needsAnswer, openInEditor, revealInFinder, sessionPath, setupPath, shortModel, statusTone, statusWord, suggestedAction, withParams,
} from "./shared";
import type { SessionList, SessionRow } from "./types";

const RANGES = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "0", label: "All" },
];

/** What the status chips narrow the list to. "answer" is the sessions that asked something or wait for an approval. */
type StatusFilter = "" | "answer" | "waiting" | "running";

const columns: Column<SessionRow>[] = [
  { key: "title", header: "Session", value: (s) => s.title },
  { key: "suggested", header: "Suggested", plain: true, cell: (s) => <ActionButton action={{ ...suggestedAction(s), subject: s.title }} /> },
  { key: "project", header: "Project", value: (s) => s.projectName, cell: (s) => <ProjectCell path={s.project} name={s.projectName} known={s.projectKnown} /> },
  { key: "runtime", header: "Runtime", value: (s) => s.runtime },
  { key: "status", header: "Status", value: (s) => statusWord(s), cell: (s) => <StatusCell session={s} /> },
  { key: "lastActive", header: "Last active", value: (s) => s.lastActive, cell: (s) => fmt.ago(s.lastActive) },
  { key: "started", header: "Started", value: (s) => s.started, cell: (s) => fmt.dateTime(s.started) },
  { key: "length", header: "Length", value: (s) => s.durationSecs, cell: (s) => fmt.duration(s.durationSecs), align: "right" },
  { key: "turns", header: "Prompts", value: (s) => s.turns, align: "right" },
  { key: "model", header: "Model", value: (s) => s.model, cell: (s) => (s.model ? <Mono>{shortModel(s.model)}</Mono> : null) },
  { key: "tokensIn", header: "In", value: (s) => s.tokensIn, cell: (s) => fmt.count(s.tokensIn), align: "right" },
  { key: "tokensOut", header: "Out", value: (s) => s.tokensOut, cell: (s) => fmt.count(s.tokensOut), align: "right" },
  { key: "branch", header: "Branch", value: (s) => s.branch, mono: true },
  { key: "tools", header: "Tool calls", value: (s) => s.toolCalls, align: "right" },
  { key: "files", header: "Files", value: (s) => s.filesTouched, align: "right" },
  { key: "agents", header: "Agents", value: (s) => s.subagents, align: "right" },
  { key: "setup", header: "Setup", value: (s) => s.setup ?? null, cell: (s) => (s.setup ? <Go to={setupPath(s.setup)}>{s.setup}</Go> : null) },
];

/** The sessions the address narrows the list to. The range (`days`) is asked of the core; the rest is sifted here. */
export function narrowSessions(rows: SessionRow[], f: { status: StatusFilter; day: string; setup: string; project?: string; runtime?: string }): SessionRow[] {
  return rows.filter((s) => {
    // A transcript folder's row (sessions.sources) sends ?runtime=Claude Code or Codex.
    if (f.runtime && s.runtime !== f.runtime) return false;
    // A project screen's "Sessions here" link sends ?project=<full path>.
    if (f.project && s.project !== f.project) return false;
    if (f.status === "running" && s.status !== "running") return false;
    if (f.status === "waiting" && s.status !== "waiting") return false;
    if (f.status === "answer" && !(s.status === "waiting" && (s.waitingFor === "question" || s.waitingFor === "permission"))) return false;
    if (f.day && localDay(s.started) !== f.day) return false;
    if (f.setup && s.setup !== f.setup) return false;
    return true;
  });
}

export function SessionsScreen() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  // Every filter lives in the address, so a narrowed list can be linked and Back restores it.
  // Only the offered ranges are sent to the core; anything else in the address falls back to 30 days.
  const daysParam = params.get("days");
  const days = RANGES.some((r) => r.value === daysParam) ? Number(daysParam) : 30;
  /** The list with only the range kept: where "show every session" and an empty filter lead. */
  const wide = days === 30 ? "/sessions" : `/sessions?days=${days}`;
  const status = (["answer", "waiting", "running"].includes(params.get("status") ?? "") ? params.get("status") : "") as StatusFilter;
  const day = params.get("day") ?? "";
  const setup = params.get("setup") ?? "";
  const project = params.get("project") ?? "";
  const runtime = params.get("runtime") ?? "";
  const put = (changes: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v === "" || (k === "days" && v === "30")) p.delete(k);
      else p.set(k, v);
    }
    setParams(p);
  };

  const q = useCall<SessionList>("sessions.list", { days }, { refetchInterval: 60_000 });
  const data = q.data;
  const counts = data?.counts;
  const all = useMemo(() => data?.sessions ?? [], [data]);
  const rows = useMemo(() => narrowSessions(all, { status, day, setup, project, runtime }), [all, status, day, setup, project, runtime]);
  // The chips count the list they filter: the sessions left after the day and setup are applied.
  const scope = useMemo(() => narrowSessions(all, { status: "", day, setup, project, runtime }), [all, day, setup, project, runtime]);
  const answers = scope.filter(needsAnswer).length;
  const waitingAll = scope.filter((s) => s.status === "waiting").length;
  const runningAll = scope.filter((s) => s.status === "running").length;

  const statusChips =
    data && data.available !== false
      ? [
          { value: "" as StatusFilter, label: "All", count: scope.length },
          ...(answers ? [{ value: "answer" as StatusFilter, label: answers === 1 ? "Needs an answer" : "Need an answer", count: answers }] : []),
          ...(waitingAll > answers ? [{ value: "waiting" as StatusFilter, label: "Waiting", count: waitingAll }] : []),
          ...(runningAll ? [{ value: "running" as StatusFilter, label: "Running", count: runningAll }] : []),
        ]
      : [];

  const sources: FieldRow[] = data?.sources
    ? [
        ...data.sources.flatMap((s) => [
          {
            key: s.runtime,
            field: s.runtime,
            value: `${s.transcripts} transcripts`,
            source: <Mono>{s.folder}</Mono>,
            // Missing is a state: the button says why it cannot show the folder.
            action: { ...revealInFinder(s.folder, "Show folder"), disabled: s.exists === false, reason: s.exists === false ? `${s.folder} is not on this Mac.` : undefined },
          },
          ...(s.installed
            ? []
            : [{ key: `${s.runtime} installed`, field: s.runtime, value: <Tag tone="warn">Not installed now</Tag>, source: `the ${s.runtime === "Codex" ? "codex" : "claude"} program was not found on this Mac` }]),
        ]),
        ...(counts?.imported
          ? [
              {
                field: "Codex copies",
                value: `${counts.imported} left out: Codex imported them from Claude Code sessions listed above`,
                source: "~/.codex/external_agent_session_imports.json",
                action: openInEditor("~/.codex/external_agent_session_imports.json", undefined, "Open list"),
              },
            ]
          : []),
        ...(data.index
          ? [
              {
                field: "Index",
                value: data.index.tooLarge ? `${data.index.tooLarge} transcripts were too large to read` : data.index.exists === false ? "Not written yet" : "Up to date",
                source: data.index.exists === false ? <Mono>{data.index.file}</Mono> : data.index.file,
                action: { ...openInEditor(data.index.file, undefined, "Open index"), disabled: data.index.exists === false, reason: data.index.exists === false ? "The index is written once the transcripts have been read." : undefined },
              },
            ]
          : []),
      ]
    : [];

  return (
    <Page
      title="Sessions"
      sub="Every agent session on this Mac. Answer the ones waiting for you, resume one, or read back what it did."
      tabs={TABS}
      actions={[
        { label: "New session", kind: "launch", cmd: "sessions.new", tone: "primary", refresh: ["sessions"] },
        { label: "Start from a setup", kind: "nav", to: "/setups" },
      ]}
    >
      <Section
        title="Sessions"
        note={
          <span className="flex flex-wrap items-center gap-2">
            {data && data.available !== false ? (
              <span>
                {rows.length} shown
                {day ? ` · started ${fmt.day(day)}` : ""}
                {setup ? (
                  <>
                    {" · started from "}
                    <Go to={setupPath(setup)}>{setup}</Go>
                  </>
                ) : null}
                {project ? ` · in ${project.split("/").pop()}` : ""}
                {runtime ? ` · ${runtime} only` : ""}
                {day || setup || project || runtime ? (
                  <>
                    {" · "}
                    <Link className="underline" to={wide}>
                      show every session
                    </Link>
                  </>
                ) : null}
                {counts?.older ? (
                  <>
                    {" · "}
                    <Link className="underline" to={withParams("/sessions", params, { days: "0" })}>
                      {counts.older} older
                    </Link>
                  </>
                ) : null}
              </span>
            ) : null}
            {statusChips.length > 1 ? <Chips label="Status" value={status} options={statusChips} onChange={(v) => put({ status: v })} /> : null}
            <Chips label="How far back" value={String(days)} options={RANGES} onChange={(v) => put({ days: v })} />
          </span>
        }
      >
        {q.isLoading ? (
          <Loading what="Reading session transcripts" />
        ) : q.error ? (
          <Problem error={q.error} retry={() => q.refetch()} />
        ) : data?.available === false ? (
          <Empty title={data.reason ?? "No sessions were found"} body={data.fix} />
        ) : (
          <DataTable
            id="sessions"
            rows={rows}
            columns={filled(rows, columns)}
            rowKey={(s) => s.id}
            rowTo={(s) => sessionPath(s.id)}
            tone={(s) => statusTone(s)}
            projectOf={(s) => s.project}
            searchable
            empty={
              setup
                ? {
                    title: "No session is traced to this setup",
                    body: "MacBolt traces a session to its setup when it starts one from now on. Sessions started earlier, or outside MacBolt, are not found this way.",
                    action: { label: "Show every session", kind: "nav", to: "/sessions" },
                  }
                : status || day || runtime
                  ? {
                      title: "No session matches",
                      body: day ? `None started ${fmt.day(day)} with this status.` : runtime && !status ? `No ${runtime} session in this range.` : "None has this status in this range.",
                      action: { label: "Show every session", kind: "nav", to: wide },
                    }
                  : {
                    title: days ? `No sessions in the last ${days} days` : "No sessions yet",
                    body: counts?.older ? `${counts.older} older sessions are on this Mac. Choose “All” above to see them.` : "Start one in a project and it shows up here.",
                    action: counts?.older ? { label: "Show all", kind: "nav", to: "/sessions?days=0" } : { label: "Start from a setup", kind: "nav", to: "/setups" },
                  }
            }
          />
        )}
      </Section>

      {data && data.available !== false && data.byDay.length > 0 ? (
        <Section
          title="Sessions started by day"
          note={
            <span className="flex flex-wrap items-center gap-2">
              <span>
                Click a day to see the sessions started that day
                {counts?.startedBefore
                  ? ` · ${counts.startedBefore} in the list started before this range, so ${counts.startedBefore === 1 ? "it is" : "they are"} in no bar`
                  : ""}
              </span>
              {day ? <Go to={`/prompts?day=${day}`}>Prompts typed {fmt.day(day)}</Go> : null}
            </span>
          }
        >
          <Bars
            data={everyDay(data.byDay, { claude: 0, codex: 0 })}
            series={[
              { key: "claude", label: "Claude Code" },
              { key: "codex", label: "Codex" },
            ]}
            height={150}
            onPick={(row) => {
              const p = new URLSearchParams(params);
              p.set("day", String(row.day));
              navigate(`/sessions?${p.toString()}`);
            }}
          />
        </Section>
      ) : null}

      {sources.length ? (
        <Section title="Where this comes from">
          <FieldTable rows={sources} />
        </Section>
      ) : null}
    </Page>
  );
}
