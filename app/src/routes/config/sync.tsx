import { useState } from "react";
import { ActionButton, DataTable, Empty, FieldTable, Flow, Go, Mono, Page, Tag, useCall, useRunAction, fmt, type ActionDef, type Column } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Gate, Section, hasFileRecord, openFile, openable, useFilter, useHashScroll, useSummary } from "./shared";
import type { SyncPreview, SyncRun, SyncTarget } from "./types";

const KIND: Record<SyncTarget["kind"], string> = { runtime: "Runtime", project: "Project", permissions: "Permissions" };

const columns: Column<SyncTarget>[] = [
  { key: "name", header: "Target", value: (t) => t.name },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    cell: (t) =>
      t.kind === "project" ? (
        <ActionButton action={{ label: "Sync this project", kind: "change", cmd: "config.syncProject", args: { project: t.name }, refresh: ["config", "drift"] }} />
      ) : (
        <span className="text-xs text-mute">Part of Run sync</span>
      ),
  },
  { key: "kind", header: "Kind", value: (t) => KIND[t.kind] },
  { key: "changes", header: "Changes", value: (t) => t.changes, align: "right" },
  { key: "summary", header: "What", value: (t) => t.summary },
  { key: "path", header: "Folder", value: (t) => t.path, mono: true },
];

/** The first path in an engine line (`~/...` or `/...`), so the line can open the file it names. */
export function pathIn(line: string): string | null {
  const m = line.match(/(?:^|\s)((?:~|\/)[^\s:,;'"]+)/);
  return m ? m[1] : null;
}

/** A row of engine output: the line, and a button that opens the file it names when the core can open it. */
function EngineLines({ id, lines, header, onlyPaths, root }: { id: string; lines: string[]; header: string; onlyPaths?: boolean; root?: string | null }) {
  return (
    <DataTable id={id}
      rows={lines.map((line, i) => ({ id: `${i}`, line, path: pathIn(line) }))}
      columns={[
        { key: "line", header, value: (l) => l.line, mono: true },
        {
          key: "open",
          header: "File",
          plain: true,
          cell: (l) => (openable(l.path, root) ? <ActionButton action={openFile(l.path!)} /> : l.path ? <span className="text-xs text-mute">Open it in its project</span> : onlyPaths ? null : <span className="text-xs text-mute">No file named</span>),
        },
      ]}
      rowKey={(l) => l.id}
      searchable={lines.length > 12}
    />
  );
}

const VERIFY_TONE: Record<string, "go" | "warn" | "stop"> = { verified: "go", drift: "stop", incomplete: "warn", pending: "warn" };

/** `/config/sync`: what a sync would change (read only), then the button that runs it, then what the last run did. */
export function SyncScreen() {
  const summary = useSummary();
  const q = useCall<SyncPreview>("config.syncPreview", {}, { staleTime: 60_000, refetchOnWindowFocus: false });
  const [picked, setPicked] = useFilter("target");
  const [last, setLast] = useState<{ at: string; result: SyncRun } | null>(null);
  const runAction = useRunAction();
  const p = q.data;
  // The banner's "not committed" link lands on that section once the summary has drawn it.
  useHashScroll(summary.data);
  const run: ActionDef = {
    label: "Run sync",
    kind: "change",
    cmd: "config.syncRun",
    args: p?.fingerprint ? { fingerprint: p.fingerprint } : {},
    tone: "stop",
    refresh: ["config", "drift"],
    disabled: !p?.available || !p?.canRun,
    reason: p?.blockedReason ?? p?.fix ?? (p ? undefined : q.error ? "The preview failed" : "Wait for the preview"),
  };
  const runSync = async () => {
    const result = (await runAction(run)) as SyncRun | undefined;
    if (result && (result.done || result.ok === false)) setLast({ at: new Date().toISOString(), result });
  };
  const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "smooth" });
  const uncommitted = summary.data?.uncommittedFiles ?? [];
  return (
    <Page
      title="Preview sync"
      sub="What a sync would write into each runtime and project. Nothing is changed by looking."
      crumbs={[{ to: "/config", label: "Configuration" }]}
      actions={[{ label: "Drift", kind: "nav", to: "/drift" }]}
    >
      <Section
        title="Edit, preview, run"
        note={
          <>
            {summary.data?.branch ? <span>source on {summary.data.branch}</span> : null}
            <Button size="xs" disabled={run.disabled} className="border border-stop bg-stop font-semibold text-stop-on hover:bg-stop/85" title={run.disabled ? run.reason : undefined} onClick={() => void runSync()}>
              Run sync
            </Button>
            {run.disabled && run.reason ? <span className="text-xs text-mute">{run.reason}</span> : null}
          </>
        }
      >
        <Flow
          height={110}
          onPick={(id) => scrollTo({ edit: "uncommitted", preview: "targets", run: "last-run", loaded: "targets" }[id] ?? "targets")}
          nodes={[
            { id: "edit", label: "Edit the source", detail: summary.data ? `${summary.data.uncommitted} files not committed` : "switches and files", tone: summary.data?.uncommitted ? "warn" : "none" },
            { id: "preview", label: "Preview sync", detail: p?.available ? `${p.changes} changes in ${p.targets.length} targets` : q.error ? "failed, see below" : "reading", tone: "act" },
            { id: "run", label: "Run sync", detail: p?.available ? (p.canRun ? "ready" : "refused until fixed") : "", tone: p?.available ? (p.canRun ? "go" : "stop") : "none" },
            { id: "loaded", label: "Runtimes and projects", detail: summary.data ? `${summary.data.checkouts} checkouts on this Mac` : "" },
          ]}
          edges={[{ from: "edit", to: "preview" }, { from: "preview", to: "run" }, { from: "run", to: "loaded" }]}
        />
      </Section>
      {uncommitted.length ? (
        <Section title={`${uncommitted.length} edited source ${uncommitted.length === 1 ? "file" : "files"} not committed`} note={summary.data?.branch ? `on ${summary.data.branch}; a sync delivers them whether or not they are committed` : undefined}>
          <div id="uncommitted" />
          <DataTable id="sync.uncommitted"
            rows={uncommitted}
            columns={[
              { key: "path", header: "File", value: (f) => f.path, cell: (f) => (hasFileRecord(f.path) ? <Go to={`/config/item/file/${fmt.enc(f.path)}`}><Mono>{f.path}</Mono></Go> : <Mono>{f.path}</Mono>) },
              { key: "status", header: "Git status", value: (f) => f.status, mono: true },
            ]}
            rowKey={(f) => f.path}
            rowTo={(f) => (hasFileRecord(f.path) ? `/config/item/file/${fmt.enc(f.path)}` : undefined)}
            searchable={false}
          />
        </Section>
      ) : null}
      {last ? (
        <Section title="Last run" note={fmt.ago(last.at)}>
          <div id="last-run" />
          <FieldTable
            rows={[
              { field: "Result", value: <Tag tone={last.result.ok ? "go" : "stop"}>{last.result.ok ? "Synced and verified" : (last.result.message ?? "Did not run")}</Tag>, source: "config.syncRun" },
              ...(last.result.verification
                ? [
                    { field: "Verification", value: <Tag tone={VERIFY_TONE[last.result.verification.state] ?? "warn"}>{last.result.verification.state}</Tag>, source: "stratarc sync --verify" },
                    { field: "Verified", value: String(last.result.verification.verified ?? "Not reported"), source: "stratarc sync --verify" },
                    { field: "Still drifted", value: String(last.result.verification.drift ?? "Not reported"), source: "stratarc sync --verify", action: (last.result.verification.drift ?? 0) > 0 ? ({ label: "Open Drift", kind: "nav", to: "/drift" } as ActionDef) : undefined },
                    { field: "Skipped", value: String(last.result.verification.skipped ?? "Not reported"), source: "stratarc sync --verify" },
                    { field: "Reason", value: last.result.verification.reason || "None given", source: "stratarc sync --verify" },
                  ]
                : [{ field: "Message", value: last.result.message ?? "No message", source: "config.syncRun" }]),
            ]}
          />
        </Section>
      ) : null}
      <Gate q={q} what="Asking the sync engine what would change (about ten seconds)">
        {(data) => {
          const current = data.targets.find((t) => t.id === picked) ?? null;
          return (
            <>
              {data.blockedReason ? (
                <div className="flex flex-wrap items-center gap-3 border-b border-hair bg-stop-soft/70 px-4 py-1.5" role="alert">
                  <Tag tone="stop">Sync refused</Tag>
                  <span className="min-w-0 flex-1">{data.blockedReason}</span>
                  {data.collisionLines.length ? (
                    <Button size="xs" variant="outline" onClick={() => scrollTo("collisions")}>
                      Show collisions
                    </Button>
                  ) : null}
                  <ActionButton action={{ label: "Open Drift", kind: "nav", to: "/drift" }} />
                </div>
              ) : null}
              <Section
                title="This preview"
                note={
                  <Button size="xs" variant="outline" disabled={q.isFetching} onClick={() => void q.refetch()}>
                    {q.isFetching ? "Reading" : "Preview again"}
                  </Button>
                }
              >
                <FieldTable
                  rows={[
                    { field: "Would change", value: `${data.changes} files in ${data.targets.length} targets`, source: <Mono>{data.command}</Mono> },
                    { field: "Run sync would run", value: <Mono>{data.runCommand}</Mono>, source: data.cwd, action: run },
                    ...(data.lockedProjects ? [{ field: "Not compared", value: `${data.lockedProjects} projects, because the source is locked`, source: <Mono>{data.command}</Mono> }] : []),
                    { field: "Collisions", value: data.collisions ? `${data.collisions} project files kept instead of overwritten` : "None", source: <Mono>{data.command}</Mono> },
                    { field: "Hidden details", value: data.omittedActions ? `${data.omittedActions} planned actions carry values MacBolt does not show` : "None", source: <Mono>{data.command}</Mono> },
                    { field: "Read", value: `${fmt.ago(data.generatedAt)}, took ${data.seconds}s`, source: "config.syncPreview" },
                  ]}
                />
              </Section>
              <Section title={`${data.targets.length} targets would change`} note="a target lists its files below">
                <div id="targets" />
                <DataTable id="sync.targets"
                  rows={data.targets}
                  columns={columns}
                  rowKey={(t) => t.id}
                  onRowClick={(t) => setPicked(t.id)}
                  tone={(t) => (t.id === picked ? "act" : undefined)}
                  initialSort={{ key: "changes", desc: true }}
                  empty={{ title: "Nothing would change", body: "Every runtime and project already matches the source." }}
                />
              </Section>
              {current ? (
                <Section
                  title={`${current.name}: ${current.changes} changes`}
                  note={current.linesTruncated ? `first ${current.lines.length} of ${current.changes} shown; the rest are in the engine's own output (${data.command})` : undefined}
                >
                  <DataTable id="sync.targetSteps"
                    rows={current.lines.map((line, i) => ({ id: `${i}`, verb: line.split(" ")[0], rest: line.split(" ").slice(1).join(" "), path: pathIn(line) }))}
                    columns={[
                      { key: "verb", header: "Step", value: (l) => l.verb },
                      { key: "rest", header: "File", value: (l) => l.rest, mono: true },
                      { key: "open", header: "Open", plain: true, cell: (l) => (openable(l.path, summary.data?.sourceRoot) ? <ActionButton action={openFile(l.path!, "Open as it is now")} /> : null) },
                    ]}
                    rowKey={(l) => l.id}
                    searchable={current.lines.length > 12}
                  />
                </Section>
              ) : null}
              {data.collisionLines.length ? (
                <Section
                  title={data.collisionLinesTruncated || data.collisionLines.length < data.collisions ? `First ${data.collisionLines.length} of ${data.collisions} collisions` : `${data.collisions} collisions`}
                  note="a project file with the same name as one the source delivers; sorted by file"
                >
                  <div id="collisions" />
                  <EngineLines id="sync.collisions" lines={data.collisionLines} header="Engine note" root={summary.data?.sourceRoot} />
                </Section>
              ) : null}
              <Section title={`${data.notes.length} notes from the engine`}>
                {data.notes.length ? <EngineLines id="sync.notes" lines={data.notes} header="Note" onlyPaths root={summary.data?.sourceRoot} /> : <Empty title="No notes" />}
              </Section>
            </>
          );
        }}
      </Gate>
    </Page>
  );
}
