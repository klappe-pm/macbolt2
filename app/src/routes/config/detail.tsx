import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { keepPreviousData } from "@tanstack/react-query";
import { CodeEditor, DataTable, DiffView, Empty, FieldTable, Flow, Go, Mono, Page, Tag, useCall, fmt, type ActionDef, type Column, type FlowNode } from "@/components/bolt";
import { AgentFileCompare } from "./agent-files";
import { HistorySection, SourceEditor } from "./editor";
import { DeploymentTag, HookWrites } from "./hooks";
import { DeliverySwitch } from "./matrix";
import { FileRef, Gate, PathLink, ScopeName, Section, StateTag, hasFileRecord, openFile, rowTone, show, stateTone, stateWord, suggestedAction, varied } from "./shared";
import type { AgentFileDetail, Delivery, Detail, Hook, Option, Scope } from "./types";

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
    { id: "source", label: "Source file", detail: d.sourceRel ?? "Not in source", tone: d.sourceRel ? "none" : "warn" },
    { id: "matrix", label: "Delivery switches", detail: `on in ${on.length} of ${d.deliveries.length} scopes` },
    { id: "sync", label: "Sync", detail: bad ? `${bad} ${bad === 1 ? "delivery" : "deliveries"} waiting` : "nothing waiting", tone: bad ? "warn" : "none" },
    { id: "loaded", label: "Loaded copies", detail: `${count("in sync")} in sync, ${count("drifted")} drifted, ${count("missing")} missing`, tone: stateTone(d.state) },
  ];
}

/**
 * A field's source: a source file with a record links to it; one without (a docs page) and a path on this
 * Mac open in the editor. The core sends no source for a fact with no file behind it.
 */
function fieldSource(source: string) {
  if (!source) return undefined;
  if (source.startsWith("~") || source.startsWith("/")) return <FileRef path={source} />;
  return <FileRef rel={source} />;
}

/** The command an item's record is read with. */
const ITEM_CMD = "config.get";

/** A source file's Size and Changed, in the page's words: bytes as a size, the time as a local date. */
export function fileValue(field: string, value: unknown): string {
  if (field === "Size") return typeof value === "number" ? fmt.bytes(value) : "File is missing";
  if (field === "Changed") return typeof value === "string" && value ? `${fmt.dateTime(value)} (${fmt.ago(value)})` : "File is missing";
  return show(value);
}

function OptionDetail({ kind, id }: { kind: string; id: string }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const scope = params.get("scope");
  // Picking a scope changes the arguments; the last answer stays on screen so the editor and its draft are kept.
  // Another record remounts this screen (see ItemScreen), so the kept answer is always this record's.
  const q = useCall<Detail>("config.get", scope ? { kind, id, scope } : { kind, id }, { placeholderData: keepPreviousData });
  const d = q.data;
  const actions: ActionDef[] = [];
  const suggested = suggestedAction(d?.suggested);
  if (suggested && suggested.to !== `/config/item/${kind}/${fmt.enc(id)}`) actions.push(suggested);
  if (suggested?.to !== "/config/sync") actions.push({ label: "Preview sync", kind: "nav", to: "/config/sync" });
  const flowTarget: Record<string, string> = { source: "#source", matrix: "#deliveries", sync: "/config/sync", loaded: "#compare" };
  return (
    <Page title={d?.name ?? id} sub={d?.description || undefined} crumbs={crumbs(kind)} actions={actions}>
      <Gate q={q}>
        {(data) => {
          const asOption = data as unknown as Option;
          const firstDrift = data.deliveries.find((x) => x.driftId)?.driftId;
          const deliveryColumns: Column<Delivery>[] = [
            { key: "name", header: "Scope", value: (r) => r.name, cell: (r) => <ScopeName name={r.name} project={r.project} /> },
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
            // A missing or off delivery names where the copy would be; there is nothing to open yet.
            { key: "loaded", header: "Loaded from", value: (r) => r.loaded ?? "", cell: (r) => (r.loaded ? r.state === "missing" || r.state === "off" ? <Mono>{r.loaded}</Mono> : <FileRef path={r.loaded} /> : null) },
            { key: "status", header: "Status", value: (r) => r.status ?? "" },
            { key: "detail", header: "Note", value: (r) => r.locked ?? r.detail },
          ];
          return (
            <>
              <Section title={data.label} note={<StateTag state={data.state} />}>
                <div id="source" />
                <FieldTable
                  rows={data.fields.map((f) => ({
                    field: f.field,
                    // The Deployment tag takes its tone from the state's id, the same table the hooks list uses, so one state has one colour.
                    value: f.field === "State" ? <StateTag state={String(f.value)} /> : f.field === "Deployment" && data.deployment ? <DeploymentTag hook={{ deployment: data.deployment, deploymentLabel: typeof f.value === "string" ? f.value : (data.deploymentLabel ?? data.deployment) }} /> : kind === "file" ? fileValue(f.field, f.value) : show(f.value),
                    // A field the core names no file for was worked out by the command itself.
                    source: (f.source ? fieldSource(f.source) : undefined) ?? ITEM_CMD,
                  }))}
                />
              </Section>
              {kind === "hooks" && Array.isArray((data as unknown as Hook).writes) ? <HookWrites hook={data as unknown as Hook} /> : null}
              {kind === "models" && data.usedByAgents ? (
                <Section title={`Used by ${data.usedByAgents.length} ${data.usedByAgents.length === 1 ? "agent" : "agents"}`} note="agent definitions whose frontmatter names this model">
                  <DataTable id="config.item.usedBy"
                    rows={data.usedByAgents}
                    columns={[
                      { key: "name", header: "Agent", value: (a) => a.name, cell: (a) => <Go to={`/config/item/agents/${fmt.enc(a.name)}`}>{a.name}</Go> },
                      { key: "rel", header: "Source", value: (a) => a.rel, cell: (a) => <FileRef rel={a.rel} /> },
                    ]}
                    rowKey={(a) => a.name}
                    rowTo={(a) => `/config/item/agents/${fmt.enc(a.name)}`}
                    searchable={false}
                    empty={{ title: "No agent names this model", body: "An agent picks it by putting the model id or family in the model line of its frontmatter." }}
                  />
                </Section>
              ) : null}
              {data.deliveries.length ? (
                <>
                  <Section title="How it reaches a session" note="edit, preview sync, run sync">
                    <Flow
                      nodes={deliveryFlow(data)}
                      edges={[{ from: "source", to: "matrix" }, { from: "matrix", to: "sync" }, { from: "sync", to: "loaded" }]}
                      height={110}
                      onPick={(n) => {
                        const to = flowTarget[n];
                        if (to?.startsWith("#")) document.getElementById(to.slice(1))?.scrollIntoView({ block: "start", behavior: "smooth" });
                        else if (to) void navigate(to);
                      }}
                    />
                  </Section>
                  <Section title={`Where it is delivered: ${data.deliveries.filter((x) => x.on).length} of ${data.deliveries.length}`} note="click a scope to compare its loaded copy">
                    <div id="deliveries" />
                    <DataTable id="config.item.deliveries"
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
              <div id="compare" />
              {data.diff ? (
                <Section title="Loaded and source" note={data.diff.same ? <Tag tone="go">Same</Tag> : <Tag tone="warn">Differs</Tag>}>
                  {data.diff.note ? <p className="border-b border-hair px-4 py-1 text-xs text-mute">{data.diff.note}</p> : null}
                  <DiffView left={data.diff.left} right={data.diff.right} leftLabel={data.diff.leftLabel} rightLabel={data.diff.rightLabel} language={data.diff.language} />
                </Section>
              ) : data.deliveries.length ? (
                <Section title="Loaded and source">
                  {data.managed ? (
                    <Empty
                      title="No loaded text to compare"
                      body="No scope on this Mac holds a copy as a file. Runtimes register servers, plugins and runtimes by name, and a missing copy arrives with the next sync."
                      action={{ label: "Preview sync", kind: "nav", to: "/config/sync" }}
                    />
                  ) : (
                    <Empty
                      title="No loaded text to compare"
                      body={firstDrift ? (kind === "hooks" ? "It is not in the source. Drift shows where it is registered; a hook is added to the source by hand." : "It is not in the source. Open it in Drift to adopt it.") : "It is not in the source, and nothing in Drift lists it yet."}
                      action={firstDrift ? { label: "Open in Drift", kind: "nav", to: `/drift/${fmt.enc(firstDrift)}`, tone: "primary" } : undefined}
                    />
                  )}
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
                <Section title={`Files in this ${data.label.toLowerCase()}: ${data.files.length}`} note="a text file opens its record; an image or binary has none">
                  <DataTable id="config.item.files"
                    rows={data.files}
                    columns={[
                      { key: "path", header: "File", value: (f) => f.path, cell: (f) => (hasFileRecord(f.rel) ? <PathLink rel={f.rel}><Mono>{f.path}</Mono></PathLink> : <Mono>{f.path}</Mono>) },
                      { key: "state", header: "State", value: (f) => stateWord(f.state), cell: (f) => <StateTag state={f.state} /> },
                      { key: "size", header: "Size", value: (f) => f.size, cell: (f) => fmt.bytes(f.size), align: "right" },
                    ]}
                    rowKey={(f) => f.path}
                    rowTo={(f) => (hasFileRecord(f.rel) ? `/config/item/file/${fmt.enc(f.rel!)}` : undefined)}
                    tone={(f) => rowTone(f.state)}
                  />
                </Section>
              ) : null}
              <HistorySection history={data.history} of={data.sourceRel ?? data.name} />
            </>
          );
        }}
      </Gate>
    </Page>
  );
}

const AGENT_FILE_CMD = "config.agentFile.get";

/** The loaded file itself when it is on this Mac (it opens), else the command that looked for it. */
function onDisk(f: AgentFileDetail): string {
  return f.modified ? f.path : AGENT_FILE_CMD;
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
                  // The state and why compare the loaded file with its source; the size, lines and time are the loaded file's own.
                  { field: "State", value: <StateTag state={data.state} />, source: data.source ?? AGENT_FILE_CMD },
                  ...(data.detail ? [{ field: "Why", value: data.detail, source: data.source ?? AGENT_FILE_CMD }] : []),
                  { field: "Scope", value: <ScopeName name={data.scopeName} project={data.project} />, source: AGENT_FILE_CMD },
                  { field: "Read by", value: data.readBy, source: `${AGENT_FILE_CMD}, by its file name` },
                  { field: "Loaded from", value: <Mono>{data.path}</Mono>, action: data.modified ? openFile(data.path) : undefined, source: AGENT_FILE_CMD },
                  { field: "Changed", value: data.modified ? fmt.ago(data.modified) : "Not on this Mac", source: onDisk(data) },
                  { field: "Source", value: data.source ? <PathLink rel={data.sourceRel}>{data.source}</PathLink> : "Kept by the project", source: AGENT_FILE_CMD },
                  { field: "Size", value: data.size == null ? "Not loaded" : fmt.bytes(data.size), source: onDisk(data) },
                  { field: "Lines", value: data.lines == null ? "Not loaded" : String(data.lines), source: onDisk(data) },
                  { field: "Saves go to", value: data.edit.target === "source" ? "Its source" : "The file itself", source: data.edit.path ? <FileRef rel={data.edit.target === "source" ? data.sourceRel : null} path={data.edit.path} /> : AGENT_FILE_CMD },
                ]}
              />
            </Section>
            <AgentFileCompare path={path} />
            <HistorySection history={data.history} of={data.historyOf === "source" ? (data.sourceRel ?? data.name) : data.path} />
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
  // Keyed by the record, so moving to another record starts fresh: no earlier record under the new address,
  // and no draft or etag carried into the new record's editor.
  return kind === "agentfile" ? <AgentFileScreen key={id} path={id} /> : <OptionDetail key={`${kind}/${id}`} kind={kind} id={id} />;
}
