import { useMemo, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Switch } from "@/components/ui/switch";
import {
  ActionButton,
  Bars,
  DataTable,
  Empty,
  FieldTable,
  Flow,
  Go,
  Loading,
  Mono,
  Page,
  Problem,
  Section,
  Split,
  Status,
  Tag,
  fmt,
  useCall,
  useUi,
  type ActionDef,
  type Column,
  type FieldRow,
  type FlowEdge,
  type FlowNode,
  type Tone,
} from "@/components/bolt";
import { ItemsTable } from "./items";
import { spacePath } from "./list";
import { EditButton, Pick, Quiet, TextBox } from "./parts";
import {
  KIND_LABEL,
  SIGNIN_LABEL,
  desktopText,
  nameOf,
  type Item,
  type Opened,
  type Options,
  type Proc,
  type Signin,
  type Space,
  type SpaceDetail,
  type Step,
} from "./types";

const CRUMBS = [{ to: "/spaces", label: "Spaces" }];
const SIGNINS = ["gh", "vercel", "supabase"];

/** `/spaces/:id`: one space, everything it opens, and the editor for it. `/spaces/new` starts an empty one. */
export function SpaceScreen() {
  const id = fmt.dec(useParams().id);
  return id === "new" ? <NewSpace /> : <SavedSpace key={id} id={id} />;
}

function NewSpace() {
  const context = useUi((s) => s.context);
  const initial = useMemo<Space>(
    () => ({ id: "new", name: "", kind: "custom", projects: context?.projects ?? [], items: [], folders: [], signins: [], created: null, updated: null }),
    [context],
  );
  return <Editor key={initial.projects.join("|")} initial={initial} detail={null} />;
}

function SavedSpace({ id }: { id: string }) {
  const q = useCall<SpaceDetail>("spaces.get", { id });
  if (q.isLoading || q.error || !q.data) {
    return (
      <Page title="Space" crumbs={CRUMBS}>
        {q.error ? <Problem title="This space could not be read" error={q.error} retry={() => q.refetch()} /> : <Loading what="Reading this space" />}
        {q.error ? <Empty title="It may have been deleted or its project moved" action={{ label: "Go to Spaces", kind: "nav", to: "/spaces", tone: "primary" }} /> : null}
      </Page>
    );
  }
  // A new key when what is stored changes (after Save), so the editor starts again from the saved version.
  return <Editor key={JSON.stringify(q.data.space)} initial={q.data.space} detail={q.data} />;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

interface SetupRow {
  key: string;
  name: string;
  on: ReactNode;
  kind: "Starts" | "Folder access" | "Sign-in";
  project: string | null;
  detail: string;
  state: ReactNode;
  stateText: string;
  tone?: Tone;
  to?: string;
  action?: ReactNode;
}

function Editor({ initial, detail }: { initial: Space; detail: SpaceDetail | null }) {
  const navigate = useNavigate();
  const [draft, setDraft] = useState<Space>(initial);
  const [selected, setSelected] = useState<string[]>([]);
  const [folder, setFolder] = useState("");
  const isNew = initial.id === "new";
  const dirty = !same(draft, initial);
  const options = useCall<Options>("spaces.options", { projects: draft.projects }, { staleTime: 30_000 }).data;
  const signed = useCall<{ signins: Signin[] }>("spaces.signins", {}, { staleTime: 60_000, retry: false }).data?.signins ?? detail?.signins ?? [];

  const savedItems = initial.items;
  /** What the core worked out for an item, as long as the item still is what was read. */
  const stepOf = (item: Item): Step | null => {
    const saved = savedItems.find((i) => i.id === item.id);
    if (!detail || !saved || !same({ ...saved, on: item.on }, item)) return null;
    return detail.items.find((s) => s.id === item.id) ?? null;
  };

  const title = draft.name.trim() || (isNew ? "New space" : initial.name);
  const onCount = draft.items.filter((i) => i.on).length;
  const firstProject = draft.projects[0];

  // ----- The buttons -----
  const save: ActionDef = {
    label: isNew ? "Save space" : "Save",
    kind: "change",
    cmd: "spaces.save",
    args: { space: draft },
    tone: dirty ? "primary" : "plain",
    refresh: ["spaces"],
    disabled: !dirty || !draft.name.trim() || draft.projects.length === 0,
    reason: !dirty ? "Nothing has changed" : !draft.name.trim() ? "Give the space a name first" : "Pick at least one project first",
  };
  const launchBlocked = isNew ? "Save the space first" : dirty ? "Save your changes first, so what opens is what you see" : undefined;
  const open: ActionDef = {
    label: "Open space",
    kind: "launch",
    cmd: "spaces.launch",
    args: { id: initial.id },
    tone: dirty || isNew ? "plain" : "primary",
    project: firstProject,
    refresh: ["spaces", "running", "sessions"],
    disabled: !!launchBlocked || onCount === 0,
    reason: launchBlocked ?? "Every item is switched off",
  };
  const openSelected: ActionDef = {
    label: selected.length ? `Open only selected (${selected.length})` : "Open only selected",
    kind: "launch",
    cmd: "spaces.launch",
    args: { id: initial.id, only: draft.items.filter((i) => selected.includes(i.id)).map((i) => i.id) },
    project: firstProject,
    refresh: ["spaces", "running", "sessions"],
    disabled: !!launchBlocked || selected.length === 0,
    reason: launchBlocked ?? "Tick the items to open in the Pick column",
  };
  const duplicate: ActionDef = { label: "Duplicate", kind: "change", cmd: "spaces.duplicate", args: { id: initial.id }, disabled: isNew, reason: "Save the space first" };
  const remove: ActionDef = {
    label: initial.kind === "project" ? "Reset to default" : "Delete space",
    kind: "change",
    cmd: "spaces.delete",
    args: { id: initial.id },
    tone: "stop",
  };

  // ----- Details -----
  const projectChoices = (options?.projects ?? []).filter((p) => !draft.projects.includes(p.project)).map((p) => ({ value: p.project, label: `${p.projectName}  (${p.shown})` }));
  const removeProject = (path: string) =>
    setDraft({ ...draft, projects: draft.projects.filter((p) => p !== path), items: draft.items.map((i) => (i.project === path ? { ...i, project: null } : i)) });
  const kindText = initial.kind === "custom" ? "Named space" : detail?.saved ? "Project space, changed from the default" : detail?.source === "workspaces.json" ? "Project space, read from the Mac app's plan" : "Project space, default";
  const desk = detail?.desktops ?? options?.desktops;
  const fields: FieldRow[] = [
    {
      field: "Name",
      value: <TextBox label="Space name" value={draft.name} placeholder="Name it in your own words" className="h-7 w-72 text-sm" onChange={(name) => setDraft({ ...draft, name })} />,
      source: "spaces.json, name",
    },
    {
      field: "Projects",
      value: (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {draft.projects.map((p, i) => (
            <span key={p} className="inline-flex items-center gap-1">
              <Go to={`/projects/${fmt.enc(p)}`}>{nameOf(p)}</Go>
              {initial.kind === "project" && i === 0 ? null : <EditButton label="Remove" title={`Remove ${nameOf(p)} from the space`} onClick={() => removeProject(p)} />}
            </span>
          ))}
          <Pick label="Add a project" value="" choices={[{ value: "", label: "Add a project" }, ...projectChoices]} onChange={(p) => p && setDraft({ ...draft, projects: [...draft.projects, p] })} />
        </span>
      ),
      source: "spaces.json, projects",
    },
    { field: "Kind", value: kindText, source: detail?.saved ? detail.file : detail?.source ? detail.file : "Not saved yet" },
    {
      field: "Opens",
      value: `${onCount} of ${draft.items.length} items${onCount ? `, on ${[...new Set(draft.items.filter((i) => i.on).map((i) => (i.desktop > 0 ? desktopText(i.desktop) : "the current Desktop")))].join(", ")}` : ""}`,
      source: "spaces.json, items",
    },
    {
      field: "Last opened",
      value: detail?.lastOpened ? `${fmt.dateTime(detail.lastOpened)} (${fmt.ago(detail.lastOpened)}), ${detail.opens} times in all` : "Never from MacBolt",
      source: "spaces.json, opened",
    },
    {
      field: "Desktops",
      value: desk
        ? `${desk.count ?? "Unknown number of"} on this Mac. ${desk.shortcuts.length ? `MacBolt can switch to ${desk.shortcuts.join(", ")}` : "No “Switch to Desktop” shortcut is on, so everything opens on the current Desktop"}`
        : "Not read yet",
      source: "Keyboard Shortcuts, Mission Control",
    },
    {
      field: "Terminals open in",
      value: detail?.terminalApp ?? options?.terminalApp ?? "",
      source: "settings.json",
      action: { label: "Change in Settings", kind: "nav", to: "/settings" },
    },
  ];

  // ----- Launch order -----
  const flow = useMemo(() => {
    const on = draft.items.filter((i) => i.on);
    const rows = [...new Set(on.map((i) => i.desktop))].sort((a, b) => a - b);
    const nodes: FlowNode[] = [{ id: "start", label: "Open space", detail: `${on.length} things, in this order`, tone: "act", col: 0, row: 0 }];
    const edges: FlowEdge[] = [];
    let before = "start";
    on.forEach((item, i) => {
      const saved = initial.items.find((s) => s.id === item.id);
      const step = detail && saved && same({ ...saved, on: item.on }, item) ? detail.items.find((s) => s.id === item.id) : undefined;
      nodes.push({
        id: item.id,
        label: `${i + 1}. ${step?.label ?? `${KIND_LABEL[item.kind]} ${item.target}`.trim()}`,
        detail: step && !step.ready ? (step.problem ?? "Missing") : `${desktopText(item.desktop)}${item.delay ? `, after ${item.delay}s` : ""}`,
        tone: step && !step.ready ? "warn" : "none",
        col: i + 1,
        row: rows.indexOf(item.desktop),
      });
      edges.push({ from: before, to: item.id, label: item.delay ? `wait ${item.delay}s` : undefined });
      before = item.id;
    });
    return { nodes, edges, rows: Math.max(1, rows.length) };
  }, [draft.items, detail, initial.items]);

  // ----- Starts, folder access and sign-ins -----
  const running: Proc[] = detail?.running ?? [];
  const setupRows: SetupRow[] = [];
  for (const item of draft.items.filter((i) => i.kind === "server" || i.kind === "session" || (i.kind === "terminal" && i.command))) {
    const step = stepOf(item);
    const live = running.some((p) => p.project === item.project && (item.kind === "session" ? p.kind === "agent" : p.kind === "server"));
    setupRows.push({
      key: `start-${item.id}`,
      name: step?.label ?? `${KIND_LABEL[item.kind]} ${item.target}`.trim(),
      on: (
        <Switch
          size="sm"
          aria-label={`${step?.label ?? item.id} starts with the space`}
          checked={item.on}
          onCheckedChange={(on) => setDraft({ ...draft, items: draft.items.map((i) => (i.id === item.id ? { ...i, on } : i)) })}
        />
      ),
      kind: "Starts",
      project: item.project,
      detail: step?.command ?? "Save to see the command",
      state: live ? <Status tone="go">Running now</Status> : !step ? <Quiet>Save to check</Quiet> : step.ready ? <Quiet>Not running</Quiet> : <Status tone="warn">{step.problem ?? "Missing"}</Status>,
      stateText: live ? "Running now" : step?.problem ?? "Not running",
      tone: step && !step.ready && item.on ? "warn" : undefined,
      to: "/running",
    });
  }
  for (const p of draft.projects) {
    const known = detail?.access.find((a) => a.folder === p);
    const missing = known ? !known.exists : false;
    setupRows.push({
      key: `project-${p}`,
      name: options?.projects.find((x) => x.project === p)?.shown ?? known?.shown ?? p,
      on: <Quiet>Always</Quiet>,
      kind: "Folder access",
      project: p,
      detail: "Project folder. Sessions may read and change it",
      state: missing ? <Status tone="warn">Missing on this Mac</Status> : <Quiet>Given to sessions</Quiet>,
      stateText: missing ? "Missing on this Mac" : "Given to sessions",
      tone: missing ? "warn" : undefined,
      to: `/projects/${fmt.enc(p)}`,
    });
  }
  for (const f of draft.folders) {
    const known = detail?.access.find((a) => a.folder === f);
    setupRows.push({
      key: `folder-${f}`,
      name: known?.shown ?? f,
      on: <Quiet>Always</Quiet>,
      kind: "Folder access",
      project: null,
      detail: "Extra folder, passed to Claude Code sessions with --add-dir",
      state: !known ? <Quiet>Save to check</Quiet> : known.exists ? <Quiet>Given to sessions</Quiet> : <Status tone="warn">Missing on this Mac</Status>,
      stateText: known?.exists === false ? "Missing on this Mac" : "Given to sessions",
      tone: known?.exists === false ? "warn" : undefined,
      action: <EditButton label="Remove" title={`Remove folder ${f}`} onClick={() => setDraft({ ...draft, folders: draft.folders.filter((x) => x !== f) })} />,
    });
  }
  for (const name of SIGNINS) {
    const expected = draft.signins.includes(name);
    const live = signed.find((s) => s.name === name);
    const word = !live || live.state === "unknown" ? "Not checked" : live.state === "signedIn" ? "Signed in" : live.state === "signedOut" ? "Signed out" : "Not installed";
    const bad = expected && !!live && (live.state === "signedOut" || live.state === "notInstalled");
    setupRows.push({
      key: `signin-${name}`,
      name: SIGNIN_LABEL[name],
      on: (
        <Switch
          size="sm"
          aria-label={`This space expects ${SIGNIN_LABEL[name]} to be signed in`}
          checked={expected}
          onCheckedChange={(on) => setDraft({ ...draft, signins: on ? [...draft.signins, name] : draft.signins.filter((s) => s !== name) })}
        />
      ),
      kind: "Sign-in",
      project: null,
      detail: live?.account ? `${live.account}, checked with ${live.check}` : live?.fix ? `Fix with: ${live.fix}` : live?.check ? `Checked with ${live.check}` : `${name} command-line tool`,
      state: <Status tone={live?.state === "signedIn" ? "go" : bad ? "warn" : "none"}>{word}</Status>,
      stateText: word,
      tone: bad ? "warn" : undefined,
      to: "/accounts",
    });
  }
  const setupColumns: Column<SetupRow>[] = [
    { key: "name", header: "Item", value: (r) => r.name, cell: (r) => (r.to ? <Go to={r.to}>{r.name}</Go> : r.name) },
    { key: "on", header: "On", plain: true, cell: (r) => r.on },
    { key: "kind", header: "Kind", value: (r) => r.kind },
    { key: "project", header: "Project", value: (r) => (r.project ? nameOf(r.project) : ""), cell: (r) => (r.project ? <Go to={`/projects/${fmt.enc(r.project)}`}>{nameOf(r.project)}</Go> : <Quiet>Whole space</Quiet>) },
    { key: "detail", header: "Detail", value: (r) => r.detail, mono: true },
    { key: "state", header: "State", value: (r) => r.stateText, cell: (r) => r.state },
    { key: "more", header: "", plain: true, cell: (r) => r.action ?? null },
  ];
  const addFolder = () => {
    const f = folder.trim();
    if (!f || draft.folders.includes(f)) return;
    setDraft({ ...draft, folders: [...draft.folders, f] });
    setFolder("");
  };

  // ----- Running and history -----
  const runColumns: Column<Proc>[] = [
    { key: "command", header: "Process", value: (p) => p.command },
    { key: "suggested", header: "Suggested", plain: true, cell: (p) => <ActionButton action={{ label: "See process", kind: "nav", to: `/running/${p.pid}` }} /> },
    { key: "kind", header: "Kind", value: (p) => (p.kind === "agent" ? "Agent" : "Server") },
    { key: "port", header: "Port", value: (p) => p.ports.join(", "), mono: true },
    { key: "project", header: "Project", value: (p) => p.projectName, cell: (p) => <Go to={`/projects/${fmt.enc(p.project)}`}>{p.projectName}</Go> },
    { key: "cwd", header: "Folder", value: (p) => p.cwd, mono: true },
    { key: "pid", header: "PID", value: (p) => p.pid, mono: true, align: "right" },
  ];
  const historyColumns: Column<Opened>[] = [
    { key: "at", header: "Opened", value: (o) => o.at, cell: (o) => fmt.dateTime(o.at) },
    { key: "steps", header: "Things", value: (o) => o.steps, align: "right" },
    { key: "failed", header: "Problems", value: (o) => o.failed, align: "right" },
    { key: "scope", header: "Scope", value: (o) => (o.partial ? "Selected items" : "Whole space") },
  ];

  const main = (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-hair px-4 py-1.5">
        {dirty ? <Tag tone="warn">Unsaved changes</Tag> : isNew ? <Tag>Not saved yet</Tag> : <Tag tone="none">{detail?.saved ? "Saved" : "Default, nothing saved"}</Tag>}
        <ActionButton action={save} onDone={(r) => typeof r.id === "string" && r.id !== initial.id && navigate(spacePath(r.id), { replace: true })} />
        {dirty && !isNew ? (
          <EditButton
            label="Discard changes"
            onClick={() => {
              setDraft(initial);
              setSelected([]);
            }}
          />
        ) : null}
        <span className="flex-1" />
        <ActionButton action={open} />
        <ActionButton action={openSelected} />
        {isNew ? null : <ActionButton action={duplicate} onDone={(r) => typeof r.id === "string" && navigate(spacePath(r.id))} />}
        {detail?.saved ? <ActionButton action={remove} onDone={() => (initial.kind === "project" ? undefined : navigate("/spaces"))} /> : null}
      </div>
      <Section title="Space" note="every field saves to spaces.json">
        <FieldTable rows={fields} />
      </Section>
      <Section title="What opens" note="opens in this order · switch a row off to keep it without opening it">
        <ItemsTable draft={draft} options={options} stepOf={stepOf} selected={selected} onSelect={setSelected} onChange={(items) => setDraft({ ...draft, items })} />
      </Section>
      <Section title="Launch order" note={onCount ? "left to right · one row per Desktop · amber cannot open as it is" : undefined}>
        {onCount === 0 ? (
          <Empty title="Nothing is switched on" body="Switch on at least one item above to see the order it opens in." />
        ) : (
          <Flow
            nodes={flow.nodes}
            edges={flow.edges}
            height={44 + flow.rows * 76}
            onPick={(id) => document.getElementById(`space-item-${id}`)?.scrollIntoView({ block: "center" })}
          />
        )}
      </Section>
      <Section title="Starts, folder access and sign-ins" note="what the space starts, what its sessions may touch, and what should be signed in before it opens">
        <DataTable rows={setupRows} columns={setupColumns} rowKey={(r) => r.key} rowTo={(r) => r.to} tone={(r) => r.tone} searchable={false} />
        <div className="flex flex-wrap items-center gap-2 border-b border-hair px-4 py-1.5">
          <TextBox label="Folder to give sessions access to" value={folder} placeholder="~/Documents/notes" className="w-72" mono onChange={setFolder} onEnter={addFolder} />
          <EditButton label="Add folder" disabled={!folder.trim()} onClick={addFolder} />
          <span className="text-xs text-mute">A folder inside your home folder. Checked when you save.</span>
        </div>
      </Section>
    </>
  );

  const side = (
    <>
      <Section title="Running now" note={running.length ? `${running.length} from this space` : undefined}>
        <DataTable
          rows={running}
          columns={runColumns}
          rowKey={(p) => String(p.pid)}
          rowTo={(p) => `/running/${p.pid}`}
          tone={() => "go"}
          searchable={false}
          empty={{ title: "Nothing from this space is running", body: "Servers and agents started in its projects show up here.", action: isNew ? undefined : open }}
        />
      </Section>
      <Section title="Opened by day" note="last 14 days">
        {detail && detail.opens > 0 ? (
          <Bars
            data={detail.opensByDay}
            series={[
              { key: "opened", label: "Opened" },
              { key: "withProblems", label: "Opened with problems", color: "var(--ds-role-tertiary)" },
            ]}
            height={160}
          />
        ) : (
          <Empty title="Not opened from MacBolt yet" body="Each time this space is opened from MacBolt it is counted here, by day." />
        )}
      </Section>
      {detail && detail.history.length > 0 ? (
        <Section title="Every opening" note={`latest ${detail.history.length}`}>
          <DataTable rows={detail.history} columns={historyColumns} rowKey={(o) => o.at} rowTo={() => "/activity"} tone={(o) => (o.failed > 0 ? "warn" : undefined)} searchable={false} />
        </Section>
      ) : null}
      {detail && detail.plan.some((s) => s.desktopNote) ? (
        <Section title="Desktop notes">
          {[...new Set(detail.plan.map((s) => s.desktopNote).filter(Boolean))].map((note) => (
            <div key={note} className="border-b border-hair px-4 py-1 text-warn">
              {note}
            </div>
          ))}
        </Section>
      ) : null}
      <Section title="Stored as">
        <FieldTable
          rows={[
            { field: "Id", value: <Mono>{initial.id}</Mono> },
            { field: "File", value: <Mono>{detail?.file ?? "spaces.json, once saved"}</Mono> },
            ...(initial.created ? [{ field: "Created", value: fmt.dateTime(initial.created) }] : []),
            ...(initial.updated ? [{ field: "Changed", value: fmt.dateTime(initial.updated) }] : []),
          ]}
        />
      </Section>
    </>
  );

  return (
    <Page
      title={title}
      crumbs={CRUMBS}
      sub={`${draft.projects.length ? draft.projects.map(nameOf).join(", ") : "No project yet"} · ${onCount} of ${draft.items.length} items open together`}
    >
      <Split main={main} side={side} />
    </Page>
  );
}
