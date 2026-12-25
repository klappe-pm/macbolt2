import { create } from "zustand";
import { persist } from "zustand/middleware";

/** The context every launch runs in: a named space or a single project. */
export interface WorkContext {
  kind: "space" | "project";
  id: string;
  name: string;
  /** Full paths of the projects in this context. Tables filter to these. */
  projects: string[];
}

/** How one table is arranged: column order, hidden columns and widths in pixels. Keyed by the table's `id`. */
export interface TableSettings {
  order?: string[];
  hidden?: string[];
  widths?: Record<string, number>;
}

/**
 * Everything about how the window is arranged. Saved as a workspace through the core (`workspaces.save`)
 * and kept here while the window is open. A workspace is a layout of MacBolt itself; a Space (the
 * `spaces` domain) is what opens for a project and is a different thing.
 */
export interface Layout {
  context: WorkContext | null;
  filterToContext: boolean;
  sidebarCollapsed: boolean;
  /** Width of the open sidebar in pixels. */
  sidebarWidth: number;
  closedGroups: string[];
  openSubs: string[];
  /** Saved sizes of resizable groups, keyed by the group's id (a screen path or a panel row). Values are the library's layout. */
  splits: Record<string, Record<string, number>>;
  tables: Record<string, TableSettings>;
  /** The screen to open when this workspace is chosen. */
  screen?: string;
}

export const DEFAULT_LAYOUT: Layout = {
  context: null,
  filterToContext: true,
  sidebarCollapsed: false,
  sidebarWidth: 200,
  closedGroups: [],
  openSubs: [],
  splits: {},
  tables: {},
};

/**
 * A request to open the Inspector on one command's calls, such as a view panel's "Inspect this panel". The shell
 * opens the Inspector when it changes and the Inspector shows only the calls `inspectMatches` accepts. It is not
 * part of a workspace and is not kept between launches.
 */
export interface InspectRequest {
  /** What is being inspected, in words: "the Local servers panel". */
  label: string;
  cmd: string;
  /** The arguments as the screen sends them (`useCall(cmd, args)`). */
  args: Record<string, unknown>;
  /** When it was asked, so asking for the same panel twice opens it twice. */
  at: number;
}

/** The same JSON whatever the order of an object's keys. */
function sameJson(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(norm) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])])) : v;
  return JSON.stringify(norm(a ?? {})) === JSON.stringify(norm(b ?? {}));
}

/** True when a recorded call is the one an inspect request names: the same command with the same arguments. */
export function inspectMatches(record: { cmd: string; args?: Record<string, unknown> }, req: InspectRequest): boolean {
  return record.cmd === req.cmd && sameJson(record.args, req.args);
}

interface UiState extends Layout {
  /** The saved workspace the window was arranged from, if any. */
  workspaceId: string | null;
  workspaceName: string | null;
  /** True once the layout differs from the saved workspace. */
  dirty: boolean;
  theme: "light" | "dark";
  themeChoice: "system" | "light" | "dark";
  setContext: (c: WorkContext | null) => void;
  setFilterToContext: (on: boolean) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (px: number) => void;
  toggleGroup: (name: string) => void;
  toggleSub: (name: string) => void;
  setSplit: (id: string, layout: Record<string, number>) => void;
  setTable: (id: string, settings: TableSettings) => void;
  /** Replaces the whole arrangement with a saved workspace's. */
  applyWorkspace: (id: string | null, name: string | null, layout: Partial<Layout>) => void;
  /** Marks the current arrangement as saved under this workspace. */
  markSaved: (id: string, name: string) => void;
  setThemeChoice: (t: "system" | "light" | "dark") => void;
  /** The Inspector request waiting for the shell, or null. */
  inspect: InspectRequest | null;
  /** Asks for the Inspector on one command's calls; null clears the request. Does not make the workspace unsaved. */
  inspectCalls: (req: Omit<InspectRequest, "at"> | null) => void;
}

const systemTheme = (): "light" | "dark" =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";

/** The part of the state that a workspace saves. */
export function layoutOf(s: Layout): Layout {
  return {
    context: s.context,
    filterToContext: s.filterToContext,
    sidebarCollapsed: s.sidebarCollapsed,
    sidebarWidth: s.sidebarWidth,
    closedGroups: s.closedGroups,
    openSubs: s.openSubs,
    splits: s.splits,
    tables: s.tables,
    screen: s.screen,
  };
}

export const useUi = create<UiState>()(
  persist(
    (set, get) => {
      const touch = (patch: Partial<UiState>) => set({ ...patch, dirty: true });
      return {
        ...DEFAULT_LAYOUT,
        workspaceId: null,
        workspaceName: null,
        dirty: false,
        theme: systemTheme(),
        themeChoice: "system",
        setContext: (context) => touch({ context }),
        setFilterToContext: (filterToContext) => touch({ filterToContext }),
        toggleSidebar: () => touch({ sidebarCollapsed: !get().sidebarCollapsed }),
        setSidebarWidth: (px) => {
          const sidebarWidth = Math.max(140, Math.min(420, Math.round(px)));
          // Pinned at a limit, or the same width again: nothing changed, so the workspace is not unsaved.
          if (sidebarWidth !== get().sidebarWidth) touch({ sidebarWidth });
        },
        toggleGroup: (name) =>
          touch({
            closedGroups: get().closedGroups.includes(name)
              ? get().closedGroups.filter((g) => g !== name)
              : [...get().closedGroups, name],
          }),
        toggleSub: (name) =>
          touch({
            openSubs: get().openSubs.includes(name) ? get().openSubs.filter((g) => g !== name) : [...get().openSubs, name],
          }),
        setSplit: (id, layout) => touch({ splits: { ...get().splits, [id]: layout } }),
        setTable: (id, settings) => touch({ tables: { ...get().tables, [id]: settings } }),
        applyWorkspace: (workspaceId, workspaceName, layout) =>
          set({ ...DEFAULT_LAYOUT, ...layout, workspaceId, workspaceName, dirty: false }),
        markSaved: (workspaceId, workspaceName) => set({ workspaceId, workspaceName, dirty: false }),
        setThemeChoice: (themeChoice) =>
          set({ themeChoice, theme: themeChoice === "system" ? systemTheme() : themeChoice }),
        inspect: null,
        inspectCalls: (req) => set({ inspect: req ? { ...req, at: Date.now() } : null }),
      };
    },
    {
      name: "macbolt-ui",
      version: 2,
      migrate: (persisted) => ({ ...DEFAULT_LAYOUT, ...(persisted as object) }),
      // An Inspector request is for this window only.
      partialize: ({ inspect: _inspect, ...kept }) => kept,
    },
  ),
);

/** Keeps `<html data-theme>` in step with the setting and with the Mac's appearance. */
export function applyTheme() {
  const sync = () => {
    const { themeChoice } = useUi.getState();
    const theme = themeChoice === "system" ? systemTheme() : themeChoice;
    if (useUi.getState().theme !== theme) useUi.setState({ theme });
    document.documentElement.dataset.theme = theme;
  };
  sync();
  useUi.subscribe(sync);
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", sync);
}

/** True when the row's project belongs to the current context (or no context filters). */
export function inContext(projectPath: string | null | undefined, ctx: WorkContext | null, filter: boolean) {
  if (!ctx || !filter || !projectPath) return true;
  return ctx.projects.some((p) => projectPath === p || projectPath.startsWith(p + "/"));
}
