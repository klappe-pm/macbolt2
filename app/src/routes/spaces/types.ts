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
  /** The same programs as `running` counts, each with its pid, so a port can lead to its process. */
  processes?: { pid: number; command: string; kind: "server" | "agent"; ports: number[] }[];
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
  /** The full path of `source`, for opening it in the editor. */
  sourcePath?: string | null;
  /** The process this step would start again, when it is already running. */
  runningPid?: number | null;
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

/** How one step of an opening went. */
export interface OpenedStep {
  id: string;
  label: string;
  ok: boolean;
  /** Nothing was started: missing, or already running and left alone. */
  skipped: boolean;
  message: string;
}

export interface Opened {
  id: string;
  name: string;
  at: string;
  steps: number;
  failed: number;
  partial: boolean;
  /** Empty for openings recorded before MacBolt kept each step. */
  results?: OpenedStep[];
}

/** One row of `spaces.openings`: an opening of any space, with the space it belongs to. */
export interface OpeningRow extends Opened {
  project: string | null;
  projectName: string | null;
  /** Null when the space was deleted after it was opened: it has no page any more. */
  to: string | null;
  deleted?: boolean;
}

export interface Desktops {
  count: number | null;
  shortcuts: number[];
}

export interface SpaceDetail {
  available: boolean;
  reason?: string | null;
  fix?: string | null;
  space: Space;
  saved: boolean;
  source: string;
  file: string;
  projectNames: string[];
  items: Step[];
  plan: Step[];
  access: Access[];
  signins: Signin[];
  /** When the sign-in states were last checked, if they came from the five-minute cache. */
  signinsCachedAt?: string | null;
  running: Proc[];
  desktops: Desktops;
  /** The commands the Desktop facts were read with. */
  desktopsSource?: string;
  terminalApp: string;
  settingsFile?: string;
  /** Whether spaces.json is on disk yet (it is written by the first save or opening). */
  storeExists?: boolean;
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

/** The Accounts screen names the GitHub tool by its service, not its command. */
export const ACCOUNT_ID: Record<string, string> = { gh: "github", vercel: "vercel", supabase: "supabase" };
export const accountPath = (name: string) => `/accounts/${ACCOUNT_ID[name] ?? name}`;

export const SIGNIN_WORD: Record<Signin["state"], string> = {
  signedIn: "signed in",
  signedOut: "signed out",
  notInstalled: "not installed",
  unknown: "not checked",
};

export const nameOf = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

export const desktopText = (n: number) => (n > 0 ? `Desktop ${n}` : "Current");

/** The local day (`YYYY-MM-DD`) of a time, as the by-day chart counts it. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Activity keeps 30 days. Within them, a space opening has a row there on its day. Activity's range is
 * calendar days (today and the 13 or 29 before it), so the age is counted in local calendar days too.
 * Takes a time or a bare "YYYY-MM-DD" day, which is a local day as it stands.
 */
export function activityDayPath(iso: string, now = new Date()): string | undefined {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : localDay(iso);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return undefined;
  const p = (n: number) => String(n).padStart(2, "0");
  const today = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  // Whole days between the two dates, counted at UTC midnight so a clock change cannot shift them.
  const age = Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86_400_000);
  if (Number.isNaN(age) || day > today || age < 0 || age >= 30) return undefined;
  return `/activity?kind=Space&day=${day}${age >= 14 ? "&days=30" : ""}`;
}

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
