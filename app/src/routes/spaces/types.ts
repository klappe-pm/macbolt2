/** Shapes of what the `spaces.*` commands answer. Field names match the Rust core exactly. */

export type ItemKind = "terminal" | "session" | "app" | "url" | "file" | "folder" | "server";

export interface Item {
  id: string;
  on: boolean;
  kind: ItemKind;
  target: string;
  project: string | null;
  /** terminal: `script:<id>` or `saved:<group>/<title>`. */
  command: string | null;
  /** session: "resume" or "new". */
  mode: string | null;
  setup: string | null;
  /** app: what the app opens. */
  opens: string | null;
  /** url, file, folder: the app to open it with. */
  app: string | null;
  desktop: number;
  position: string;
  delay: number;
}

export interface Space {
  id: string;
  name: string;
  kind: "project" | "custom" | string;
  projects: string[];
  items: Item[];
  folders: string[];
  signins: string[];
  created: string | null;
  updated: string | null;
}

/** One row of `spaces.list`. */
export interface SpaceRow {
  id: string;
  name: string;
  kind: string;
  saved: boolean;
  source: string;
  projects: string[];
  projectNames: string[];
  /** The default space of a linked worktree, not of a project of its own. */
  worktree?: boolean;
  project: string | null;
  items: number;
  itemsTotal: number;
  missing: number;
  firstProblem: string | null;
  desktops: number[];
  folders: number;
  signins: string[];
  running: number;
  ports: number[];
  lastOpened: string | null;
  opens: number;
}

export interface SpaceList {
  available: boolean;
  reason?: string | null;
  fix?: string | null;
  file: string;
  saved: number;
  spaces: SpaceRow[];
}

/** An item worked out against this Mac. */
export interface Step {
  id: string;
  on: boolean;
  kind: ItemKind;
  label: string;
  target: string;
  project: string | null;
  projectName: string | null;
  desktop: number;
  position: string;
  delay: number;
  state: "ready" | "missing" | "off";
  ready: boolean;
  problem: string | null;
  command: string;
  cwd: string | null;
  source: string | null;
  step?: number;
  desktopNote?: string | null;
}

export interface Signin {
  name: string;
  label: string;
  state: "signedIn" | "signedOut" | "notInstalled" | "unknown";
  account: string | null;
  check: string;
  fix: string | null;
}

export interface Access {
  folder: string;
  shown: string;
  kind: "project" | "folder";
  exists: boolean;
  known: boolean;
}

export interface Proc {
  pid: number;
  command: string;
  kind: "server" | "agent";
  ports: number[];
  cwd: string;
  project: string;
  projectName: string;
}

export interface Opened {
  id: string;
  name: string;
  at: string;
  steps: number;
  failed: number;
  partial: boolean;
}

export interface Desktops {
  count: number | null;
  shortcuts: number[];
}

export interface SpaceDetail {
  available: boolean;
  space: Space;
  saved: boolean;
  source: string;
  file: string;
  projectNames: string[];
  items: Step[];
  plan: Step[];
  access: Access[];
  signins: Signin[];
  running: Proc[];
  desktops: Desktops;
  terminalApp: string;
  lastOpened: string | null;
  opens: number;
  history: Opened[];
  opensByDay: { day: string; opened: number; withProblems: number }[];
}

export interface Script {
  id: string;
  name: string;
  command: string;
  source: string;
  file: string;
  devServer: boolean;
}

export interface Options {
  projects: { project: string; projectName: string; shown: string }[];
  scripts: Record<string, Script[]>;
  savedCommands: { id: string; group: string; title: string; command: string; runnable: boolean }[];
  /** From setups.json, which the Sessions screens write. `runtime` is "claude" or "codex". */
  setups: { id: string; name: string; runtime: string | null; model: string | null; effort?: string | null; permissionMode?: string | null; addDirs?: string[] }[];
  setupsFile: string;
  runtimes: { name: string; command: string; installed: boolean }[];
  apps: string[];
  editor: string | null;
  terminalApp: string;
  signins: { name: string; label: string }[];
  desktops: Desktops;
  kinds: ItemKind[];
}

export const KIND_LABEL: Record<ItemKind, string> = {
  terminal: "Terminal",
  session: "Session",
  app: "App",
  url: "Page",
  file: "Document",
  folder: "Folder",
  server: "Server",
};

export const SIGNIN_LABEL: Record<string, string> = { gh: "GitHub", vercel: "Vercel", supabase: "Supabase" };

export const nameOf = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

export const desktopText = (n: number) => (n > 0 ? `Desktop ${n}` : "Current");

/** A new item of a kind, with the defaults that make it work straight away. */
export function blankItem(kind: ItemKind, taken: string[], project: string | null, options?: Options): Item {
  let n = 1;
  while (taken.includes(`${kind}-${n}`)) n++;
  const base: Item = {
    id: `${kind}-${n}`,
    on: true,
    kind,
    target: "",
    project,
    command: null,
    mode: null,
    setup: null,
    opens: null,
    app: null,
    desktop: 0,
    position: "",
    delay: 0,
  };
  if (kind === "session") return { ...base, target: options?.runtimes.find((r) => r.installed)?.name ?? "Claude Code", mode: "resume" };
  if (kind === "app") return { ...base, target: options?.editor ?? "", opens: "." };
  if (kind === "folder") return { ...base, target: "." };
  if (kind === "url") return { ...base, target: "https://" };
  if (kind === "server") {
    const scripts = (project && options?.scripts[project]) || [];
    return { ...base, target: (scripts.find((s) => s.devServer) ?? scripts[0])?.id ?? "" };
  }
  return base;
}
