import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Switch } from "@/components/ui/switch";
import { useSetAsContext } from "@/app/context-action";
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
import { SourceLink, useFilters } from "@/routes/planning/shared";
import { ItemsTable } from "./items";
import { RUNNING_NOW, SETUP, WHAT_OPENS, spacePath } from "./list";
import { EditButton, Pick, Quiet, TextBox } from "./parts";
import {
  ACCOUNT_ID,
  KIND_LABEL,
  SIGNIN_LABEL,
  accountPath,
  activityDayPath,
  desktopText,
  nameOf,
  type Item,
  type Opened,
  type OpenedStep,
  type Options,
  type Proc,
  type Signin,
  type Space,
  type SpaceDetail,
  type Step,
} from "./types";

const CRUMBS = [{ to: "/spaces", label: "Spaces" }];
const FALLBACK_SIGNINS = ["gh", "vercel", "supabase"];

/** `/spaces/:id`: one space, everything it opens, and the editor for it. `/spaces/new` starts an empty one. */
export function SpaceScreen() {
  const id = useSpaceId();
  return id === "new" ? <NewSpace /> : <SavedSpace key={id} id={id} />;
}

/**
 * The space id in the address. It is read from the raw path and decoded once: the router's own param is
 * decoded twice for some ids, so a folder named "x%2Fy" would turn into another id.
 */
function useSpaceId(): string {
  const param = useParams().id;
  const { pathname } = useLocation();
  const raw = /^\/spaces\/([^/]+)\/?$/.exec(pathname)?.[1];
  if (raw !== undefined) {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return param ?? "";
}

function NewSpace() {
  const context = useUi((s) => s.context);
  // The work context seeds the new space once. Following it later would throw away what was typed.
  const [initial] = useState<Space>(() => ({ id: "new", name: "", kind: "custom", projects: context?.projects ?? [], items: [], folders: [], signins: [], created: null, updated: null }));
  return <Editor initial={initial} detail={null} />;
}

function SavedSpace({ id }: { id: string }) {
  const q = useCall<SpaceDetail>("spaces.get", { id });
  if (q.isLoading || q.error || !q.data) {
    return (
      <Page title="Space" crumbs={CRUMBS}>
        {q.error ? <Problem title="This space could not be read" error={q.error} retry={() => q.refetch()} /> : <Loading what="Reading this space" />}
        {q.error ? <Empty title="It may have been deleted, its project moved, or spaces.json may need repair" action={{ label: "Go to Spaces", kind: "nav", to: "/spaces", tone: "primary" }} /> : null}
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
  /** The signed-in account, for sign-in rows the tool reported one for. */
  account?: string;
  state: ReactNode;
  stateText: string;
  tone?: Tone;
  to?: string;
  suggested?: ActionDef;
  action?: ReactNode;
}

/** Keeps a click on a control inside a clickable row from opening the row. */
function Keep({ children }: { children: ReactNode }) {
  return <span onClick={(e) => e.stopPropagation()}>{children}</span>;
}

const OUTCOME: Record<string, { word: string; tone: Tone }> = {
  opened: { word: "Opened", tone: "go" },
  left: { word: "Left as it was", tone: "none" },
  skipped: { word: "Skipped", tone: "warn" },
  failed: { word: "Failed", tone: "stop" },
};
const outcomeOf = (r: OpenedStep) => (r.ok && !r.skipped ? "opened" : r.ok ? "left" : r.skipped ? "skipped" : "failed");

function Editor({ initial, detail }: { initial: Space; detail: SpaceDetail | null }) {
  const navigate = useNavigate();
  const { pathname, hash } = useLocation();
  const filters = useFilters();
  const [draft, setDraft] = useState<Space>(initial);
  const [selected, setSelected] = useState<string[]>([]);
  const [folder, setFolder] = useState("");
  // A Remove button that removes its own row takes the focus with it: send it to the control that adds one back.
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (!refocus.current) return;
    document.querySelector<HTMLElement>(refocus.current)?.focus();
    refocus.current = null;
  }, [draft]);
  const isNew = initial.id === "new";
  const dirty = !same(draft, initial);
  // One click makes this space the header's context (or clears it when it already is). A space not yet saved has none.
  // A project's own space is that project in the context list, so it sets the project.
  const projectSpace = initial.kind === "project" && initial.projects.length === 1 ? initial.projects[0] : null;
  const contextAction = useSetAsContext(isNew ? null : projectSpace ? { kind: "project", id: projectSpace } : { kind: "space", id: initial.id });
  const optionsQ = useCall<Options>("spaces.options", { projects: draft.projects }, { staleTime: 30_000 });
  const options = optionsQ.data;
  const signedQ = useCall<{ signins: Signin[]; cachedAt?: string | null }>("spaces.signins", {}, { staleTime: 60_000, retry: false });
  const signed = signedQ.data?.signins ?? detail?.signins ?? [];
  const signinNames = options?.signins.map((s) => s.name) ?? FALLBACK_SIGNINS;
  const signinLabel = (name: string) => options?.signins.find((s) => s.name === name)?.label ?? SIGNIN_LABEL[name] ?? name;

  // A link from the list lands on one part of this screen: `#what-opens`, `#running-now`, `#setup`, `#space-item-<id>`.
  useEffect(() => {
    if (!hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: "start" });
  }, [hash]);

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
  const here = isNew ? "/spaces/new" : spacePath(initial.id);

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
  // A copy is made from what is stored, so unsaved edits would be left behind.
  const duplicate: ActionDef = { label: "Duplicate", kind: "change", cmd: "spaces.duplicate", args: { id: initial.id }, disabled: isNew || dirty, reason: isNew ? "Save the space first" : "Save your changes first" };
  const remove: ActionDef = {
    label: initial.kind === "project" ? "Reset to default" : "Delete space",
    kind: "change",
    cmd: "spaces.delete",
    args: { id: initial.id },
    tone: "stop",
  };
  const openFile = (path: string, label = "Open file"): ActionDef => ({ label, kind: "change", cmd: "inspect.open", args: { path } });

  // ----- Details -----
  const projectChoices = (options?.projects ?? []).filter((p) => !draft.projects.includes(p.project)).map((p) => ({ value: p.project, label: `${p.projectName}  (${p.shown})`, title: p.project }));
  const removeProject = (path: string) => {
    refocus.current = 'select[aria-label="Add a project"]';
    setDraft({ ...draft, projects: draft.projects.filter((p) => p !== path), items: draft.items.map((i) => (i.project === path ? { ...i, project: null } : i)) });
  };
  const kindText = initial.kind === "custom" ? "Named space" : detail?.saved ? "Project space, changed from the default" : detail?.source === "workspaces.json" ? "Project space, read from the Mac app's plan" : "Project space, default";
  /** Where a stored field really comes from: the saved file, the Mac app's plan, or nothing yet. */
  const storedIn = detail?.saved || detail?.source === "workspaces.json" ? detail.file : null;
  const source = (field: string): ReactNode => {
    if (isNew) return "Not saved yet";
    if (!detail) return undefined;
    if (storedIn) return <SourceLink source={`${storedIn} · ${detail.source === "workspaces.json" ? "the Mac app's plan" : field}`} action={openFile(storedIn, `Open ${nameOf(storedIn)}`)} />;
    return "Computed from the project folder";
  };
  const desk = detail?.desktops ?? options?.desktops;
  const onDesktops = [...new Set(draft.items.filter((i) => i.on).map((i) => (i.desktop > 0 ? desktopText(i.desktop) : "the current Desktop")))];
  const lastOpenedTo = detail?.lastOpened ? activityDayPath(detail.lastOpened) : undefined;
  const fields: FieldRow[] = [
    {
      field: "Name",
      value: <TextBox label="Space name" value={draft.name} placeholder="Name it in your own words" className="h-7 w-full max-w-72 text-sm" onChange={(name) => setDraft({ ...draft, name })} />,
      source: source("name"),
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
          <Pick label="Add a project" value="" pending={optionsQ.isLoading} choices={[{ value: "", label: "Add a project" }, ...projectChoices]} onChange={(p) => p && setDraft({ ...draft, projects: [...draft.projects, p] })} />
        </span>
      ),
      source: source("projects"),
    },
    { field: "Kind", value: kindText, source: isNew ? "Not saved yet" : storedIn ? <SourceLink source={storedIn} action={openFile(storedIn, `Open ${nameOf(storedIn)}`)} /> : "Computed from the project folder" },
    { field: "Items", value: String(draft.items.length), source: source("items") },
    { field: "Switched on", value: onCount ? String(onCount) : "None", source: source("items") },
    {
      field: "Opens on",
      value: onCount ? onDesktops.join(", ") : <Quiet>No item is on</Quiet>,
      source: source("items"),
    },
    {
      field: "Last opened",
      value: detail?.lastOpened ? lastOpenedTo ? <Go to={lastOpenedTo}>{fmt.dateTime(detail.lastOpened)}</Go> : fmt.dateTime(detail.lastOpened) : <Quiet>Never from MacBolt</Quiet>,
      source: !detail ? "Not saved yet" : detail.storeExists === false ? "spaces.json, once a space is opened" : <SourceLink source={`${detail.file.replace(/[^/]+$/, "spaces.json")} · opened`} action={openFile(detail.file.replace(/[^/]+$/, "spaces.json"), "Open spaces.json")} />,
    },
    {
      field: "How long ago",
      value: detail?.lastOpened ? fmt.ago(detail.lastOpened) : <Quiet>Never</Quiet>,
      source: detail ? `${detail.file.replace(/[^/]+$/, "spaces.json")} · opened` : "Not saved yet",
    },
    {
      field: "Times opened",
      value: detail ? (detail.opens ? String(detail.opens) : <Quiet>0</Quiet>) : <Quiet>0</Quiet>,
      source: detail ? `${detail.file.replace(/[^/]+$/, "spaces.json")} · opened` : "Not saved yet",
    },
    {
      field: "Desktops on this Mac",
      value: desk ? (desk.count != null ? String(desk.count) : <Quiet>Unknown</Quiet>) : <Quiet>Not read yet</Quiet>,
      source: detail?.desktopsSource ?? "defaults export com.apple.spaces",
    },
    {
      field: "Switchable by shortcut",
      value: desk ? (desk.shortcuts.length ? desk.shortcuts.map((n) => `Desktop ${n}`).join(", ") : <Quiet>None: everything opens on the current Desktop</Quiet>) : <Quiet>Not read yet</Quiet>,
      source: "defaults export com.apple.symbolichotkeys",
    },
    {
      field: "Terminals open in",
      value: detail?.terminalApp ?? options?.terminalApp ?? "",
      source: detail?.settingsFile ? <SourceLink source={`${detail.settingsFile} · terminalApp`} action={openFile(detail.settingsFile, "Open settings.json")} /> : "settings.json · terminalApp",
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
    // The core matched this very item to a live process (the same match that makes Open leave it alone).
    const pid = step?.runningPid ?? null;
    const live = pid != null;
    const name = step?.label ?? `${KIND_LABEL[item.kind]} ${item.target}`.trim();
    const itemAt = `${here}#space-item-${item.id}`;
    setupRows.push({
      key: `start-${item.id}`,
      name,
      on: (
        <Keep>
          <Switch
            size="sm"
            aria-label={`${name} starts with the space`}
            checked={item.on}
            onCheckedChange={(on) => setDraft({ ...draft, items: draft.items.map((i) => (i.id === item.id ? { ...i, on } : i)) })}
          />
        </Keep>
      ),
      kind: "Starts",
      project: item.project,
      detail: step?.command ?? "Save to see the command",
      state: live ? (
        <Go to={`/running/${pid}`} className="no-underline">
          <Status tone="go">Running now</Status>
        </Go>
      ) : !step ? (
        <Quiet>Save to check</Quiet>
      ) : step.ready ? (
        <Quiet>Not running</Quiet>
      ) : (
        <Status tone="warn">{step.problem ?? "Missing"}</Status>
      ),
      stateText: live ? "Running now" : step?.problem ?? "Not running",
      tone: step && !step.ready && item.on ? "warn" : undefined,
      to: live ? `/running/${pid}` : itemAt,
      suggested: live
        ? { label: "See process", kind: "nav", to: `/running/${pid}`, subject: name }
        : step && !step.ready
          ? { label: "Fix in What opens", kind: "nav", to: itemAt, subject: name }
          : {
              label: "Start only this",
              kind: "launch",
              cmd: "spaces.launch",
              args: { id: initial.id, only: [item.id] },
              project: item.project ?? firstProject,
              refresh: ["spaces", "running", "sessions"],
              disabled: !!launchBlocked || !step,
              reason: launchBlocked ?? "Save to check it first",
              subject: name,
            },
    });
  }
  for (const p of draft.projects) {
    const known = detail?.access.find((a) => a.folder === p);
    const missing = known ? !known.exists : false;
    const stranger = known ? !known.known : false;
    // Added to the draft but not saved: nothing has been checked or given yet.
    const unchecked = !known;
    const shown = options?.projects.find((x) => x.project === p)?.shown ?? known?.shown ?? p;
    setupRows.push({
      key: `project-${p}`,
      name: shown,
      on: <Quiet>Always</Quiet>,
      kind: "Folder access",
      project: p,
      detail: "Project folder. Sessions may read and change it",
      state: missing ? <Status tone="warn">Missing on this Mac</Status> : stranger ? <Status tone="warn">Not one of your projects</Status> : unchecked ? <Quiet>Save to check</Quiet> : <Quiet>Given to sessions</Quiet>,
      stateText: missing ? "Missing on this Mac" : stranger ? "Not one of your projects" : unchecked ? "Save to check" : "Given to sessions",
      tone: missing || stranger ? "warn" : undefined,
      to: `/projects/${fmt.enc(p)}`,
      suggested: stranger ? { label: "Choose code folders", kind: "nav", to: "/settings", subject: shown } : { label: "Open project", kind: "nav", to: `/projects/${fmt.enc(p)}`, subject: shown },
    });
  }
  const folderProject = (f: string) =>
    (options?.projects ?? [])
      .map((x) => x.project)
      .filter((p) => f === p || f.startsWith(`${p}/`))
      .sort((a, b) => b.length - a.length)[0];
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
      stateText: !known ? "Save to check" : known.exists ? "Given to sessions" : "Missing on this Mac",
      tone: known?.exists === false ? "warn" : undefined,
      // A folder inside one of your projects goes to that project; any other folder can be shown in the Finder.
      to: folderProject(f) ? `/projects/${fmt.enc(folderProject(f)!)}` : undefined,
      action: (
        <span className="inline-flex items-center gap-1">
          {known?.exists ? <ActionButton action={{ label: "Show in Finder", kind: "launch", cmd: "inspect.reveal", args: { path: f }, refresh: [], subject: known.shown }} /> : null}
          <EditButton label="Remove" title={`Remove folder ${f}`} onClick={() => {
              refocus.current = 'input[aria-label="Folder to give sessions access to"]';
              setDraft({ ...draft, folders: draft.folders.filter((x) => x !== f) });
            }}
          />
        </span>
      ),
    });
  }
  for (const name of signinNames) {
    const label = signinLabel(name);
    const expected = draft.signins.includes(name);
    const live = signed.find((s) => s.name === name);
    const word = !live || live.state === "unknown" ? "Not checked" : live.state === "signedIn" ? "Signed in" : live.state === "signedOut" ? "Signed out" : "Not installed";
    const bad = expected && !!live && (live.state === "signedOut" || live.state === "notInstalled");
    const account = accountPath(name);
    const suggested: ActionDef =
      live?.state === "signedOut"
        ? { label: "Sign in", kind: "launch", cmd: "accounts.signIn", args: { id: ACCOUNT_ID[name] ?? name }, tone: expected ? "primary" : "plain", refresh: ["spaces", "accounts"], subject: label }
        : live?.state === "notInstalled"
          ? { label: "See how to install", kind: "nav", to: account, tone: expected ? "primary" : "plain", subject: label }
          : { label: "See account", kind: "nav", to: account, subject: label };
    setupRows.push({
      key: `signin-${name}`,
      name: label,
      on: (
        <Keep>
          <Switch
            size="sm"
            aria-label={`This space expects ${label} to be signed in`}
            checked={expected}
            onCheckedChange={(on) => setDraft({ ...draft, signins: on ? [...draft.signins, name] : draft.signins.filter((s) => s !== name) })}
          />
        </Keep>
      ),
      kind: "Sign-in",
      project: null,
      detail: live?.check ? `Checked with ${live.check}` : `${name} command-line tool`,
      account: live?.account ?? undefined,
      state: <Status tone={live?.state === "signedIn" ? "go" : bad ? "warn" : "none"}>{word}</Status>,
      stateText: word,
      tone: bad ? "warn" : undefined,
      to: account,
      suggested,
    });
  }
  const setupColumns: Column<SetupRow>[] = [
    { key: "name", header: "Item", value: (r) => r.name, cell: (r) => (r.to ? <Go to={r.to}>{r.name}</Go> : r.name) },
    { key: "suggested", header: "Suggested", plain: true, cell: (r) => (r.suggested ? <ActionButton action={r.suggested} /> : (r.action ?? null)) },
    { key: "on", header: "On", plain: true, cell: (r) => r.on },
    { key: "kind", header: "Kind", value: (r) => r.kind },
    { key: "project", header: "Project", value: (r) => (r.project ? nameOf(r.project) : ""), cell: (r) => (r.project ? <Go to={`/projects/${fmt.enc(r.project)}`}>{nameOf(r.project)}</Go> : <Quiet>Whole space</Quiet>) },
    { key: "detail", header: "Detail", value: (r) => r.detail, mono: true },
    { key: "account", header: "Account", value: (r) => r.account ?? "", mono: true, hideBlank: true },
    { key: "state", header: "State", value: (r) => r.stateText, cell: (r) => r.state },
  ];
  const addFolder = () => {
    const f = folder.trim();
    if (!f || draft.folders.includes(f)) return;
    setDraft({ ...draft, folders: [...draft.folders, f] });
    setFolder("");
  };
  const checkSignins: ActionDef = { label: "Check sign-ins again", kind: "change", cmd: "spaces.signins", args: { refresh: true }, refresh: ["spaces"] };
  const signinNote = signedQ.error ? (
    <span role="alert" className="text-stop">
      Sign-ins could not be checked: {signedQ.error instanceof Error ? signedQ.error.message : String(signedQ.error)}
    </span>
  ) : signedQ.data?.cachedAt ? (
    `sign-ins checked ${fmt.ago(signedQ.data.cachedAt)}`
  ) : detail?.signinsCachedAt ? (
    `sign-ins checked ${fmt.ago(detail.signinsCachedAt)}`
  ) : null;

  // ----- Running and history -----
  const runColumns: Column<Proc>[] = [
    { key: "command", header: "Process", value: (p) => p.command },
    { key: "suggested", header: "Suggested", plain: true, cell: (p) => <ActionButton action={{ label: "See process", kind: "nav", to: `/running/${p.pid}`, subject: `${p.command} ${p.pid}` }} /> },
    { key: "kind", header: "Kind", value: (p) => (p.kind === "agent" ? "Agent" : "Server") },
    { key: "port", header: "Port", value: (p) => p.ports.join(", "), mono: true },
    { key: "project", header: "Project", value: (p) => p.projectName, cell: (p) => <Go to={`/projects/${fmt.enc(p.project)}`}>{p.projectName}</Go> },
    { key: "cwd", header: "Folder", value: (p) => p.cwd, mono: true },
    { key: "pid", header: "PID", value: (p) => p.pid, mono: true, align: "right" },
  ];
  const openingTo = (o: Opened) => `${here}?opening=${encodeURIComponent(o.at)}`;
  const historyColumns: Column<Opened>[] = [
    {
      key: "at",
      header: "Opened",
      value: (o) => o.at,
      cell: (o) => {
        const to = activityDayPath(o.at);
        return to ? <Go to={to}>{fmt.dateTime(o.at)}</Go> : fmt.dateTime(o.at);
      },
    },
    { key: "steps", header: "Things", value: (o) => o.steps, align: "right", cell: (o) => <Go to={openingTo(o)}>{o.steps}</Go> },
    { key: "failed", header: "Problems", value: (o) => o.failed, align: "right", cell: (o) => (o.failed > 0 ? <Go to={openingTo(o)}>{o.failed}</Go> : <span className="text-mute/60">0</span>) },
    { key: "scope", header: "Scope", value: (o) => (o.partial ? "Selected items" : "Whole space") },
  ];
  const openingAt = filters.get("opening");
  const opening = openingAt ? detail?.history.find((o) => o.at === openingAt) : undefined;
  const resultColumns: Column<OpenedStep>[] = [
    { key: "label", header: "Step", value: (r) => r.label },
    { key: "outcome", header: "Outcome", value: (r) => OUTCOME[outcomeOf(r)].word, cell: (r) => <Status tone={OUTCOME[outcomeOf(r)].tone}>{OUTCOME[outcomeOf(r)].word}</Status> },
    { key: "message", header: "Detail", value: (r) => r.message },
  ];
  const problemsTone = (r: OpenedStep): Tone | undefined => (r.ok ? undefined : r.skipped ? "warn" : "stop");

  const main = (
    <>
      {detail && !detail.available ? (
        <Empty
          title={detail.reason ?? "Saved spaces could not be read"}
          body={`${detail.fix ?? ""}. This default space can be seen but not saved or opened until the file is repaired.`}
          action={openFile(detail.file.replace(/[^/]+$/, "spaces.json"), "Open spaces.json")}
        />
      ) : null}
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
      <Section title="Space" note={storedIn ? `every field saves to ${nameOf(detail?.file.replace(/[^/]+$/, "spaces.json") ?? "spaces.json")}` : "saving writes spaces.json"}>
        <FieldTable rows={fields} />
      </Section>
      <div id={WHAT_OPENS}>
        <Section title="What opens" note="opens in this order · switch a row off to keep it without opening it · Option and the arrow keys move a row">
          {optionsQ.error ? <Problem title="The choices for the editor could not be read" error={optionsQ.error} retry={() => optionsQ.refetch()} /> : null}
          <ItemsTable draft={draft} options={options} pending={optionsQ.isLoading} stepOf={stepOf} selected={selected} onSelect={setSelected} onChange={(items) => setDraft({ ...draft, items })} />
        </Section>
      </div>
      <Section title="Launch order" note={onCount ? "left to right · one row per Desktop · amber cannot open as it is" : undefined}>
        {onCount === 0 ? (
          <Empty title="Nothing is switched on" body="Switch on at least one item above to see the order it opens in." />
        ) : (
          <Flow
            nodes={flow.nodes}
            edges={flow.edges}
            height={44 + flow.rows * 76}
            onPick={(id) => document.getElementById(`space-item-${id}`)?.scrollIntoView?.({ block: "center" })}
          />
        )}
      </Section>
      <div id={SETUP}>
        <Section
          title="Starts, folder access and sign-ins"
          note={signinNote ?? "what the space starts, what its sessions may touch, and what should be signed in before it opens"}
          actions={signedQ.error || signedQ.data ? [checkSignins] : undefined}
        >
          <DataTable id="space.setup" rows={setupRows} columns={setupColumns} rowKey={(r) => r.key} rowTo={(r) => r.to} tone={(r) => r.tone} searchable={false} />
          <div className="flex flex-wrap items-center gap-2 border-b border-hair px-4 py-1.5">
            <TextBox label="Folder to give sessions access to" value={folder} placeholder="~/Documents/notes" className="w-full max-w-72" mono onChange={setFolder} onEnter={addFolder} />
            <EditButton label="Add folder" disabled={!folder.trim()} onClick={addFolder} />
            <span className="text-xs text-mute">A folder inside your home folder. Checked when you save.</span>
          </div>
        </Section>
      </div>
    </>
  );

  const side = (
    <>
      <div id={RUNNING_NOW}>
        <Section
          title="Running now"
          note={running.length ? `${running.length} from this space` : undefined}
          actions={running.length ? [{ label: "Stop space", kind: "change", cmd: "spaces.stop", args: { id: initial.id }, tone: "stop", refresh: ["spaces", "running", "sessions"] }] : undefined}
        >
          <DataTable id="space.running"
            rows={running}
            columns={runColumns}
            rowKey={(p) => String(p.pid)}
            rowTo={(p) => `/running/${p.pid}`}
            tone={() => "go"}
            searchable={false}
            empty={{ title: "Nothing from this space is running", body: "Servers and agents running in its projects show up here, however they were started.", action: isNew ? undefined : open }}
          />
        </Section>
      </div>
      <Section title="Opened by day" note={detail && detail.opens > 0 ? "last 14 days · click a day to see it in Activity" : "last 14 days"}>
        {detail && detail.opens > 0 ? (
          <Bars
            data={detail.opensByDay}
            series={[
              { key: "opened", label: "Opened" },
              { key: "withProblems", label: "Opened with problems" },
            ]}
            height={160}
            onPick={(d) => {
              const to = activityDayPath(String(d.day));
              if (to) navigate(to);
            }}
          />
        ) : (
          <Empty title="Not opened from MacBolt yet" body="Each time this space is opened from MacBolt it is counted here, by day." />
        )}
      </Section>
      {detail && detail.history.length > 0 ? (
        <Section title="Every opening" note={`latest ${detail.history.length} · click one to see how each step went`}>
          <DataTable id="space.history" rows={detail.history} columns={historyColumns} rowKey={(o) => o.at} rowTo={openingTo} tone={(o) => (o.failed > 0 ? "warn" : undefined)} searchable={false} />
        </Section>
      ) : null}
      {openingAt ? (
        <Section
          title={opening ? `Opening on ${fmt.dateTime(opening.at)}` : "Opening"}
          note={opening ? `${opening.steps} steps · ${opening.failed} problems · ${opening.partial ? "selected items" : "whole space"}` : undefined}
          actions={[{ label: "Show every opening", kind: "nav", to: here }]}
        >
          {!opening ? (
            <Empty title="No opening was recorded at that time" body="It may be older than the latest 30 kept here." />
          ) : (
            <DataTable id="space.opening"
              rows={opening.results ?? []}
              columns={resultColumns}
              rowKey={(r) => r.id}
              rowTo={(r) => `${here}#space-item-${r.id}`}
              tone={problemsTone}
              searchable={false}
              empty={{ title: "The steps of this opening were not kept", body: "MacBolt keeps how each step went for openings from now on; this one only has its counts." }}
            />
          )}
        </Section>
      ) : null}
      {detail && detail.plan.some((s) => s.desktopNote) ? (
        <Section title="Desktop notes" note={detail.desktopsSource ? <Mono>{detail.desktopsSource}</Mono> : undefined}>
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
            { field: "Id", value: <Mono>{initial.id}</Mono>, source: storedIn ? <SourceLink source={storedIn} action={openFile(storedIn, `Open ${nameOf(storedIn)}`)} /> : "Not saved yet" },
            {
              field: "File",
              value: <Mono>{storedIn ?? "spaces.json, once saved"}</Mono>,
              source: storedIn ? (detail?.source === "workspaces.json" ? "The Mac app's plan; MacBolt reads it and never writes it" : "Saved by MacBolt") : undefined,
              action: storedIn ? openFile(storedIn, `Open ${nameOf(storedIn)}`) : undefined,
            },
            ...(initial.created ? [{ field: "Created", value: fmt.dateTime(initial.created), source: storedIn ? `${storedIn} · created` : undefined }] : []),
            ...(initial.updated ? [{ field: "Changed", value: fmt.dateTime(initial.updated), source: storedIn ? `${storedIn} · updated` : undefined }] : []),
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
      actions={isNew ? undefined : [contextAction]}
    >
      <Split id={pathname} main={main} side={side} />
    </Page>
  );
}
