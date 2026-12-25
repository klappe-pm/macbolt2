import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ActionButton, Bars, DataTable, Empty, FieldTable, Loading, Mono, Page, Problem, Section, fmt, useCall, type Column,
} from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { filled } from "../filled";
import { ProjectCell, StatusCell, TABS, everyDay, sessionPath, shortModel, statusTone, statusWord, suggestedAction } from "./shared";
import type { SessionList, SessionRow } from "./types";

const RANGES = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 0, label: "All" },
];

const columns: Column<SessionRow>[] = [
  { key: "title", header: "Session", value: (s) => s.title },
  { key: "suggested", header: "Suggested", plain: true, cell: (s) => <ActionButton action={suggestedAction(s)} /> },
  { key: "project", header: "Project", value: (s) => s.projectName, cell: (s) => <ProjectCell path={s.project} name={s.projectName} known={s.projectKnown} /> },
  { key: "runtime", header: "Runtime", value: (s) => s.runtime },
  { key: "status", header: "Status", value: (s) => statusWord(s), cell: (s) => <StatusCell session={s} /> },
  { key: "lastActive", header: "Last active", value: (s) => s.lastActive, cell: (s) => fmt.ago(s.lastActive) },
  { key: "started", header: "Started", value: (s) => s.started, cell: (s) => fmt.dateTime(s.started) },
  { key: "length", header: "Length", value: (s) => s.durationSecs, cell: (s) => fmt.duration(s.durationSecs), align: "right" },
  { key: "turns", header: "Turns", value: (s) => s.turns, align: "right" },
  { key: "model", header: "Model", value: (s) => s.model, cell: (s) => (s.model ? <Mono>{shortModel(s.model)}</Mono> : null) },
  { key: "tokensIn", header: "In", value: (s) => s.tokensIn, cell: (s) => fmt.count(s.tokensIn), align: "right" },
  { key: "tokensOut", header: "Out", value: (s) => s.tokensOut, cell: (s) => fmt.count(s.tokensOut), align: "right" },
  { key: "branch", header: "Branch", value: (s) => s.branch, mono: true },
  { key: "tools", header: "Tool calls", value: (s) => s.toolCalls, align: "right" },
  { key: "files", header: "Files", value: (s) => s.filesTouched, align: "right" },
  { key: "agents", header: "Agents", value: (s) => s.subagents, align: "right" },
];

export function SessionsScreen() {
  const [days, setDays] = useState(30);
  const navigate = useNavigate();
  const q = useCall<SessionList>("sessions.list", { days }, { refetchInterval: 60_000 });
  const data = q.data;
  const counts = data?.counts;

  const note = useMemo(() => {
    if (!data || data.available === false || !counts) return undefined;
    const parts = [`${data.sessions.length} shown`];
    if (counts.waiting) parts.push(`${counts.waiting} waiting for you`);
    if (counts.running) parts.push(`${counts.running} running`);
    if (counts.older) parts.push(`${counts.older} older`);
    return parts.join(" · ");
  }, [data, counts]);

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
          <span className="flex items-center gap-2">
            {note}
            <span className="inline-flex" role="group" aria-label="How far back">
              {RANGES.map((r) => (
                <Button
                  key={r.days}
                  size="xs"
                  variant="ghost"
                  aria-pressed={days === r.days}
                  className={cn("rounded-none px-1.5", days === r.days && "bg-rule text-background hover:bg-rule hover:text-background")}
                  onClick={() => setDays(r.days)}
                >
                  {r.label}
                </Button>
              ))}
            </span>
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
            rows={data?.sessions ?? []}
            columns={filled(data?.sessions ?? [], columns)}
            rowKey={(s) => s.id}
            rowTo={(s) => sessionPath(s.id)}
            tone={(s) => statusTone(s.status)}
            projectOf={(s) => s.project}
            searchable
            empty={{
              title: days ? `No sessions in the last ${days} days` : "No sessions yet",
              body: counts?.older ? `${counts.older} older sessions are on this Mac. Choose “All” above to see them.` : "Start one in a project and it shows up here.",
              action: { label: "Start from a setup", kind: "nav", to: "/setups" },
            }}
          />
        )}
      </Section>

      {data && data.available !== false && data.byDay.length > 0 ? (
        <Section title="Sessions started by day" note="Click a day to see what was typed that day">
          <Bars
            data={everyDay(data.byDay, { claude: 0, codex: 0 })}
            series={[
              { key: "claude", label: "Claude Code" },
              { key: "codex", label: "Codex" },
            ]}
            height={150}
            onPick={(row) => navigate(`/prompts?day=${String(row.day)}`)}
          />
        </Section>
      ) : null}

      {data?.sources ? (
        <Section title="Where this comes from">
          <FieldTable
            rows={[
              ...data.sources.map((s) => ({
                field: s.runtime,
                value: s.installed ? `${s.transcripts} transcripts` : `${s.transcripts} transcripts, not installed now`,
                source: s.folder,
              })),
              ...(counts?.imported
                ? [{ field: "Codex copies", value: `${counts.imported} left out: Codex imported them from Claude Code sessions listed above`, source: "~/.codex/external_agent_session_imports.json" }]
                : []),
              ...(data.index
                ? [{ field: "Index", value: data.index.tooLarge ? `${data.index.tooLarge} transcripts were too large to read` : "Up to date", source: data.index.file }]
                : []),
            ]}
          />
        </Section>
      ) : null}
    </Page>
  );
}
