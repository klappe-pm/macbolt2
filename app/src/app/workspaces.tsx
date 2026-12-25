import { useEffect, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { Check, Copy, Ellipsis, LayoutPanelLeft, Pencil, Save, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCall, type ActionResult } from "@/lib/api";
import { useRunAction, type ActionDef } from "@/lib/actions";
import { DEFAULT_LAYOUT, layoutOf, useUi, type Layout, type TableSettings, type WorkContext } from "@/lib/store";
import { ActionButton } from "@/components/bolt/primitives";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CommandGroup, CommandItem } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SIDEBAR_MAX, SIDEBAR_MIN } from "./sidebar-resize";

/** One saved arrangement of the window, as `workspaces.list` returns it. */
export interface Workspace {
  id: string;
  name: string;
  /** Whatever the file holds. It is user-editable JSON: `cleanLayout` makes a `Layout` of it before anything applies it. */
  layout: Partial<Layout>;
  created?: string;
  updated?: string;
}

interface WorkspacesAnswer {
  version?: number;
  workspaces: Workspace[];
  /** The workspace the window was last arranged from. */
  last?: string | null;
}

export const HELP = "A workspace is how this window is arranged: context, sidebar, panel sizes and columns.";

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

/**
 * Switches to a saved workspace: applies its (cleaned) layout and goes to its screen, if it names one.
 * When the arrangement has unsaved changes the switch waits for the prompt the header draws, so nothing is lost without asking.
 * Both the header and the palette switch through here.
 */
function useSwitch() {
  const applyWorkspace = useUi((s) => s.applyWorkspace);
  const setPending = usePendingSwitch((s) => s.setPending);
  const { dirty } = useLoadedWorkspace();
  const navigate = useNavigate();
  const apply = (ws: Workspace) => {
    const layout = cleanLayout(ws.layout);
    applyWorkspace(ws.id, ws.name, layout);
    if (layout.screen) navigate(layout.screen);
  };
  // Any changed arrangement is asked about: one with no workspace to save to (none loaded, or deleted elsewhere) can
  // still be saved as a new one first.
  const guarded = (ws: Workspace) => {
    if (dirty) setPending(ws);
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
 * save to, saving first opens the menu's "Save as new workspace" field instead.
 */
function SwitchPrompt() {
  const pending = usePendingSwitch((s) => s.pending);
  const setPending = usePendingSwitch((s) => s.setPending);
  const { workspaceId, workspaceName, loaded } = useLoadedWorkspace();
  const showMenu = useWorkspaceMenu((s) => s.show);
  const { apply } = useSwitch();
  const { save } = useSaves();
  const [saving, setSaving] = useState(false);
  if (!loaded) {
    const close = () => setPending(null);
    return (
      <Dialog open={!!pending} onOpenChange={(o) => (o ? undefined : close())}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{`Switch to ${pending?.name}?`}</DialogTitle>
            <DialogDescription>
              This window&apos;s arrangement has changed and is not saved as a workspace. Save it as a workspace first, or switch and lose it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button className="h-7 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint" onClick={close}>
              Cancel
            </button>
            <button
              className="h-7 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint"
              onClick={() => {
                if (pending) apply(pending);
                close();
              }}
            >
              Switch anyway
            </button>
            <button
              className="h-7 rounded-sm border border-act bg-act px-2 text-xs font-semibold text-act-on hover:bg-act/85"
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
  const close = () => setPending(null);
  const saveFirst = async () => {
    if (!pending || !workspaceId || !workspaceName) return;
    setSaving(true);
    try {
      if (await save(workspaceId, workspaceName)) {
        if (!same) apply(pending);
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
        <DialogFooter>
          <button className="h-7 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint" onClick={close} disabled={saving}>
            Cancel
          </button>
          <button
            className="h-7 rounded-sm border border-rule/40 bg-background px-2 text-xs font-semibold hover:bg-tint"
            onClick={() => {
              if (pending) apply(pending);
              close();
            }}
            disabled={saving}
          >
            {same ? "Discard changes" : "Switch without saving"}
          </button>
          <button className="h-7 rounded-sm border border-act bg-act px-2 text-xs font-semibold text-act-on hover:bg-act/85 disabled:opacity-50" onClick={() => void saveFirst()} disabled={saving}>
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
  const current = loaded && workspaceId && workspaceName ? { id: workspaceId, name: workspaceName } : null;
  const actions = current ? workspaceActions(current, "") : null;
  return (
    <>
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
