/** Shapes of what `repos.*` and `pulls.*` answer. Field names match the Rust core exactly. */

export interface RepoRow {
  id: string;
  name: string;
  project: string;
  projectName: string;
  path: string;
  error?: string;
  remote?: string | null;
  remoteUrl?: string | null;
  github?: string | null;
  defaultBranch?: string | null;
  fetchedAt?: string | null;
  stashes?: number;
  worktrees?: number;
  /** Local branches. */
  branchCount?: number;
  linkedWorktree?: boolean;
  /** For a linked worktree: the full path of its main checkout. */
  worktreeOf?: string | null;
  /** Commits that are on no remote, for a branch without an upstream (where git has no "ahead"). */
  unpublished?: number;
  branch?: string | null;
  detached?: boolean;
  head?: string | null;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  staged?: number;
  unstaged?: number;
  untracked?: number;
  conflicts?: number;
  changed?: number;
  lastCommitAt?: string;
  lastCommitSubject?: string;
  lastCommitHash?: string;
  lastCommitAuthor?: string;
}

/** `repos.visibility`: the operator's own GitHub repositories by lower-case "owner/repo". */
export interface RepoVisibility {
  available: boolean;
  reason?: string;
  fix?: string;
  repos: Record<string, { visibility: string | null; archived: boolean }>;
}

export interface RepoList {
  repos: RepoRow[];
  roots: string[];
}

export interface FileChange {
  path: string;
  origPath: string | null;
  state: string;
  kind: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflict: boolean;
  additions: number | null;
  deletions: number | null;
}

export interface BranchRow {
  name: string;
  current: boolean;
  upstream: string | null;
  upstreamGone: boolean;
  ahead: number;
  behind: number;
  lastCommitAt: string | null;
  subject: string;
  hash: string;
  author: string;
}

export interface CommitRow {
  hash: string;
  at: string;
  author: string;
  subject: string;
}

export interface StashRow {
  ref: string;
  at: string;
  message: string;
}

export interface WorktreeRow {
  path: string;
  shown: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
  main: boolean;
}

export interface RemoteRow {
  name: string;
  url: string;
  github: string | null;
}

export interface RepoDetail extends RepoRow {
  files: FileChange[];
  branches: BranchRow[];
  stashList: StashRow[];
  worktreeList: WorktreeRow[];
  commits: CommitRow[];
  commitDays: { day: string; commits: number }[];
  remotes: RemoteRow[];
  configFile: string | null;
}

export interface RepoPulls {
  available: boolean;
  reason?: string;
  fix?: string | null;
  repo?: string;
  error?: string;
  pulls: PullRow[];
}

export interface FileDiff {
  path: string | null;
  command: string;
  patch?: string;
  before?: string;
  after?: string;
  note?: string | null;
  withheld?: boolean;
  binary?: boolean;
  isFolder?: boolean;
  isNew?: boolean;
  isDeleted?: boolean;
  truncated?: boolean;
  /** Whole-tree diff only: how many files the patch covers. */
  files?: number;
}

export interface Checks {
  pass: number;
  fail: number;
  pending: number;
  skipped: number;
  total: number;
  state: "pass" | "fail" | "pending" | "none";
}

export interface PullRow {
  id: string;
  repo: string;
  repoName: string;
  number: number;
  title: string;
  state: string;
  draft: boolean;
  checks: Checks;
  review: string | null;
  mergeable: string | null;
  /** GitHub's word for what stands in the way: clean, blocked, behind, dirty, unstable, draft, unknown. */
  mergeState: string | null;
  /** The merge method when the pull request is set to merge itself, else null. */
  autoMerge: string | null;
  /** True when `project` is a checkout that has this pull request's branch out. */
  checkedOut: boolean;
  updatedAt: string | null;
  createdAt: string | null;
  mergedAt: string | null;
  branch: string | null;
  base: string | null;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  comments: number;
  author: string | null;
  url: string;
  project: string | null;
  projectName: string | null;
}

export type PullGroup = "yours" | "review" | "merged";

export interface PullList {
  available: boolean;
  reason?: string;
  fix?: string;
  login?: string;
  mergedSince?: string;
  /** Every merge of the last two weeks counted per day, also those beyond the page of rows. */
  mergedByDay?: { day: string; merged: number }[];
  pageSize?: number;
  /** Only the lists that were asked for are in the answer. */
  yours?: PullRow[];
  review?: PullRow[];
  merged?: PullRow[];
  totals: Partial<Record<PullGroup, number>>;
  /** When GitHub was asked, for an answer MacBolt kept. */
  cachedAt?: string;
  errors?: { group: PullGroup; message: string }[];
}

export interface CheckRow {
  name: string;
  workflow: string | null;
  state: "pass" | "fail" | "pending" | "skipped";
  result: string;
  startedAt: string | null;
  completedAt: string | null;
  seconds: number | null;
  link: string | null;
}

export interface PullDetail extends PullRow {
  available: boolean;
  reason?: string;
  fix?: string;
  body: string;
  closedAt: string | null;
  mergedBy: string | null;
  head: string | null;
  fromFork: boolean;
  labels: string[];
  reviewRequests: string[];
  files: { path: string; additions: number; deletions: number; change: string | null }[];
  commits: { hash: string; subject: string; at: string | null; author: string | null }[];
  checkList: CheckRow[];
  /** `text` is the start of it as plain words. */
  reviews: { author: string; state: string | null; at: string | null; words: number; text?: string }[];
  commentList: { author: string; at: string | null; words: number; text?: string }[];
  events: { at: string; kind: string; who: string; what: string }[];
  eventDays: { day: string; commits: number; reviews: number; comments: number; other: number }[];
}
