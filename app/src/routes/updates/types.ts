import type { ActionDef } from "@/components/bolt";

/** `updates.status`: where the command line is, whether the automatic runs are installed, and the last one. */
export interface UpdatesStatus {
  available: boolean;
  via: "setting" | "checkout" | "worktree" | null;
  viaNote: string | null;
  cli: string | null;
  checkout: string | null;
  reason: string | null;
  fix: string | null;
  node: boolean;
  gh: { installed: boolean; signedIn: boolean };
  auto: { installed: boolean; loaded: boolean | null; plist: string; script: string; intervalMinutes: number };
  publish: boolean;
  lastRun: {
    at: string | null;
    exitCode: number | null;
    ok: boolean;
    file: string;
    summary: Record<string, number> | null;
    published: boolean;
    problem: string | null;
  } | null;
  stateDir: string;
}

export type UpdateKind = "patch" | "minor" | "major" | "ahead" | "unknown" | "current";

/** One row of `updates.plan`: a project behind on a shared component, with its last run and the next step. */
export interface UpdateRow {
  id: string;
  project: string;
  projectPath: string;
  component: string;
  from: string | null;
  to: string;
  kind: UpdateKind | null;
  bump: string | null;
  breaking: boolean;
  reason: string | null;
  changedFiles: string[];
  filesChanged: number;
  editedFiles: string[];
  missingFiles: string[];
  checks: string;
  checksTone: "go" | "warn" | "stop" | "none";
  run: string | null;
  worktree: string | null;
  worktreeExists: boolean;
  url: string | null;
  pullId: string | null;
  suggested: ActionDef;
}

/** `updates.plan`. */
export interface UpdatesPlan {
  available: boolean;
  reason?: string;
  fix?: string;
  via?: string;
  viaNote?: string | null;
  cli?: string;
  checkout?: string;
  readAt?: string;
  source?: { name?: string; ref?: string; commit?: string };
  summary?: Record<string, number>;
  updates?: UpdateRow[];
  problems?: { project: string; path: string; problem: string }[];
}

/** One check a prepare ran. */
export interface RunCheck {
  script: string;
  /** The program and its arguments, as the command line logs them. */
  command: string | string[];
  exitCode: number | null;
  signal?: string | null;
  timedOut?: boolean;
  ms?: number;
  passed: boolean;
  output?: string;
}

/** One row of `updates.runs`, or `updates.run {id}` with its checks. */
export interface RunRow {
  id: string;
  file: string;
  command: "prepare" | "publish";
  project: string | null;
  projectPath: string | null;
  component: string | null;
  from: string | null;
  to: string | null;
  kind: string | null;
  breaking: boolean;
  state: string;
  stateLabel: string;
  tone: "go" | "warn" | "stop" | "none";
  passed: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  branch: string | null;
  worktree: string | null;
  worktreeExists: boolean;
  commit: string | null;
  problem: string | null;
  url: string | null;
  pullId: string | null;
  checksRun: number;
  checksPassed: number;
  checksLabel: string;
  checks?: RunCheck[];
  install?: { command?: string | string[]; ran?: boolean; reason?: string; exitCode?: number; passed?: boolean; ms?: number; output?: string } | null;
  files?: { from: string; to: string; status: string }[] | null;
  notes?: string | null;
  manager?: string | null;
  decision?: { autoMerge: boolean; reason: string } | null;
  logFile?: string;
}

export interface UpdatesRuns {
  stateDir: string;
  runs: RunRow[];
}
