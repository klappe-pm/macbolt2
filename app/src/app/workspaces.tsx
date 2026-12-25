import { useEffect, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { Check, Copy, Ellipsis, LayoutPanelLeft, Pencil, Play, Save, SlidersHorizontal, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { call, useCall, type ActionResult, type Preview } from "@/lib/api";
import { tildePath, useContextList, useRunAction, type ActionDef } from "@/lib/actions";
import { DEFAULT_LAYOUT, layoutOf, useUi, type Layout, type TableSettings, type WorkContext } from "@/lib/store";
import { ActionButton } from "@/components/bolt/primitives";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CommandGroup, CommandItem } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { SIDEBAR_MAX, SIDEBAR_MIN } from "./sidebar-resize";

/** One session a workspace starts: a saved setup, in a project when one is named (else the setup's folder, then the context's). */
export interface SetupRef {
  setup: string;
  project?: string | null;
}

/** One saved arrangement of the window, as `workspaces.list` returns it. */
export interface Workspace {
  id: string;
  name: string;
  /** Whatever the file holds. It is user-editable JSON: `cleanLayout` makes a `Layout` of it before anything applies it. */
  layout: Partial<Layout>;
  /** What the workspace is for and what opening it starts. Switching applies only the layout; opening is its own action. */
  context?: WorkContext | null;
  /** Space ids to open, in order (`spaces.launch`). */
  spaces?: string[];
  /** Sessions to start after the spaces (`sessions.new`). */
  setups?: SetupRef[];
  /** The screen to show once opened. */
  screen?: string | null;
  created?: string;
  updated?: string;
}

/** True when opening the workspace would start something. */
export function hasLaunch(ws: Pick<Workspace, "spaces" | "setups"> | null | undefined): boolean {
  return !!ws && (ws.spaces?.length ?? 0) + (ws.setups?.length ?? 0) > 0;
}

/** "2 spaces and 1 session", as the core words it. */
export function launchWords(ws: Pick<Workspace, "spaces" | "setups">): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const s = ws.spaces?.length ?? 0;
  const k = ws.setups?.length ?? 0;
  if (!s && !k) return "nothing to open";
  if (!k) return n(s, "space", "spaces");
  if (!s) return n(k, "session", "sessions");
  return `${n(s, "space", "spaces")} and ${n(k, "session", "sessions")}`;
}

interface WorkspacesAnswer {
  version?: number;
  workspaces: Workspace[];
  /** The workspace the window was last arranged from. */
  last?: string | null;
}

export const HELP =
  "A workspace is how this window is arranged: context, sidebar, panel sizes and columns. It can also name the spaces to open and the sessions to start, which Open workspace runs after a preview.";

export function useWorkspaces() {
  return useCall<WorkspacesAnswer>("workspaces.list", {}, { retry: false, staleTime: 30_000 });
}

/** The id of the workspace a `workspaces.save` answer holds, wherever the core put it. */
export function savedId(result: ActionResult | undefined): string | undefined {
  if (!result) return undefined;
  const ws = result.workspace as { id?: unknown } | undefined;
  if (ws && typeof ws.id === "string") return ws.id;
  return typeof result.id === "string" ? result.id : undefined;
}

// ---- Making a Layout of a saved one -------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown, fallback: string[]): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback);
const numbers = (v: unknown): Record<string, number> =>
  isRecord(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]))) : {};

/**
 * A `Layout` built from a saved workspace's `layout`, key by key. The file is user-editable JSON (and `boltctl
 * workspaces.save` takes anything), so only the known keys come through, each with the right shape or its default,
 * and the sidebar width is kept between the handle's limits. Nothing else in the file reaches the store.
 */
export function cleanLayout(raw: unknown): Layout {
  const r = isRecord(raw) ? raw : {};
  const d = DEFAULT_LAYOUT;
  let context: WorkContext | null = null;
  const c = r.context;
  if (isRecord(c) && (c.kind === "space" || c.kind === "project") && typeof c.id === "string" && typeof c.name === "string") {
    context = { kind: c.kind, id: c.id, name: c.name, projects: strings(c.projects, []) };
  }
  const width = typeof r.sidebarWidth === "number" && Number.isFinite(r.sidebarWidth) ? Math.round(r.sidebarWidth) : d.sidebarWidth;
  const splits: Layout["splits"] = {};
  if (isRecord(r.splits)) for (const [id, v] of Object.entries(r.splits)) if (isRecord(v)) splits[id] = numbers(v);
  const tables: Layout["tables"] = {};
  if (isRecord(r.tables)) {
    for (const [id, v] of Object.entries(r.tables)) {
      if (!isRecord(v)) continue;
      const t: TableSettings = {};
      if (v.order !== undefined) t.order = strings(v.order, []);
      if (v.hidden !== undefined) t.hidden = strings(v.hidden, []);
      if (v.widths !== undefined) t.widths = numbers(v.widths);
      tables[id] = t;
    }
  }
  return {
    context,
    filterToContext: bool(r.filterToContext, d.filterToContext),
    sidebarCollapsed: bool(r.sidebarCollapsed, d.sidebarCollapsed),
    sidebarWidth: Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, width)),
    closedGroups: strings(r.closedGroups, d.closedGroups),
    openSubs: strings(r.openSubs, d.openSubs),
    splits,
    tables,
    screen: typeof r.screen === "string" && r.screen.startsWith("/") ? r.screen : undefined,
  };
}

/** The arrangement to save: everything in the store plus the screen that is open now, with its filters. */
function currentLayout(screen: string): Layout {
  return { ...layoutOf(useUi.getState()), screen };
}

// ---- Switching ----------------------------------------------------------------------------------

/**
 * The workspace the window is arranged from, checked against the saved list: `gone` when a settled list no longer
 * has it (deleted by boltctl or another window), `loaded` when it is there to save to.
 */
function useLoadedWorkspace() {
  const workspaceId = useUi((s) => s.workspaceId);
  const workspaceName = useUi((s) => s.workspaceName);
  const dirty = useUi((s) => s.dirty);
  const query = useWorkspaces();
  const list = query.data?.workspaces ?? [];
  const gone = !!workspaceId && !!query.data && !query.isFetching && !list.some((ws) => ws.id === workspaceId);
  const loaded = !!workspaceId && !!workspaceName && !gone;
  return { workspaceId, workspaceName, dirty, gone, loaded, list, query };
}

/** A switch that is waiting on the question "the current workspace has unsaved changes; save them first?". */
const usePendingSwitch = create<{ pending: Workspace | null; setPending: (ws: Workspace | null) => void }>()((set) => ({
  pending: null,
  setPending: (pending) => set({ pending }),
}));

/**
 * Whether the header's workspace menu is open, and which name field takes the focus when it opens. The palette opens
 * it for the actions that need a name typed (Rename, Save as new), so those run through the menu's own buttons.
 */
export const useWorkspaceMenu = create<{
  open: boolean;
  focus: "rename" | "saveAs" | null;
  /** When the palette opened it: the palette closing hands the focus back for a moment, which must not close the menu. */
  shownAt: number;
  setOpen: (open: boolean) => void;
  show: (focus: "rename" | "saveAs") => void;
}>()((set) => ({
  open: false,
  focus: null,
  shownAt: 0,
  setOpen: (open) => set(open ? { open } : { open, focus: null }),
  show: (focus) => set({ open: true, focus, shownAt: Date.now() }),
}));

/** The workspace whose Edit workspace sheet is open, if any. The header menu and the palette open it. */
export const useWorkspaceEditor = create<{ id: string | null; show: (id: string) => void; close: () => void }>()((set) => ({
  id: null,
  show: (id) => set({ id }),
  close: () => set({ id: null }),
}));

/** The workspace whose Open workspace preview is showing, if any. The header menu, the palette and the switch prompt open it. */
export const useOpenWorkspace = create<{
  target: { id: string; name: string } | null;
  /** Bumped on each show, so asking for the same workspace again reads a fresh preview. */
  at: number;
  show: (ws: { id: string; name: string }) => void;
  close: () => void;
}>()((set) => ({
  target: null,
  at: 0,
  show: (ws) => set({ target: { id: ws.id, name: ws.name }, at: Date.now() }),
  close: () => set({ target: null }),
}));

/**
 * Switches to a saved workspace: applies its (cleaned) layout and goes to its screen, if it names one.
 * When the arrangement has unsaved changes the switch waits for the prompt the header draws, so nothing is lost without asking.
 * Both the header and the palette switch through here.
 */
function useSwitch() {
  const applyWorkspace = useUi((s) => s.applyWorkspace);
  const setPending = usePendingSwitch((s) => s.setPending);
  const { dirty, workspaceId } = useLoadedWorkspace();
  const navigate = useNavigate();
  const apply = (ws: Workspace) => {
    const layout = cleanLayout(ws.layout);
    applyWorkspace(ws.id, ws.name, layout);
    if (layout.screen) navigate(layout.screen);
  };
  // Any changed arrangement is asked about: one with no workspace to save to (none loaded, or deleted elsewhere) can
  // still be saved as a new one first. A workspace that opens things is asked about too, so "Switch and open" is
  // offered; a switch on its own never launches anything.
  const guarded = (ws: Workspace) => {
    if (dirty || (hasLaunch(ws) && ws.id !== workspaceId)) setPending(ws);
    else apply(ws);
  };
  return { apply, guarded };
}

/** The saves. Both go through the launch guard and the confirm step, like every change. Each answers true when it saved. */
function useSaves() {
  const run = useRunAction();
  const queryClient = useQueryClient();
  const markSaved = useUi((s) => s.markSaved);
  const { pathname, search } = useLocation();
  const screen = pathname + search;
  const finish = (result: ActionResult | undefined, fallbackId: string | undefined, name: string) => {
    if (!result?.done || result.ok === false || result.dryRun) return false;
    const id = savedId(result) ?? fallbackId;
    if (id) markSaved(id, name);
    void queryClient.invalidateQueries({ queryKey: ["workspaces"] });
    return true;
  };
  return {
    save: async (id: string, name: string) => {
      const result = await run({
        label: "Save workspace",
        kind: "change",
        cmd: "workspaces.save",
        args: { id, name, layout: currentLayout(screen) },
        refresh: ["workspaces"],
      });
      return finish(result, id, name);
    },
    saveAs: async (name: string) => {
      const result = await run({
        label: "Save as new workspace",
        kind: "change",
        cmd: "workspaces.save",
        args: { name, layout: currentLayout(screen) },
        refresh: ["workspaces"],
      });
      return finish(result, undefined, name);
    },
  };
}

/**
 * The question before a switch that would lose unsaved changes: save them, drop them, or stay. With no workspace to
 * save to, saving first opens the menu's "Save as new workspace" field instead. A workspace that names spaces or
 * setups is asked about even with nothing unsaved, so "Switch and open" is offered (a button, or a tick box beside
 * the unsaved-changes choices); opening then shows the core's preview, and switching alone never launches anything.
 */
function SwitchPrompt() {
  const pending = usePendingSwitch((s) => s.pending);
  const setPending = usePendingSwitch((s) => s.setPending);
  const { workspaceId, workspaceName, loaded, dirty } = useLoadedWorkspace();
  const showMenu = useWorkspaceMenu((s) => s.show);
  const showOpen = useOpenWorkspace((s) => s.show);
  const { apply } = useSwitch();
  const { save } = useSaves();
  const [saving, setSaving] = useState(false);
  // "Switch and open" in a prompt about unsaved changes: whichever switch is chosen, the preview of opening follows.
  const [andOpen, setAndOpen] = useState(false);
  useEffect(() => setAndOpen(false), [pending]);
  const launches = hasLaunch(pending);
  const close = () => setPending(null);
  /** Applies the pending workspace, then shows the preview of opening it when that was asked for. */
  const switchTo = (ws: Workspace, open: boolean) => {
    apply(ws);
    if (open) showOpen(ws);
  };
  const button = "h-7 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint";
  const primary = "h-7 rounded-sm border border-act bg-act px-2 text-xs font-semibold text-act-on hover:bg-act/85 disabled:opacity-50";
  const openChoice = launches && pending ? (
    <label className="flex items-center gap-1.5 text-xs">
      <input type="checkbox" checked={andOpen} onChange={(e) => setAndOpen(e.target.checked)} />
      Switch and open: then preview its {launchWords(pending)}
    </label>
  ) : null;
  if (!dirty) {
    // Nothing to lose: the question is only whether to open what the workspace names as well.
    return (
      <Dialog open={!!pending} onOpenChange={(o) => (o ? undefined : close())}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{`Switch to ${pending?.name}?`}</DialogTitle>
            <DialogDescription>
              {pending ? `${pending.name} also opens ${launchWords(pending)}. Switching arranges the window only; opening starts them, after a preview.` : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button className={button} onClick={close}>
              Cancel
            </button>
            <button
              className={button}
              onClick={() => {
                if (pending) switchTo(pending, false);
                close();
              }}
            >
              Switch
            </button>
            <button
              className={primary}
              onClick={() => {
                if (pending) switchTo(pending, true);
                close();
              }}
            >
              Switch and open
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
  if (!loaded) {
    return (
      <Dialog open={!!pending} onOpenChange={(o) => (o ? undefined : close())}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{`Switch to ${pending?.name}?`}</DialogTitle>
            <DialogDescription>
              This window&apos;s arrangement has changed and is not saved as a workspace. Save it as a workspace first, or switch and lose it.
            </DialogDescription>
          </DialogHeader>
          {openChoice}
          <DialogFooter>
            <button className={button} onClick={close}>
              Cancel
            </button>
            <button
              className={button}
              onClick={() => {
                if (pending) switchTo(pending, andOpen);
                close();
              }}
            >
              Switch anyway
            </button>
            <button
              className={primary}
              onClick={() => {
                close();
                showMenu("saveAs");
              }}
            >
              Save as a workspace first
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
  // Picking the loaded workspace again means "back to how it was saved": a save keeps the window as it is, and
  // applying the list's copy afterwards would undo that save.
  const same = !!pending && pending.id === workspaceId;
  const saveFirst = async () => {
    if (!pending || !workspaceId || !workspaceName) return;
    setSaving(true);
    try {
      if (await save(workspaceId, workspaceName)) {
        if (!same) apply(pending);
        if (andOpen) showOpen(pending);
        close();
      }
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={!!pending} onOpenChange={(o) => (o ? undefined : close())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{same ? `Back to ${pending?.name} as saved?` : `Switch to ${pending?.name}?`}</DialogTitle>
          <DialogDescription>
            {same
              ? `${workspaceName} has unsaved changes to its arrangement. Save them, or discard them and go back to how ${workspaceName} was saved.`
              : `${workspaceName} has unsaved changes to its arrangement. Save them to ${workspaceName} first, or switch and lose them.`}
          </DialogDescription>
        </DialogHeader>
        {openChoice}
        <DialogFooter>
          <button className={button} onClick={close} disabled={saving}>
            Cancel
          </button>
          <button
            className={button}
            onClick={() => {
              if (pending) switchTo(pending, andOpen);
              close();
            }}
            disabled={saving}
          >
            {same ? "Discard changes" : "Switch without saving"}
          </button>
          <button className={primary} onClick={() => void saveFirst()} disabled={saving}>
            {saving ? "Saving…" : same ? "Save" : "Save and switch"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Rename, Duplicate and Delete of one workspace. The header's per-row menu, its strip for the current workspace and
 * the palette all use these, so each previews in the core and Delete asks first wherever it is started.
 * `subject` names the workspace for a screen reader when the button's own label does not.
 */
export function workspaceActions(ws: { id: string; name: string }, newName: string, subject?: string) {
  const refresh = ["workspaces"];
  const name = newName.trim();
  const rename: ActionDef = {
    label: "Rename",
    kind: "change",
    cmd: "workspaces.rename",
    args: { id: ws.id, name },
    refresh,
    disabled: !name || name === ws.name,
    reason: "Type a different name first",
    subject,
  };
  const duplicate: ActionDef = { label: "Duplicate", kind: "change", cmd: "workspaces.duplicate", args: { id: ws.id }, refresh, subject };
  const remove: ActionDef = { label: "Delete", kind: "change", cmd: "workspaces.delete", args: { id: ws.id }, tone: "stop", refresh, subject };
  return { rename, duplicate, remove };
}

/** True when a change answered that it was done: not refused, cancelled or only previewed. */
const succeeded = (result: ActionResult | undefined) => !!result?.done && result.ok !== false && !result.dryRun;

/** What follows a rename or a delete, when it was the workspace the window is arranged from. */
export const afterWorkspace = {
  /** The header follows the new name; the arrangement is no more or less saved than before. */
  renamed(id: string, name: string) {
    if (useUi.getState().workspaceId === id) useUi.setState({ workspaceName: name.trim() });
  },
  /** The window keeps its arrangement, but it no longer comes from a saved workspace. */
  deleted(id: string) {
    if (useUi.getState().workspaceId === id) useUi.setState({ workspaceId: null, workspaceName: null });
  },
};

function WorkspaceRow({ ws, current, onSwitch }: { ws: Workspace; current: boolean; onSwitch: () => void }) {
  const [menu, setMenu] = useState(false);
  const [name, setName] = useState(ws.name);
  const { rename, duplicate, remove } = workspaceActions(ws, name);
  return (
    <li className="border-b border-hair last:border-0">
      <div className={cn("flex items-center gap-1 pr-1 pl-3", current && "bg-act-soft/60")}>
        <button className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left font-semibold hover:text-act" onClick={onSwitch} aria-label={`Switch to ${ws.name}`}>
          {current ? <Check className="size-3.5 shrink-0 text-go" aria-hidden /> : <span className="size-3.5 shrink-0" aria-hidden />}
          <span className="truncate">{ws.name}</span>
        </button>
        {current ? <span className="shrink-0 text-xs text-mute">current</span> : null}
        <button
          className="flex size-6 shrink-0 items-center justify-center rounded-sm text-mute hover:bg-tint hover:text-foreground"
          aria-label={`Options for ${ws.name}`}
          aria-expanded={menu}
          onClick={() => setMenu((m) => !m)}
        >
          <Ellipsis className="size-3.5" aria-hidden />
        </button>
      </div>
      {menu ? (
        <div className="flex flex-wrap items-center gap-1 border-t border-hair bg-tint px-3 py-1.5">
          <input
            className="h-6 min-w-0 flex-1 rounded-sm border border-hair bg-background px-1.5 text-xs outline-none focus:border-act"
            aria-label={`New name for ${ws.name}`}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <ActionButton
            action={rename}
            onDone={() => {
              afterWorkspace.renamed(ws.id, name);
              setMenu(false);
            }}
          />
          <ActionButton action={duplicate} onDone={() => setMenu(false)} />
          <ActionButton
            action={remove}
            onDone={() => {
              afterWorkspace.deleted(ws.id);
              setMenu(false);
            }}
          />
        </div>
      ) : null}
    </li>
  );
}

/**
 * Rename, Duplicate and Delete for the workspace the window is arranged from, one click from the open menu. The other
 * workspaces keep theirs behind each row's options.
 */
function CurrentWorkspaceStrip({ id, name, onDone, input }: { id: string; name: string; onDone: () => void; input: RefObject<HTMLInputElement | null> }) {
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  const { rename, duplicate, remove } = workspaceActions({ id, name }, draft, name);
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-hair bg-tint px-3 py-1.5" role="group" aria-label={`Manage ${name}`}>
      <input
        ref={input}
        className="h-6 min-w-0 flex-1 basis-32 rounded-sm border border-hair bg-background px-1.5 text-xs outline-none focus:border-act"
        aria-label={`New name for ${name}, the current workspace`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <ActionButton action={rename} onDone={() => afterWorkspace.renamed(id, draft)} />
      <ActionButton action={duplicate} onDone={onDone} />
      <ActionButton
        action={remove}
        onDone={() => {
          afterWorkspace.deleted(id);
          onDone();
        }}
      />
    </div>
  );
}

// ---- Opening and editing what a workspace opens -------------------------------------------------

/** One part of opening a workspace, as `workspaces.open` previews it and then reports it. */
interface OpenItem {
  n: number;
  kind: "space" | "session";
  id: string;
  name: string;
  cmd: string;
  effect?: string | null;
  command?: string | null;
  cwd?: string | null;
  destructive?: boolean;
  /** Why this part cannot start: it is skipped, and the others still run. */
  problem?: string | null;
  /** After the run. */
  ok?: boolean;
  skipped?: boolean;
  message?: string;
}

interface OpenAnswer extends ActionResult {
  items?: OpenItem[];
  context?: WorkContext | null;
  screen?: string | null;
}

/**
 * The preview of opening a workspace, and the result of each part once confirmed. The core composes it from each
 * part's own preview (`spaces.launch`, `sessions.new`); confirming runs `workspaces.open` with `confirm`, which
 * runs those same commands in order. Every open is confirmed here, destructive or not, because it starts things.
 * Once it has run, the window takes the workspace's context and shows its screen.
 */
function OpenPrompt() {
  const target = useOpenWorkspace((s) => s.target);
  const at = useOpenWorkspace((s) => s.at);
  const close = useOpenWorkspace((s) => s.close);
  const run = useRunAction();
  const navigate = useNavigate();
  const [preview, setPreview] = useState<OpenAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<OpenAnswer | null>(null);
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    setPreview(null);
    setError(null);
    setResult(null);
    setNote(null);
    if (!target) return;
    let live = true;
    call<OpenAnswer>("workspaces.open", { id: target.id })
      .then((answer) => live && setPreview(answer))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [target, at]);
  const p: Preview | undefined = preview?.preview;
  const items = result?.items ?? preview?.items ?? [];
  const runnable = (preview?.items ?? []).some((i) => !i.problem);
  const confirm = async () => {
    if (!target) return;
    setRunning(true);
    try {
      const answer = (await run({
        label: `Open ${target.name}`,
        kind: "change",
        cmd: "workspaces.open",
        // The core refuses when what would run now differs from this preview (the workspace or a part changed).
        args: { id: target.id, confirm: true, expect: p?.command ?? "" },
        tone: p?.destructive ? "stop" : "primary",
        refresh: ["spaces", "sessions", "running", "setups"],
      })) as OpenAnswer | undefined;
      if (!answer) {
        // Refused or failed before anything ran (the runner has said why): read the preview again.
        useOpenWorkspace.setState({ at: Date.now() });
        return;
      }
      // A dry run (BOLT_DRY_RUN=1) answers with the preview again: nothing started, so there is no result to show.
      if (answer.dryRun) {
        setNote("Preview only: nothing was started (dry run).");
        return;
      }
      if (!answer.done) return;
      setResult(answer);
      // Nothing opened: the window stays as it was rather than claiming the workspace's context.
      if (answer.ok === false) return;
      const ctx = answer.context;
      const now = useUi.getState().context;
      if (ctx && (now?.kind !== ctx.kind || now?.id !== ctx.id)) useUi.getState().setContext(ctx);
      if (typeof answer.screen === "string" && answer.screen.startsWith("/") && !answer.screen.startsWith("//")) navigate(answer.screen);
    } finally {
      setRunning(false);
    }
  };
  const button = "h-7 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint disabled:opacity-50";
  return (
    <Dialog open={!!target} onOpenChange={(o) => (o || running ? undefined : close())}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{result ? `Opened ${target?.name}` : `Open ${target?.name}?`}</DialogTitle>
          <DialogDescription>
            {result
              ? result.message
              : note
                ? note
                : error
                ? `It cannot be opened: ${error}`
                : p
                  ? p.effect
                  : "Asking each space and session for its preview…"}
          </DialogDescription>
        </DialogHeader>
        {items.length ? (
          <ol className="max-h-72 overflow-auto rounded-md border border-hair text-xs" aria-label={result ? "What happened" : "What opening does"}>
            {items.map((item) => {
              const failed = result ? item.ok === false : !!item.problem;
              return (
                <li key={item.n} className="border-b border-hair px-2 py-1.5 last:border-0">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-mute tabular-nums">{item.n}.</span>
                    <span className="font-semibold">
                      {item.kind === "space" ? "Space" : "Session"} {item.name}
                    </span>
                    {item.cwd ? <span className="truncate font-mono text-mute">{item.cwd}</span> : null}
                    <span className={cn("ml-auto shrink-0", failed ? "text-stop" : result ? "text-go" : "text-mute")}>
                      {result ? (item.ok === false ? (item.skipped ? "skipped" : "failed") : item.skipped ? "left as it is" : "done") : item.problem ? "cannot start" : item.destructive ? "asks first" : "ready"}
                    </span>
                  </div>
                  <div className={cn("mt-0.5", failed ? "text-stop" : "text-mute")}>{result ? item.message : (item.problem ?? item.effect)}</div>
                  {!result && !item.problem && item.command ? <pre className="mt-1 overflow-auto font-mono text-[11px] whitespace-pre-wrap">{item.command}</pre> : null}
                </li>
              );
            })}
          </ol>
        ) : null}
        <DialogFooter>
          {result ? (
            <button className={button} onClick={close}>
              Close
            </button>
          ) : (
            <>
              <button className={button} onClick={close} disabled={running}>
                Cancel
              </button>
              <button
                className={cn(
                  "h-7 rounded-sm border px-2 text-xs font-semibold disabled:opacity-50",
                  p?.destructive ? "border-stop bg-stop text-white hover:bg-stop/85" : "border-act bg-act text-act-on hover:bg-act/85",
                )}
                onClick={() => void confirm()}
                disabled={!p || !runnable || running}
                title={p && !runnable ? "Nothing in it can start now" : undefined}
              >
                {running ? "Opening…" : "Open"}
              </button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface SpaceChoice {
  id: string;
  name: string;
  kind?: string;
  projectNames?: string[];
}

interface SetupChoice {
  id: string;
  name: string;
  projectName?: string;
  projectPath?: string | null;
  problems?: string[];
}

/** The Edit workspace sheet: the context, the spaces to open, the sessions to start and the screen to show. */
function WorkspaceEditor() {
  const id = useWorkspaceEditor((s) => s.id);
  const close = useWorkspaceEditor((s) => s.close);
  const ws = useWorkspaces().data?.workspaces?.find((w) => w.id === id);
  return (
    <Sheet open={!!id} onOpenChange={(o) => (o ? undefined : close())}>
      <SheetContent side="right" className="gap-0 overflow-y-auto p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <div className="border-b-2 border-rule px-4 pt-3 pb-2 pr-12">
          <SheetTitle className="text-[17px] font-extrabold">Edit workspace{ws ? `: ${ws.name}` : ""}</SheetTitle>
          <SheetDescription className="text-xs text-mute">
            What this workspace is for and what Open workspace starts. Switching to it still only arranges the window.
          </SheetDescription>
        </div>
        {ws ? <EditorBody key={ws.id} ws={ws} onDone={close} /> : id ? <p className="px-4 py-3 text-mute">This workspace is no longer saved.</p> : null}
      </SheetContent>
    </Sheet>
  );
}

const ctxKey = (c: WorkContext | null | undefined) => (c ? `${c.kind}:${c.id}` : "");

function EditorBody({ ws, onDone }: { ws: Workspace; onDone: () => void }) {
  const { list: contexts, loading: contextsLoading } = useContextList();
  const spacesQ = useCall<{ spaces: SpaceChoice[] }>("spaces.list", {}, { staleTime: 5 * 60_000, refetchOnWindowFocus: false, retry: false });
  const setupsQ = useCall<{ setups: SetupChoice[] }>("setups.list", {}, { retry: false });
  const { pathname, search } = useLocation();
  const [context, setContext] = useState<WorkContext | null>(ws.context ?? null);
  const [spaces, setSpaces] = useState<string[]>(ws.spaces ?? []);
  const [setups, setSetups] = useState<SetupRef[]>(ws.setups ?? []);
  const [screen, setScreen] = useState(ws.screen ?? "");
  // Opening falls back to the context saved with the layout, so "none" says which one that is.
  const layoutContext = cleanLayout(ws.layout).context;
  const spaceRows = spacesQ.data?.spaces ?? [];
  const setupRows = setupsQ.data?.setups ?? [];
  const projects = contexts.filter((c) => c.kind === "project");
  // A saved id the lists no longer have is shown, so it can be removed; the core refuses it on save, by name.
  const lostSpaces = spacesQ.data ? spaces.filter((s) => !spaceRows.some((r) => r.id === s)) : [];
  const lostSetups = setupsQ.data ? setups.filter((s) => !setupRows.some((r) => r.id === s.setup)) : [];
  const toggleSpace = (sid: string) => setSpaces((now) => (now.includes(sid) ? now.filter((s) => s !== sid) : [...now, sid]));
  const toggleSetup = (sid: string) => setSetups((now) => (now.some((s) => s.setup === sid) ? now.filter((s) => s.setup !== sid) : [...now, { setup: sid, project: null }]));
  const setProject = (sid: string, project: string) => setSetups((now) => now.map((s) => (s.setup === sid ? { ...s, project: project || null } : s)));
  const trimmed = screen.trim();
  const badScreen = !!trimmed && (!trimmed.startsWith("/") || trimmed.startsWith("//"));
  const save: ActionDef = {
    label: "Save workspace",
    kind: "change",
    cmd: "workspaces.save",
    args: { id: ws.id, name: ws.name, context, spaces, setups, screen: trimmed || null },
    tone: "primary",
    refresh: ["workspaces"],
    disabled: badScreen,
    reason: "The screen must be a path such as /running",
  };
  const label = "text-[11px] font-extrabold tracking-[0.1em] uppercase";
  const pick = "flex items-center gap-2 border-b border-hair px-2 py-1 last:border-0";
  return (
    <div className="flex flex-col gap-4 px-4 py-3">
      <section aria-labelledby="ws-edit-context">
        <h3 id="ws-edit-context" className={label}>
          Context
        </h3>
        <p className="text-xs text-mute">Set when the workspace opens. Sessions with no folder of their own start in its first project.</p>
        <select
          className="mt-1 h-7 w-full rounded-sm border border-hair bg-background px-1.5 text-xs"
          aria-label="Context"
          value={ctxKey(context)}
          onChange={(e) => setContext(contexts.find((c) => ctxKey(c) === e.target.value) ?? null)}
        >
          <option value="">{layoutContext ? `None of its own (opening uses the layout's: ${layoutContext.name})` : "None"}</option>
          {context && !contexts.some((c) => ctxKey(c) === ctxKey(context)) ? <option value={ctxKey(context)}>{context.name} (as saved)</option> : null}
          {contexts.map((c) => (
            <option key={ctxKey(c)} value={ctxKey(c)}>
              {c.kind === "space" ? `Space: ${c.name}` : c.name}
            </option>
          ))}
        </select>
        {contextsLoading ? <p className="text-xs text-mute">Reading your spaces and projects…</p> : null}
      </section>

      <section aria-labelledby="ws-edit-spaces">
        <h3 id="ws-edit-spaces" className={label}>
          Spaces to open
        </h3>
        <p className="text-xs text-mute">Opened in the order you tick them{spaces.length ? `: ${spaces.map((s) => spaceRows.find((r) => r.id === s)?.name ?? s).join(", ")}` : ""}.</p>
        <ul className="mt-1 max-h-56 overflow-auto rounded-md border border-hair text-xs" aria-label="Spaces">
          {spacesQ.isLoading ? <li className="px-2 py-1 text-mute">Reading spaces…</li> : null}
          {spacesQ.error ? <li className="px-2 py-1 text-stop">Spaces could not be read: {spacesQ.error.message}</li> : null}
          {spaceRows.map((s) => (
            <li key={s.id} className={pick}>
              <input type="checkbox" id={`ws-space-${s.id}`} checked={spaces.includes(s.id)} onChange={() => toggleSpace(s.id)} />
              <label htmlFor={`ws-space-${s.id}`} className="min-w-0 flex-1 truncate">
                {s.name}
                {s.kind === "project" ? <span className="text-mute"> · project default</span> : null}
              </label>
            </li>
          ))}
          {lostSpaces.map((s) => (
            <li key={s} className={pick}>
              <input type="checkbox" id={`ws-space-${s}`} checked onChange={() => toggleSpace(s)} />
              <label htmlFor={`ws-space-${s}`} className="min-w-0 flex-1 truncate text-stop">
                {s} · no longer a space; untick it to save
              </label>
            </li>
          ))}
          {spacesQ.data && !spaceRows.length && !lostSpaces.length ? <li className="px-2 py-1 text-mute">No spaces yet.</li> : null}
        </ul>
      </section>

      <section aria-labelledby="ws-edit-setups">
        <h3 id="ws-edit-setups" className={label}>
          Sessions to start
        </h3>
        <p className="text-xs text-mute">Each from a saved setup, after the spaces. Without a project it starts in the setup&apos;s folder, else the context&apos;s first project.</p>
        <ul className="mt-1 max-h-56 overflow-auto rounded-md border border-hair text-xs" aria-label="Setups">
          {setupsQ.isLoading ? <li className="px-2 py-1 text-mute">Reading setups…</li> : null}
          {setupsQ.error ? <li className="px-2 py-1 text-stop">Setups could not be read: {setupsQ.error.message}</li> : null}
          {setupRows.map((s) => {
            const chosen = setups.find((r) => r.setup === s.id);
            return (
              <li key={s.id} className={cn(pick, "flex-wrap")}>
                <input type="checkbox" id={`ws-setup-${s.id}`} checked={!!chosen} onChange={() => toggleSetup(s.id)} />
                <label htmlFor={`ws-setup-${s.id}`} className="min-w-0 flex-1 truncate">
                  {s.name}
                  <span className="text-mute"> · {s.projectName || "the context"}</span>
                </label>
                {chosen ? (
                  <select
                    className="h-6 max-w-[45%] rounded-sm border border-hair bg-background px-1 text-xs"
                    aria-label={`Project for ${s.name}`}
                    value={chosen.project ?? ""}
                    onChange={(e) => setProject(s.id, e.target.value)}
                  >
                    <option value="">{s.projectName ? `Its own folder (${s.projectName})` : "The context's project"}</option>
                    {chosen.project && !projects.some((p) => p.id === chosen.project) ? <option value={chosen.project}>{tildePath(chosen.project)}</option> : null}
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                ) : null}
              </li>
            );
          })}
          {lostSetups.map((s) => (
            <li key={s.setup} className={pick}>
              <input type="checkbox" id={`ws-setup-${s.setup}`} checked onChange={() => toggleSetup(s.setup)} />
              <label htmlFor={`ws-setup-${s.setup}`} className="min-w-0 flex-1 truncate text-stop">
                {s.setup} · no longer a saved setup; untick it to save
              </label>
            </li>
          ))}
          {setupsQ.data && !setupRows.length && !lostSetups.length ? <li className="px-2 py-1 text-mute">No saved setups yet. Make one in Sessions → Setups.</li> : null}
        </ul>
      </section>

      <section aria-labelledby="ws-edit-screen">
        <h3 id="ws-edit-screen" className={label}>
          Screen
        </h3>
        <p className="text-xs text-mute">Shown once the workspace has opened. Leave it blank to use the screen saved with the layout.</p>
        <div className="mt-1 flex items-center gap-1">
          <input
            className={cn("h-7 min-w-0 flex-1 rounded-sm border bg-background px-1.5 font-mono text-xs outline-none focus:border-act", badScreen ? "border-stop" : "border-hair")}
            aria-label="Screen to show"
            placeholder={typeof ws.layout?.screen === "string" ? ws.layout.screen : "/running"}
            value={screen}
            onChange={(e) => setScreen(e.target.value)}
          />
          <button className="h-7 shrink-0 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint" onClick={() => setScreen(pathname + search)}>
            Use this screen
          </button>
        </div>
      </section>

      <div className="flex items-center justify-end gap-1 border-t border-hair pt-2">
        <button className="h-7 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint" onClick={onDone}>
          Cancel
        </button>
        <ActionButton action={save} onDone={onDone} />
      </div>
    </div>
  );
}

/** The header button: which workspace the window is arranged from, and the menu to save, switch and manage them. */
export function WorkspaceSwitcher() {
  const open = useWorkspaceMenu((s) => s.open);
  const setOpen = useWorkspaceMenu((s) => s.setOpen);
  const focus = useWorkspaceMenu((s) => s.focus);
  const saveAsInput = useRef<HTMLInputElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  // The menu's state outlives the header in the store: a header that goes away leaves it closed.
  useEffect(() => () => useWorkspaceMenu.getState().setOpen(false), []);
  // Opened from the palette for a name: the palette closing hands the focus back to where it was, after the menu has
  // taken it. Take it again, for as long as the palette may take to go away, unless the operator has moved it.
  useEffect(() => {
    if (!open || !focus) return;
    const field = () => (focus === "saveAs" ? saveAsInput.current : renameInput.current);
    const timers = [0, 120, 300].map((ms) =>
      setTimeout(() => {
        const el = field();
        const active = document.activeElement;
        if (el && (!active || active === document.body || !active.closest("[data-slot=popover-content]"))) {
          el.focus();
          el.select();
        }
      }, ms),
    );
    return () => timers.forEach(clearTimeout);
  }, [open, focus]);
  const [newName, setNewName] = useState("");
  const { workspaceId, workspaceName, dirty, gone, loaded, list, query } = useLoadedWorkspace();
  const { isLoading, isError, error } = query;
  const { guarded } = useSwitch();
  const { save, saveAs } = useSaves();
  const showEditor = useWorkspaceEditor((s) => s.show);
  const showOpen = useOpenWorkspace((s) => s.show);
  const current = list.find((ws) => ws.id === workspaceId);
  const unsaved = dirty && loaded;
  const label = loaded ? workspaceName : "No workspace";
  const goneNote = gone && workspaceName ? `${workspaceName} was deleted` : null;
  const ariaLabel = `Workspace: ${label}${unsaved ? ", with unsaved changes" : ""}${goneNote ? ` (${goneNote})` : ""}. ${loaded ? "Save or switch" : "Save as new or switch"}`;
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            className={cn(
              "flex h-7 max-w-[30vw] min-w-0 items-center gap-1.5 rounded-sm border border-band-on/30 px-2 text-left text-band-on/80 hover:border-band-on/60",
              // Under md the label folds to the icon; unsaved changes keep their word, so the button grows to hold it.
              unsaved ? "max-md:px-1.5" : "max-md:size-7 max-md:justify-center max-md:px-0",
            )}
            aria-label={ariaLabel}
          >
            <LayoutPanelLeft className="size-3.5 shrink-0" aria-hidden />
            {unsaved ? <span className="size-1.5 shrink-0 rounded-full bg-warn" aria-hidden data-testid="workspace-dirty" /> : null}
            <span className="truncate font-semibold max-md:hidden">{label}</span>
            {unsaved ? <span className="shrink-0 text-xs opacity-80" aria-hidden>unsaved</span> : null}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[min(360px,94vw)] gap-0 rounded-md p-0"
          // Opened from the palette for a name: the field for it takes the focus.
          onOpenAutoFocus={(e) => {
            const field = focus === "saveAs" ? saveAsInput.current : focus === "rename" ? renameInput.current : null;
            if (!field) return;
            e.preventDefault();
            field.focus();
            field.select();
          }}
          onFocusOutside={(e) => {
            if (Date.now() - useWorkspaceMenu.getState().shownAt < 1000) e.preventDefault();
          }}
        >
          <div className="border-b-2 border-rule px-3 py-1.5">
            <div className="text-[11px] font-extrabold tracking-[0.1em] uppercase">Workspace</div>
            <div className="text-xs text-mute">{HELP}</div>
          </div>
          <div className="flex flex-wrap items-center gap-1 border-b border-hair px-3 py-1.5">
            <span className="min-w-0 flex-1 truncate">
              <span className="font-semibold">{label}</span>
              {unsaved ? <span className="text-xs text-mute"> · unsaved changes</span> : null}
              {goneNote ? <span className="text-xs text-mute"> · {goneNote}; save the arrangement as a new one below</span> : null}
            </span>
            {loaded && workspaceId && workspaceName ? (
              <button
                className={cn("h-6 rounded-sm border px-2 text-xs font-semibold", unsaved ? "border-act bg-act text-act-on hover:bg-act/85" : "border-rule/40 bg-background hover:bg-tint")}
                onClick={() => void save(workspaceId, workspaceName).then((ok) => ok && setOpen(false))}
              >
                Save
              </button>
            ) : null}
          </div>
          {loaded && workspaceId && workspaceName ? (
            <CurrentWorkspaceStrip id={workspaceId} name={workspaceName} onDone={() => setOpen(false)} input={renameInput} />
          ) : null}
          {loaded && current ? (
            <div className="flex flex-wrap items-center gap-1 border-b border-hair px-3 py-1.5" role="group" aria-label={`What ${current.name} opens`}>
              <span className="min-w-0 flex-1 truncate text-xs text-mute">
                {hasLaunch(current) ? `Opens ${launchWords(current)}` : "Opens nothing yet"}
                {current.context ? ` · context ${current.context.name}` : ""}
              </span>
              <button
                className="flex h-6 items-center gap-1 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint"
                onClick={() => {
                  setOpen(false);
                  showEditor(current.id);
                }}
              >
                <SlidersHorizontal className="size-3" aria-hidden /> Edit workspace…
              </button>
              <button
                className="flex h-6 items-center gap-1 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint disabled:opacity-50"
                disabled={!hasLaunch(current)}
                title={hasLaunch(current) ? undefined : "Choose its spaces or sessions in Edit workspace first"}
                onClick={() => {
                  setOpen(false);
                  showOpen(current);
                }}
              >
                <Play className="size-3" aria-hidden /> Open workspace…
              </button>
            </div>
          ) : null}
          <ul className="max-h-64 overflow-auto" aria-label="Saved workspaces">
            {list.map((ws) => (
              <WorkspaceRow
                key={ws.id}
                ws={ws}
                current={ws.id === workspaceId}
                onSwitch={() => {
                  guarded(ws);
                  setOpen(false);
                }}
              />
            ))}
            {list.length === 0 ? (
              <li className="px-3 py-2 text-mute">
                {isLoading ? (
                  "Reading your workspaces…"
                ) : isError ? (
                  <>
                    <span className="block">The workspaces could not be read: {error?.message ?? "no answer"}</span>
                    <span className="block text-xs">Fix or remove that file, then open this menu again. Saving needs it too.</span>
                  </>
                ) : (
                  "No saved workspaces yet. Arrange the window, then save it below."
                )}
              </li>
            ) : null}
          </ul>
          <form
            className="flex items-center gap-1 border-t border-hair px-3 py-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              const name = newName.trim();
              if (!name) return;
              // The typed name stays when the save did not happen, so it can be fixed and sent again.
              void saveAs(name).then((ok) => {
                if (ok) {
                  setNewName("");
                  setOpen(false);
                }
              });
            }}
          >
            <input
              ref={saveAsInput}
              className="h-6 min-w-0 flex-1 rounded-sm border border-hair bg-background px-1.5 text-xs outline-none focus:border-act"
              placeholder="Name for this arrangement"
              aria-label="Name for the new workspace"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <button
              type="submit"
              className="h-6 shrink-0 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint disabled:opacity-50"
              disabled={!newName.trim()}
              title={newName.trim() ? undefined : "Type a name first"}
            >
              Save as new workspace
            </button>
          </form>
        </PopoverContent>
      </Popover>
      <SwitchPrompt />
      <WorkspaceEditor />
      <OpenPrompt />
    </>
  );
}

/** The palette's "Switch workspace" group. Nothing is drawn while there are no workspaces. */
export function WorkspacePaletteGroup({ onPicked }: { onPicked: () => void }) {
  const list = useWorkspaces().data?.workspaces ?? [];
  const { guarded } = useSwitch();
  if (list.length === 0) return null;
  return (
    <CommandGroup heading="Switch workspace">
      {list.map((ws) => {
        const screen = cleanLayout(ws.layout).screen;
        return (
          <CommandItem
            key={ws.id}
            value={`${ws.name}\nworkspace ${ws.id}`}
            onSelect={() => {
              guarded(ws);
              onPicked();
            }}
          >
            <LayoutPanelLeft className="size-3.5" aria-hidden /> {ws.name}
            {screen ? <span className="ml-auto truncate font-mono text-xs text-mute">{screen}</span> : null}
          </CommandItem>
        );
      })}
    </CommandGroup>
  );
}

/**
 * Switches to the workspace with this id, as the palette's "Switch workspace" group does (asking first when there are
 * unsaved changes). Answers false when the saved list does not have it, so the caller can say so.
 */
export function useSwitchTo() {
  const list = useWorkspaces().data?.workspaces;
  const { guarded } = useSwitch();
  return (id: string): boolean => {
    const ws = list?.find((w) => w.id === id);
    if (!ws) return false;
    guarded(ws);
    return true;
  };
}

/** The id a search hit of kind Workspace carries in its link (`/views?workspace=<id>`), if any. */
export function workspaceIdOf(to: string): string | undefined {
  const q = to.indexOf("?");
  if (q < 0) return undefined;
  return new URLSearchParams(to.slice(q + 1)).get("workspace") ?? undefined;
}

/**
 * The palette's workspace actions, for its Actions group: Save, Save as new, and Rename, Duplicate and Delete of the
 * current workspace. They run the header's own actions, so a change is previewed and Delete asks first. Rename and
 * Save as new need a name, so they open the header menu with the field for it focused.
 */
export function WorkspacePaletteActions({ onPicked }: { onPicked: () => void }) {
  const run = useRunAction();
  const show = useWorkspaceMenu((s) => s.show);
  const { workspaceId, workspaceName, loaded } = useLoadedWorkspace();
  const { save } = useSaves();
  const showEditor = useWorkspaceEditor((s) => s.show);
  const showOpen = useOpenWorkspace((s) => s.show);
  const list = useWorkspaces().data?.workspaces ?? [];
  const current = loaded && workspaceId && workspaceName ? { id: workspaceId, name: workspaceName } : null;
  const saved = current ? list.find((ws) => ws.id === current.id) : undefined;
  const actions = current ? workspaceActions(current, "") : null;
  return (
    <>
      {current ? (
        <CommandItem
          value={`Edit workspace ${current.name}\naction workspace edit context spaces setups`}
          onSelect={() => {
            onPicked();
            showEditor(current.id);
          }}
        >
          <SlidersHorizontal className="size-3.5" aria-hidden /> Edit workspace…
          <span className="ml-auto truncate text-xs text-mute">{current.name}</span>
        </CommandItem>
      ) : null}
      {current && hasLaunch(saved) ? (
        <CommandItem
          value={`Open workspace ${current.name}\naction workspace open launch`}
          onSelect={() => {
            onPicked();
            showOpen(current);
          }}
        >
          <Play className="size-3.5" aria-hidden /> Open workspace…
          <span className="ml-auto truncate text-xs text-mute">{saved ? launchWords(saved) : current.name}</span>
        </CommandItem>
      ) : null}
      {current ? (
        <CommandItem
          value={`Save workspace ${current.name}\naction workspace save`}
          onSelect={() => {
            onPicked();
            void save(current.id, current.name);
          }}
        >
          <Save className="size-3.5" aria-hidden /> Save workspace
          <span className="ml-auto truncate text-xs text-mute">{current.name}</span>
        </CommandItem>
      ) : null}
      <CommandItem
        value={`Save as new workspace\naction workspace save-as`}
        onSelect={() => {
          onPicked();
          show("saveAs");
        }}
      >
        <Save className="size-3.5" aria-hidden /> Save as new workspace…
      </CommandItem>
      {current && actions ? (
        <>
          <CommandItem
            value={`Rename workspace ${current.name}\naction workspace rename`}
            onSelect={() => {
              onPicked();
              show("rename");
            }}
          >
            <Pencil className="size-3.5" aria-hidden /> Rename workspace…
            <span className="ml-auto truncate text-xs text-mute">{current.name}</span>
          </CommandItem>
          <CommandItem
            value={`Duplicate workspace ${current.name}\naction workspace duplicate`}
            onSelect={() => {
              onPicked();
              void run(actions.duplicate);
            }}
          >
            <Copy className="size-3.5" aria-hidden /> Duplicate workspace
            <span className="ml-auto truncate text-xs text-mute">{current.name}</span>
          </CommandItem>
          <CommandItem
            value={`Delete workspace ${current.name}\naction workspace delete`}
            onSelect={() => {
              onPicked();
              void run(actions.remove).then((result) => {
                if (succeeded(result)) afterWorkspace.deleted(current.id);
              });
            }}
          >
            <Trash2 className="size-3.5" aria-hidden /> Delete workspace…
            <span className="ml-auto truncate text-xs text-mute">{current.name}</span>
          </CommandItem>
        </>
      ) : null}
    </>
  );
}
