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
  /** The upstream is set but no longer exists on the remote; `ahead` and `behind` then say nothing. */
  upstreamGone?: boolean;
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
  /** Every commit on it is in the default branch (the remote's copy when fetched). */
  merged?: boolean;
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
  /** Changed files in that checkout; null when they were not read (bare, missing or beyond the cap). */
  changed?: number | null;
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
  /** `<common git dir>/config`, tilde form: the source of the remotes. */
  configFile: string | null;
  /** This checkout's own git folder and its HEAD file, tilde form: the source of the branch. */
  gitDir?: string | null;
  headFile?: string | null;
  /** The shared git folder (refs/remotes, packed-refs, config), tilde form. The same as `gitDir` unless this is a linked worktree. */
  commonDir?: string | null;
}

export interface RepoPulls {
  available: boolean;
  reason?: string;
  fix?: string | null;
  repo?: string;
  /** Who `gh` is signed in as; null when GitHub could not say. Every open pull request is listed, whoever wrote it. */
  login?: string | null;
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
  /** The HEAD file of that checkout, tilde form: where `checkedOut` was read. */
  headFile?: string | null;
  /** `repos.pulls` only: the signed-in login is asked to review this pull request. */
  reviewRequested?: boolean;
  updatedAt: string | null;
  createdAt: string | null;
  mergedAt: string | null;
  /** The full id of its newest commit when it was read. A merge sends it back, so only that commit can be merged. */
  headOid?: string | null;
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
  /** A kept list shown because GitHub could not be reached; `note` says how old it is and what went wrong. */
  stale?: boolean;
  note?: string;
  errors?: { group: PullGroup; message: string }[];
}

/** `pulls.diff`: what a pull request changes, as GitHub has it. One file when `path` is set. */
export interface PullDiff {
  available?: boolean;
  reason?: string;
  fix?: string;
  path: string | null;
  /** The exact gh command: the source. */
  command: string;
  patch?: string;
  truncated?: boolean;
  withheld?: boolean;
  note?: string | null;
  /** Whole diff only: how many files it covers. */
  files?: number;
}

/** `repos.commits {id, day?, only?}`: commits beyond the last 50 on HEAD. */
export interface CommitList {
  commits: CommitRow[];
  /** The exact git command: the source. */
  command: string;
  day?: string | null;
  only?: "toPush" | "toPull" | null;
  truncated: boolean;
}

/** `repos.show {id, hash}`: one commit, its files and its patch. */
export interface CommitShow {
  hash: string;
  shortHash: string;
  at: string | null;
  author: string | null;
  subject: string;
  files: { path: string; additions: number | null; deletions: number | null }[];
  patch: string;
  truncated: boolean;
  /** Files whose contents are never shown, left out of the patch. */
  withheld: number;
  /** A merge commit: files and patch are against its first parent. */
  merge?: boolean;
  /** Why the patch is empty, or how a merge is shown. */
  note?: string | null;
  command: string;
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
  /** People asked to review, by login. */
  reviewRequests: string[];
  /** Teams asked to review, by name. */
  reviewTeams?: string[];
  files: { path: string; additions: number; deletions: number; change: string | null }[];
  commits: { hash: string; subject: string; at: string | null; author: string | null }[];
  checkList: CheckRow[];
  /** `text` is the start of it as plain words. */
  reviews: { author: string; state: string | null; at: string | null; words: number; text?: string }[];
  commentList: { author: string; at: string | null; words: number; text?: string }[];
  events: { at: string; kind: string; who: string; what: string }[];
  eventDays: { day: string; commits: number; reviews: number; comments: number; other: number }[];
}
