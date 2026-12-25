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

interface UiState {
  context: WorkContext | null;
  /** When a context is set, tables show only its rows unless this is off. */
  filterToContext: boolean;
  sidebarCollapsed: boolean;
  closedGroups: string[];
  openSubs: string[];
  theme: "light" | "dark";
  themeChoice: "system" | "light" | "dark";
  setContext: (c: WorkContext | null) => void;
  setFilterToContext: (on: boolean) => void;
  toggleSidebar: () => void;
  toggleGroup: (name: string) => void;
  toggleSub: (name: string) => void;
  setThemeChoice: (t: "system" | "light" | "dark") => void;
}

const systemTheme = (): "light" | "dark" =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";

export const useUi = create<UiState>()(
  persist(
    (set, get) => ({
      context: null,
      filterToContext: true,
      sidebarCollapsed: false,
      closedGroups: [],
      openSubs: [],
      theme: systemTheme(),
      themeChoice: "system",
      setContext: (context) => set({ context }),
      setFilterToContext: (filterToContext) => set({ filterToContext }),
      toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      toggleGroup: (name) =>
        set({
          closedGroups: get().closedGroups.includes(name)
            ? get().closedGroups.filter((g) => g !== name)
            : [...get().closedGroups, name],
        }),
      toggleSub: (name) =>
        set({
          openSubs: get().openSubs.includes(name) ? get().openSubs.filter((g) => g !== name) : [...get().openSubs, name],
        }),
      setThemeChoice: (themeChoice) =>
        set({ themeChoice, theme: themeChoice === "system" ? systemTheme() : themeChoice }),
    }),
    { name: "macbolt-ui", version: 1 },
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
