import { useState } from "react";
import { ActionButton, DataTable, Empty, FieldTable, Flow, Mono, Page, Tag, useCall, fmt, type ActionDef, type Column } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Gate, Section, useSummary } from "./shared";
import type { SyncPreview, SyncTarget } from "./types";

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

/** `/config/sync`: what a sync would change (read only), then the button that runs it. */
export function SyncScreen() {
  const summary = useSummary();
  const q = useCall<SyncPreview>("config.syncPreview", {}, { staleTime: 60_000, refetchOnWindowFocus: false });
  const [picked, setPicked] = useState<string | null>(null);
  const p = q.data;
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
  return (
    <Page
      title="Preview sync"
      sub="What a sync would write into each runtime and project. Nothing is changed by looking."
      crumbs={[{ to: "/config", label: "Configuration" }]}
      actions={[run, { label: "Drift", kind: "nav", to: "/drift" }]}
    >
      <Section title="Edit, preview, run" note={summary.data?.branch ? `source on ${summary.data.branch}` : undefined}>
        <Flow
          height={110}
          nodes={[
            { id: "edit", label: "Edit the source", detail: summary.data ? `${summary.data.uncommitted} files not committed` : "switches and files", tone: summary.data?.uncommitted ? "warn" : "none" },
            { id: "preview", label: "Preview sync", detail: p?.available ? `${p.changes} changes in ${p.targets.length} targets` : q.error ? "failed, see below" : "reading", tone: "act" },
            { id: "run", label: "Run sync", detail: p?.available ? (p.canRun ? "ready" : "refused until fixed") : "", tone: p?.available ? (p.canRun ? "go" : "stop") : "none" },
            { id: "loaded", label: "Runtimes and projects", detail: summary.data ? `${summary.data.checkouts} checkouts on this Mac` : "" },
          ]}
          edges={[{ from: "edit", to: "preview" }, { from: "preview", to: "run" }, { from: "run", to: "loaded" }]}
        />
      </Section>
      <Gate q={q} what="Asking the sync engine what would change (about ten seconds)">
        {(data) => {
          const current = data.targets.find((t) => t.id === picked) ?? null;
          return (
            <>
              {data.blockedReason ? (
                <div className="flex flex-wrap items-center gap-3 border-b border-hair bg-stop-soft/70 px-4 py-1.5" role="alert">
                  <Tag tone="stop">Sync refused</Tag>
                  <span className="min-w-0 flex-1">{data.blockedReason}</span>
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
                    ...(data.lockedProjects ? [{ field: "Not compared", value: `${data.lockedProjects} projects, because the source is locked` }] : []),
                    { field: "Collisions", value: data.collisions ? `${data.collisions} project files kept instead of overwritten` : "None" },
                    { field: "Hidden details", value: data.omittedActions ? `${data.omittedActions} planned actions carry values MacBolt does not show` : "None" },
                    { field: "Read", value: `${fmt.ago(data.generatedAt)}, took ${data.seconds}s` },
                  ]}
                />
              </Section>
              <Section title={`${data.targets.length} targets would change`} note="click a target to list its files">
                <DataTable
                  rows={data.targets}
                  columns={columns}
                  rowKey={(t) => t.id}
                  onRowClick={(t) => setPicked(t.id === picked ? null : t.id)}
                  tone={(t) => (t.id === picked ? "act" : undefined)}
                  initialSort={{ key: "changes", desc: true }}
                  empty={{ title: "Nothing would change", body: "Every runtime and project already matches the source." }}
                />
              </Section>
              {current ? (
                <Section title={`${current.name}: ${current.changes} changes`} note={current.linesTruncated ? `first ${current.lines.length} shown` : undefined}>
                  <DataTable rows={current.lines.map((line, i) => ({ id: `${i}`, verb: line.split(" ")[0], rest: line.split(" ").slice(1).join(" ") }))} columns={[{ key: "verb", header: "Step", value: (l) => l.verb }, { key: "rest", header: "File", value: (l) => l.rest, mono: true }]} rowKey={(l) => l.id} onRowClick={() => setPicked(null)} />
                </Section>
              ) : null}
              {data.collisionLines.length ? (
                <Section title={`${data.collisions} collisions`} note="a project file with the same name as one the source delivers">
                  <DataTable rows={data.collisionLines.map((line, i) => ({ id: `${i}`, line }))} columns={[{ key: "line", header: "Engine note", value: (l) => l.line, mono: true }]} rowKey={(l) => l.id} rowTo={() => "/drift"} />
                </Section>
              ) : null}
              <Section title={`${data.notes.length} notes from the engine`}>
                {data.notes.length ? (
                  <DataTable rows={data.notes.map((line, i) => ({ id: `${i}`, line }))} columns={[{ key: "line", header: "Note", value: (l) => l.line, mono: true }]} rowKey={(l) => l.id} rowTo={() => "/drift"} searchable={false} />
                ) : (
                  <Empty title="No notes" />
                )}
              </Section>
            </>
          );
        }}
      </Gate>
    </Page>
  );
}
