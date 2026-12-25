import { useParams, useSearchParams } from "react-router-dom";
import { CodeEditor, DataTable, DiffView, Empty, FieldTable, Flow, Go, Mono, Page, Tag, useCall, fmt, type ActionDef, type Column, type FlowNode } from "@/components/bolt";
import { AgentFileCompare } from "./agent-files";
import { HistorySection, SourceEditor } from "./editor";
import { DeliverySwitch } from "./matrix";
import { Gate, PathLink, Section, StateTag, rowTone, show, stateTone, stateWord, suggestedAction, varied } from "./shared";
import type { AgentFileDetail, Delivery, Detail, Option, Scope } from "./types";

const TAB_OF: Record<string, { to: string; label: string }> = {
  skills: { to: "/config", label: "Skills" },
  commands: { to: "/config", label: "Skills" },
  rules: { to: "/config/rules", label: "Rules" },
  hooks: { to: "/config/hooks", label: "Hooks" },
  mcp: { to: "/config/mcp", label: "MCP servers" },
  agents: { to: "/config/agents", label: "Agent files" },
  instructions: { to: "/config/agents", label: "Agent files" },
  agentfile: { to: "/config/agents", label: "Agent files" },
  permissions: { to: "/config/permissions", label: "Permissions" },
  runtimes: { to: "/config/runtimes", label: "Runtimes" },
  models: { to: "/config/models", label: "Models" },
  plugins: { to: "/config/plugins", label: "Plugins" },
};

function crumbs(kind: string) {
  const tab = TAB_OF[kind];
  return tab ? [{ to: "/config", label: "Configuration" }, ...(tab.to === "/config" ? [] : [tab])] : [{ to: "/config", label: "Configuration" }];
}

/** Source file, the switches, the sync, and the loaded copies: how this option reaches a session. */
function deliveryFlow(d: Detail): FlowNode[] {
  const on = d.deliveries.filter((x) => x.on);
  const count = (s: string) => d.deliveries.filter((x) => x.state === s).length;
  const bad = count("drifted") + count("missing");
  return [
    { id: "source", label: "Source file", detail: d.sourceRel ?? "Not in source", tone: d.sourceRel ? "none" : "act" },
    { id: "matrix", label: "Delivery switches", detail: `on in ${on.length} of ${d.deliveries.length} scopes` },
    { id: "sync", label: "Sync", detail: bad ? `${bad} ${bad === 1 ? "delivery" : "deliveries"} waiting` : "nothing waiting", tone: bad ? "warn" : "none" },
    { id: "loaded", label: "Loaded copies", detail: `${count("in sync")} in sync, ${count("drifted")} drifted, ${count("missing")} missing`, tone: stateTone(d.state) },
  ];
}

function OptionDetail({ kind, id }: { kind: string; id: string }) {
  const [params, setParams] = useSearchParams();
  const scope = params.get("scope");
  const q = useCall<Detail>("config.get", scope ? { kind, id, scope } : { kind, id });
  const d = q.data;
  const actions: ActionDef[] = [];
  const suggested = suggestedAction(d?.suggested);
  if (suggested && suggested.to !== `/config/item/${kind}/${fmt.enc(id)}`) actions.push(suggested);
  if (suggested?.to !== "/config/sync") actions.push({ label: "Preview sync", kind: "nav", to: "/config/sync" });
  return (
    <Page title={d?.name ?? id} sub={d?.description || undefined} crumbs={crumbs(kind)} actions={actions}>
      <Gate q={q}>
        {(data) => {
          const asOption = data as unknown as Option;
          const deliveryColumns: Column<Delivery>[] = [
            { key: "name", header: "Scope", value: (r) => r.name },
            {
              key: "suggested",
              header: "Suggested",
              plain: true,
              cell: (r) => (r.driftId ? <Go to={`/drift/${fmt.enc(r.driftId)}`}>{r.state === "drifted" ? "Compare" : r.state === "missing" ? "Restore" : "Review"}</Go> : null),
            },
            {
              key: "on",
              header: "On",
              value: (r) => (r.on ? 1 : 0),
              cell: (r) => <DeliverySwitch kind={kind} option={asOption} scope={{ id: r.scope, name: r.name } as Scope} />,
            },
            { key: "state", header: "State", value: (r) => stateWord(r.state), cell: (r) => <StateTag state={r.state} /> },
            { key: "differs", header: "Differs", value: (r) => r.differs },
            { key: "loaded", header: "Loaded from", value: (r) => r.loaded ?? "", mono: true },
            { key: "status", header: "Status", value: (r) => r.status ?? "" },
            { key: "detail", header: "Note", value: (r) => r.locked ?? r.detail },
          ];
          return (
            <>
              <Section title={data.label} note={<StateTag state={data.state} />}>
                <FieldTable
                  rows={data.fields.map((f) => ({
                    field: f.field,
                    value: f.field === "State" ? <StateTag state={String(f.value)} /> : f.value === "true" ? "Yes" : f.value === "false" ? "No" : show(f.value),
                    source: f.source ? <PathLink rel={f.source.includes("~") ? null : f.source}>{f.source}</PathLink> : undefined,
                  }))}
                />
              </Section>
              {data.deliveries.length ? (
                <>
                  <Section title="How it reaches a session" note="edit, preview sync, run sync">
                    <Flow nodes={deliveryFlow(data)} edges={[{ from: "source", to: "matrix" }, { from: "matrix", to: "sync" }, { from: "sync", to: "loaded" }]} height={110} />
                  </Section>
                  <Section title={`Where it is delivered: ${data.deliveries.filter((x) => x.on).length} of ${data.deliveries.length}`} note="click a scope to compare its loaded copy">
                    <DataTable
                      rows={[...data.deliveries].sort((a, b) => Number(b.on) - Number(a.on))}
                      columns={varied(data.deliveries, deliveryColumns, ["status", "detail", "differs"])}
                      rowKey={(r) => r.scope}
                      onRowClick={(r) => setParams({ scope: r.scope })}
                      tone={(r) => (r.scope === data.diff?.scope ? "act" : rowTone(r.state))}
                      projectOf={(r) => r.project}
                    />
                  </Section>
                </>
              ) : null}
              {data.diff ? (
                <Section title="Loaded and source" note={data.diff.same ? <Tag tone="go">Same</Tag> : <Tag tone="warn">Differs</Tag>}>
                  {data.diff.note ? <p className="border-b border-hair px-4 py-1 text-xs text-mute">{data.diff.note}</p> : null}
                  <DiffView left={data.diff.left} right={data.diff.right} leftLabel={data.diff.leftLabel} rightLabel={data.diff.rightLabel} language={data.diff.language} />
                </Section>
              ) : data.deliveries.length ? (
                <Section title="Loaded and source">
                  <Empty
                    title="No loaded text to compare"
                    body={data.managed ? "No scope on this Mac holds a copy as a file. Runtimes register servers, plugins and runtimes by name, and a missing copy arrives with the next sync." : "It is not in the source. Open it in Drift to adopt it."}
                    action={{ label: "Preview sync", kind: "nav", to: "/config/sync" }}
                  />
                </Section>
              ) : null}
              {data.snippet ? (
                <Section title={data.snippet.label}>
                  <CodeEditor value={data.snippet.text} language={data.snippet.language} readOnly height="220px" />
                </Section>
              ) : null}
              {data.edit ? (
                <SourceEditor
                  edit={data.edit}
                  note={data.editNote ?? "Saving changes the source file. Nothing reaches a runtime until you sync."}
                  save={(text) => ({ label: "Save to source", kind: "change", cmd: "config.save", args: { kind, id, text, target: "source" }, tone: "primary", refresh: ["config", "drift"] })}
                />
              ) : null}
              {data.files.length ? (
                <Section title={`Files in this ${data.label.toLowerCase()}: ${data.files.length}`}>
                  <DataTable
                    rows={data.files}
                    columns={[
                      { key: "path", header: "File", value: (f) => f.path, cell: (f) => <Mono>{f.path}</Mono> },
                      { key: "state", header: "State", value: (f) => stateWord(f.state), cell: (f) => <StateTag state={f.state} /> },
                      { key: "size", header: "Size", value: (f) => f.size, cell: (f) => fmt.bytes(f.size), align: "right" },
                    ]}
                    rowKey={(f) => f.path}
                    rowTo={(f) => (f.rel ? `/config/item/file/${fmt.enc(f.rel)}` : undefined)}
                    tone={(f) => rowTone(f.state)}
                  />
                </Section>
              ) : null}
              <HistorySection history={data.history} of={data.sourceRel ?? data.name} to={data.sourceRel ? `/config/item/file/${fmt.enc(data.sourceRel)}` : undefined} />
            </>
          );
        }}
      </Gate>
    </Page>
  );
}

function AgentFileScreen({ path }: { path: string }) {
  const q = useCall<AgentFileDetail>("config.agentFile.get", { path });
  const f = q.data;
  return (
    <Page
      title={f?.name ? `${f.name}, ${f.scopeName}` : path}
      sub="An instruction file an agent reads at the start of a session."
      crumbs={crumbs("agentfile")}
      actions={[...(f?.state === "drifted" || f?.state === "missing" ? [{ label: "Preview sync", kind: "nav" as const, to: "/config/sync", tone: "primary" as const }] : []), ...(f?.project ? [{ label: "Open project", kind: "nav" as const, to: `/projects/${fmt.enc(f.project)}` }] : [])]}
    >
      <Gate q={q}>
        {(data) => (
          <>
            <Section title="Agent file" note={<StateTag state={data.state} />}>
              <FieldTable
                rows={[
                  { field: "State", value: <StateTag state={data.state} />, source: data.detail || undefined },
                  { field: "Scope", value: data.scopeName, source: data.project ?? "~" },
                  { field: "Read by", value: data.readBy },
                  { field: "Loaded from", value: <Mono>{data.path}</Mono>, source: data.modified ? `changed ${fmt.ago(data.modified)}` : "not on this Mac" },
                  { field: "Source", value: data.source ? <PathLink rel={data.sourceRel}>{data.source}</PathLink> : "Kept by the project", source: data.sourceRel ?? undefined },
                  { field: "Size", value: data.size == null ? "Not loaded" : `${fmt.bytes(data.size)}, ${data.lines ?? 0} lines` },
                  { field: "Saves go to", value: data.edit.target === "source" ? "Its source" : "The file itself", source: data.edit.path ?? undefined },
                ]}
              />
            </Section>
            <AgentFileCompare path={path} />
            <HistorySection history={data.history} of={data.historyOf === "source" ? (data.sourceRel ?? data.name) : data.path} to={data.sourceRel ? `/config/item/file/${fmt.enc(data.sourceRel)}` : undefined} />
          </>
        )}
      </Gate>
    </Page>
  );
}

/** `/config/item/:kind/:id`: the detail of any option, source file or instruction file. */
export function ItemScreen() {
  const p = useParams();
  const kind = p.kind ?? "";
  const id = fmt.dec(p.id);
  return kind === "agentfile" ? <AgentFileScreen path={id} /> : <OptionDetail kind={kind} id={id} />;
}
