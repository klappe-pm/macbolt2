import { useMemo } from "react";
import { DataTable, DiffView, Empty, Go, Mono, Page, useCall, fmt, type Column } from "@/components/bolt";
import { SourceEditor } from "./editor";
import { MatrixSection } from "./matrix";
import { FileRef, Gate, ScopeName, Section, StateTag, SuggestedCell, SYNC_ACTIONS, SyncBanner, rowTone, stateWord, useTabs } from "./shared";
import type { AgentFile, AgentFileDetail, AgentFiles } from "./types";

export const agentFileTo = (id: string) => `/config/item/agentfile/${fmt.enc(id)}`;

const columns: Column<AgentFile>[] = [
  { key: "name", header: "File", value: (f) => f.name, cell: (f) => <Go to={agentFileTo(f.id)}>{f.name}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (f) => <SuggestedCell suggested={f.suggested} /> },
  { key: "scope", header: "Scope", value: (f) => f.scopeName, cell: (f) => <ScopeName name={f.scopeName} project={f.project} /> },
  { key: "readBy", header: "Read by", value: (f) => f.readBy },
  { key: "state", header: "State", value: (f) => stateWord(f.state), cell: (f) => <StateTag state={f.state} /> },
  { key: "lines", header: "Lines", value: (f) => f.lines, align: "right" },
  { key: "size", header: "Size", value: (f) => f.size, cell: (f) => fmt.bytes(f.size), align: "right" },
  { key: "modified", header: "Changed", value: (f) => f.modified ?? "", cell: (f) => fmt.ago(f.modified) },
  { key: "path", header: "Path", value: (f) => f.path, cell: (f) => <FileRef path={f.path} /> },
  { key: "source", header: "Source", value: (f) => f.source ?? "", cell: (f) => (f.source ? <FileRef rel={f.sourceRel}><Mono>{f.source}</Mono></FileRef> : <span className="text-mute">Kept by the project</span>) },
];

/** Loaded beside source, then the editor that saves to the right place. Used on the detail screen. */
export function AgentFileCompare({ path }: { path: string }) {
  const q = useCall<AgentFileDetail>("config.agentFile.get", { path });
  return (
    <Gate q={q} what="Reading the file">
      {(f) => (
        <>
          <Section title={`${f.name}, ${f.scopeName}: loaded and source`} note={f.delta ?? f.detail}>
            {f.loadedText != null && f.sourceText != null ? (
              <DiffView left={f.loadedText} right={f.sourceText} leftLabel={`Loaded: ${f.path}`} rightLabel={`Source: ${f.source}`} language="markdown" />
            ) : f.loadedText != null ? (
              <Empty title="This file has no source" body="The project keeps it itself, so there is nothing to compare. Edit it below; the save goes to the file." />
            ) : (
              <Empty title={f.state === "missing" ? "Not loaded yet" : "Nothing to show"} body={f.loadedNote ?? f.sourceNote ?? f.detail} action={f.state === "missing" ? { label: "Preview sync", kind: "nav", to: "/config/sync", tone: "primary" } : undefined} />
            )}
          </Section>
          <SourceEditor
            edit={f.edit}
            title={f.edit.target === "source" ? "Edit its source" : "Edit the file"}
            note={f.edit.target === "source" ? "Saved to the source. Every instruction file generated from it changes at the next sync." : "Saved to the file itself. Commit it in its project."}
            save={(text) => ({ label: f.edit.target === "source" ? "Save to source" : "Save file", kind: "change", cmd: "config.agentFile.save", args: { path: f.id, text, target: f.edit.target }, tone: "primary", refresh: ["config", "drift"] })}
          />
        </>
      )}
    </Gate>
  );
}

/** What needs you first, then what matches, then the files each project keeps itself. */
const ORDER = ["drifted", "missing", "in sync", "unmanaged"];
const rank = (f: AgentFile) => (ORDER.indexOf(f.state) + ORDER.length + 1) % (ORDER.length + 1);

/** Every instruction file an agent reads. A row opens the file beside its source, with the editor. */
export function AgentFilesScreen() {
  const tabs = useTabs();
  const q = useCall<AgentFiles>("config.agentFiles");
  const rows = useMemo(() => [...(q.data?.files ?? [])].sort((a, b) => rank(a) - rank(b)), [q.data]);
  return (
    <Page title="Configuration" sub="Every instruction file an agent reads. Open one to compare it with its source and edit it." tabs={tabs} actions={SYNC_ACTIONS}>
      <Gate q={q}>
        {(a) => (
          <>
            <SyncBanner pending={a.pending} what={["instruction file", "instruction files"]} />
            <Section
              title={`${a.files.length} agent files`}
              note={[a.counts.drifted ? `${a.counts.drifted} differ from source` : "", a.counts.missing ? `${a.counts.missing} missing` : "", a.counts.unmanaged ? `${a.counts.unmanaged} kept by their project` : ""].filter(Boolean).join(" · ") || "all in sync"}
            >
              <DataTable
                rows={rows}
                columns={columns}
                rowKey={(f) => f.id}
                rowTo={(f) => agentFileTo(f.id)}
                tone={(f) => rowTone(f.state === "unmanaged" ? undefined : f.state)}
                projectOf={(f) => f.project}
                id="config.agentfiles"
                empty={{ title: "No instruction files found", body: "Run a sync to generate CLAUDE.md and AGENTS.md from the source.", action: { label: "Preview sync", kind: "nav", to: "/config/sync" } }}
              />
            </Section>
            <MatrixSection kind="instructions" hideWhenEmpty />
            <MatrixSection kind="agents" hideWhenEmpty />
          </>
        )}
      </Gate>
    </Page>
  );
}
