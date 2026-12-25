import { useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ActionButton, Bars, CodeEditor, DataTable, DiffView, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Source, Split, Status,
  useCall, useRunAction, fmt, type ActionDef, type Column, type FieldRow, type FlowNode,
} from "@/components/bolt";
import { Textarea } from "@/components/ui/textarea";
import { filled } from "../filled";
import { Anchor, Dash, DayChips, localDay, useScrollToHash } from "./parts";
import { BOTH, byRepoUrgency, checksText, checksTone, openPrAction, plural, pullNodeAction, pullPath, repoPath, reviewText, suggestRepoPull, ownUpstream } from "./suggest";
import type { BranchRow, CommitList, CommitRow, CommitShow, FileChange, FileDiff, PullRow, RemoteRow, RepoDetail as Detail, RepoList, RepoPulls, StashRow, WorktreeRow } from "./types";

const WHOLE = "*";

/** What is in the address besides the repository: the file whose diff is open, a day or a set of commits, one commit. */
interface View {
  file: string | null;
  day: string | null;
  /** "toPush" or "toPull": the commits between the branch and its upstream. */
  commits: string | null;
  commit: string | null;
}

/** One changed file against the last commit, or the whole working tree as one patch. */
function DiffPanel({ id, path }: { id: string; path: string }) {
  const whole = path === WHOLE;
  const q = useCall<FileDiff>("repos.diff", whole ? { id } : { id, path });
  if (q.isLoading) return <Loading what="Reading the difference" />;
  if (q.error) return <Problem error={q.error} retry={() => q.refetch()} />;
  const d = q.data!;
  const cut = d.truncated ? <div className="border-b border-hair px-4 py-1 text-xs text-warn">Too long to show in full. The rest is cut off here; run <Mono>{d.command}</Mono> in a terminal to see all of it.</div> : null;
  if (d.withheld || d.binary) return <Empty title={d.withheld ? "Contents not shown" : "Not a text file"} body={d.note} />;
  if (whole) {
    if (!d.patch) return <Empty title="No differences in tracked files" body={d.note ?? "New files that git does not track yet are listed above; click one to read it."} />;
    return (
      <>
        {d.note ? <div className="border-b border-hair px-4 py-1 text-xs text-mute">{d.note}</div> : null}
        {cut}
        <CodeEditor value={d.patch} language="text" readOnly height="420px" />
      </>
    );
  }
  if (d.isFolder || d.isNew || d.isDeleted) {
    return (
      <>
        <div className="border-b border-hair px-4 py-1 text-xs text-mute">
          {d.isFolder ? d.note : d.isNew ? "A new file. This is all of it." : "Deleted. This is what the last commit holds."}
        </div>
        {cut}
        <CodeEditor value={(d.isDeleted && !d.isFolder ? d.before : d.after) ?? ""} language="text" readOnly height="420px" />
      </>
    );
  }
  return (
    <>
      {cut}
      <DiffView left={d.before ?? ""} right={d.after ?? ""} leftLabel="Last commit" rightLabel="Working copy" language="text" height={420} />
    </>
  );
}

/** One commit: who, when, what, the files it touched and its patch. */
function CommitPanel({ id, hash }: { id: string; hash: string }) {
  const q = useCall<CommitShow>("repos.show", { id, hash }, { staleTime: 300_000 });
  if (q.isLoading) return <Loading what="Reading the commit" />;
  if (q.error) return <Problem title="This commit could not be read" error={q.error} retry={() => q.refetch()} />;
  const c = q.data!;
  const source = <Mono>{c.command}</Mono>;
  const fields: FieldRow[] = [
    { field: "Subject", value: c.subject, source },
    { field: "Author", value: c.author ?? "Unknown", source },
    { field: "When", value: fmt.dateTime(c.at), source },
    { field: "Hash", value: <Mono>{c.hash}</Mono>, source },
  ];
  return (
    <>
      <FieldTable rows={fields} />
      <DataTable id="repo.commitFiles"
        rows={c.files}
        columns={[
          { key: "path", header: "File", value: (f) => f.path, mono: true },
          { key: "add", header: "+", value: (f) => f.additions, align: "right" },
          { key: "del", header: "−", value: (f) => f.deletions, align: "right" },
        ]}
        rowKey={(f) => f.path}
        empty={{ title: "No files in this commit" }}
      />
      {c.withheld ? <div className="border-b border-hair px-4 py-1 text-xs text-mute">{plural(c.withheld, "file")} that look like they hold keys or passwords are left out of the patch.</div> : null}
      {c.truncated ? <div className="border-b border-hair px-4 py-1 text-xs text-warn">Too long to show in full. Run <Mono>{c.command}</Mono> in a terminal to see all of it.</div> : null}
      {c.note ? <div className="border-b border-hair px-4 py-1 text-xs text-mute">{c.note}</div> : null}
      {c.patch ? <CodeEditor value={c.patch} language="text" readOnly height="360px" /> : null}
    </>
  );
}

/** Message and Commit. Commits everything, or only the file being looked at. */
function CommitBox({ repo, file }: { repo: Detail; file: string | null }) {
  const [message, setMessage] = useState("");
  const ready = message.trim().length > 0;
  const reason = ready ? undefined : "Write a commit message first";
  const commit = (label: string, paths?: string[]): ActionDef => ({
    label,
    kind: "change",
    cmd: "repos.commit",
    args: paths ? { id: repo.id, message, paths } : { id: repo.id, message },
    project: repo.project,
    refresh: BOTH,
    tone: paths ? "plain" : "primary",
    disabled: !ready,
    reason,
  });
  const done = () => setMessage("");
  return (
    <div className="flex flex-wrap items-start gap-2 border-b border-hair px-4 py-2">
      <Textarea
        aria-label="Commit message"
        placeholder={`What changed, in one line (commits on ${repo.branch ?? "a detached HEAD"})`}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        className="min-h-9 min-w-64 flex-1 rounded-sm py-1.5 text-sm"
      />
      <ActionButton size="sm" action={commit(`Commit all ${repo.files.length}`)} onDone={done} />
      {file && file !== WHOLE ? <ActionButton size="sm" action={commit("Commit this file only", [file])} onDone={done} /> : null}
      <ActionButton size="sm" action={{ label: "Stash all", kind: "change", cmd: "repos.stash", args: { id: repo.id }, project: repo.project }} />
    </div>
  );
}

/** Every open pull request of the repository, whoever wrote it: the suggestion depends on whose it is (`login`). */
const pullColumns = (login: string | null | undefined): Column<PullRow>[] => [
  { key: "pr", header: "PR", value: (p) => p.number, cell: (p) => <Go to={pullPath(p.id)}>#{p.number}</Go> },
  { key: "suggested", header: "Suggested", plain: true, value: (p) => suggestRepoPull(p, login).action.label, cell: (p) => <ActionButton action={{ ...suggestRepoPull(p, login).action, subject: p.title }} /> },
  { key: "title", header: "Title", value: (p) => p.title },
  { key: "checks", header: "Checks", value: (p) => checksText(p.checks), cell: (p) => <Status tone={checksTone(p.checks)}>{checksText(p.checks)}</Status> },
  { key: "review", header: "Review", value: (p) => (p.review ? reviewText(p.review) : null) },
  { key: "draft", header: "Draft", value: (p) => (p.draft ? "Draft" : null) },
  { key: "author", header: "Author", value: (p) => p.author },
  { key: "branch", header: "Branch", value: (p) => p.branch, mono: true },
  { key: "updated", header: "Updated", value: (p) => p.updatedAt, cell: (p) => fmt.ago(p.updatedAt) },
  { key: "add", header: "+", value: (p) => p.additions, align: "right" },
  { key: "del", header: "−", value: (p) => p.deletions, align: "right" },
];

/** Where a branch leads: its open pull request, the worktree that has it checked out, and what to do with it. */
interface BranchLinks {
  pull: (b: BranchRow) => PullRow | undefined;
  worktree: (b: BranchRow) => { path: string; listed: boolean } | undefined;
  /** The one next step: see its pull request, go to its worktree, or check it out here. */
  suggested: (b: BranchRow) => ActionDef;
  /** The Delete action, only for a branch that is merged or whose remote copy was deleted. */
  remove: (b: BranchRow) => ActionDef | undefined;
}

const folder = (path: string) => path.split("/").pop() || path;

const branchColumns = (links: BranchLinks): Column<BranchRow>[] => [
  { key: "name", header: "Branch", value: (b) => b.name, mono: true },
  { key: "suggested", header: "Suggested", plain: true, value: (b) => links.suggested(b).label, cell: (b) => <ActionButton action={links.suggested(b)} /> },
  {
    key: "pull",
    header: "Pull request",
    value: (b) => links.pull(b)?.number,
    cell: (b) => {
      const p = links.pull(b);
      return p ? <Go to={pullPath(p.id)}>#{p.number}</Go> : <Dash />;
    },
  },
  {
    key: "current",
    header: "Checked out in",
    value: (b) => (b.current ? "Here" : folder(links.worktree(b)?.path ?? "")),
    cell: (b) => {
      if (b.current) return <Status tone="go">Here</Status>;
      const w = links.worktree(b);
      if (!w) return <Dash />;
      return w.listed ? <Go to={repoPath(w.path)}>{folder(w.path)}</Go> : folder(w.path);
    },
  },
  { key: "ahead", header: "To push", value: (b) => b.ahead || null, align: "right" },
  { key: "behind", header: "To pull", value: (b) => b.behind || null, align: "right" },
  { key: "merged", header: "Merged", value: (b) => (b.merged && !b.current ? "Yes" : null) },
  { key: "subject", header: "Last commit", value: (b) => b.subject },
  { key: "when", header: "Committed", value: (b) => b.lastCommitAt, cell: (b) => fmt.ago(b.lastCommitAt) },
  { key: "author", header: "Author", value: (b) => b.author },
  { key: "upstream", header: "Upstream", value: (b) => (b.upstreamGone ? `${b.upstream} (deleted)` : b.upstream), mono: true },
  { key: "hash", header: "Hash", value: (b) => b.hash, mono: true },
  {
    key: "remove",
    header: "",
    plain: true,
    cell: (b) => {
      const a = links.remove(b);
      return a ? <ActionButton action={a} /> : null;
    },
  },
];

/** Pop brings a stash back and drops it; Drop deletes it, after showing the command. */
const stashColumns = (repo: Detail): Column<StashRow>[] => {
  const on = (s: StashRow, label: string, cmd: string, tone: ActionDef["tone"]): ActionDef => ({
    label, kind: "change", cmd, args: { path: repo.id, stash: s.ref }, tone, project: repo.project, refresh: ["repos"], subject: s.ref,
  });
  return [
    { key: "ref", header: "Stash", value: (s) => s.ref, mono: true },
    { key: "suggested", header: "Suggested", plain: true, value: () => "Pop", cell: (s) => <ActionButton action={on(s, "Pop", "repos.stashPop", "plain")} /> },
    { key: "message", header: "What", value: (s) => s.message },
    { key: "when", header: "Saved", value: (s) => s.at, cell: (s) => fmt.ago(s.at) },
    { key: "drop", header: "", plain: true, cell: (s) => <ActionButton action={on(s, "Drop", "repos.stashDrop", "stop")} /> },
  ];
};

/** A remote leads to its page on GitHub, when it is there. */
const remoteColumns = (repo: Detail): Column<RemoteRow>[] => [
  { key: "name", header: "Remote", value: (r) => r.name, mono: true },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    value: (r) => (r.github ? "Open on GitHub" : null),
    cell: (r) => (
      <ActionButton action={{ label: "Open on GitHub", kind: "launch", cmd: "repos.openRemote", args: { id: repo.id, remote: r.name }, project: repo.project, subject: r.name, disabled: !r.github, reason: "This remote is not on GitHub" }} />
    ),
  },
  { key: "url", header: "Address", value: (r) => r.url, mono: true },
  { key: "github", header: "GitHub", value: (r) => r.github, mono: true },
];

export function RepoDetail() {
  // React Router has already decoded the param once; decoding again would turn a literal "%41" into "A".
  const id = useParams().id ?? "";
  const run = useRunAction();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const view: View = { file: params.get("file"), day: params.get("day"), commits: params.get("commits"), commit: params.get("commit") };
  const { file, day, commit } = view;
  const only = view.commits === "toPush" || view.commits === "toPull" ? view.commits : null;
  const q = useCall<Detail>("repos.get", { id, pulls: false });
  const repo = q.data;
  const pulls = useCall<RepoPulls>("repos.pulls", { id }, { enabled: !!repo?.github, staleTime: 60_000 });
  // Only a worktree that is itself one of the listed repositories gets a link.
  const all = useCall<RepoList>("repos.list", {}, { enabled: (repo?.worktreeList.length ?? 0) > 1, staleTime: 60_000 });
  const listed = useMemo(() => new Set((all.data?.repos ?? []).map((r) => r.id)), [all.data]);
  // The commits behind a day of the chart or a count in the flow: read from git when asked for, every branch included.
  const picked = useCall<CommitList>("repos.commits", { id, ...(day ? { day } : {}), ...(only && !day ? { only } : {}) }, { enabled: !!repo && !!(day || only), staleTime: 60_000 });
  useScrollToHash(!!repo);

  const here = repoPath(id);
  /** The address of this screen with a change to its view, and the section to land on. */
  const at = (change: Partial<View>, anchor?: string) => {
    const next = { ...view, ...change };
    const s = new URLSearchParams();
    for (const key of ["file", "day", "commits", "commit"] as const) if (next[key]) s.set(key, next[key]!);
    const query = s.toString();
    return `${here}${query ? `?${query}` : ""}${anchor ? `#${anchor}` : ""}`;
  };

  const fileColumns = useMemo<Column<FileChange>[]>(
    () => [
      { key: "path", header: "File", value: (f) => f.path, mono: true },
      {
        key: "suggested",
        header: "Suggested",
        plain: true,
        value: (f) => (f.path === file ? "Showing" : f.conflict ? "Resolve conflict" : "See changes"),
        cell: (f) =>
          f.path === file ? (
            <ActionButton action={{ label: "Showing", kind: "nav", to: at({ file: null }), current: true }} />
          ) : (
            <ActionButton action={{ label: f.conflict ? "Resolve conflict" : "See changes", kind: "nav", to: at({ file: f.path }, "diff"), tone: f.conflict ? "stop" : "plain" }} />
          ),
      },
      { key: "state", header: "State", value: (f) => f.state },
      { key: "kind", header: "Kind", value: (f) => f.kind },
      { key: "add", header: "+", value: (f) => f.additions, align: "right" },
      { key: "del", header: "−", value: (f) => f.deletions, align: "right" },
      { key: "was", header: "Was", value: (f) => f.origPath, mono: true },
      {
        key: "discard",
        header: "",
        plain: true,
        // The core refuses to delete a whole new folder; the button says so before the click.
        cell: (f) => {
          const isFolder = f.untracked && f.path.endsWith("/");
          return <ActionButton action={{ label: "Discard", kind: "change", cmd: "repos.discard", args: { id, path: f.path }, tone: "stop", project: id, disabled: isFolder, reason: "MacBolt does not delete folders. Remove it yourself if you mean to." }} />;
        },
      },
    ],
    // `at` reads the whole view, so every part of it is a dependency.
    [here, id, file, day, view.commits, commit],
  );

  if (q.isLoading) return <Page title="Repository" crumbs={[{ to: "/repos", label: "Repositories" }]}><Loading what="Reading this repository" /></Page>;
  if (q.error || !repo)
    return (
      <Page title="Repository" crumbs={[{ to: "/repos", label: "Repositories" }]}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );

  // When git could not read the repository the counts are missing, not zero.
  const broken = !!repo.error;
  const ahead = repo.ahead ?? 0;
  const behind = repo.behind ?? 0;
  // Without an upstream git counts nothing as ahead: these are the commits that are on no remote.
  const toPush = ahead || (repo.unpublished ?? 0);
  const onDefault = !!repo.branch && repo.branch === repo.defaultBranch;
  const noRemote = !repo.remote ? "This repository has no remote" : undefined;
  const noBranch = repo.detached ? "Not on a branch" : undefined;
  const unread = broken ? "Git could not read this repository" : undefined;
  const base = { project: repo.project, refresh: BOTH };
  const fetch: ActionDef = { label: "Fetch", kind: "change", cmd: "repos.fetch", args: { id }, ...base, disabled: !!(unread ?? noRemote), reason: unread ?? noRemote };
  const pull: ActionDef = {
    label: behind ? `Pull ${behind}` : "Pull", kind: "change", cmd: "repos.pull", args: { id }, ...base, tone: behind && !ahead ? "primary" : "plain",
    disabled: broken || !repo.upstream, reason: unread ?? noBranch ?? "This branch has no upstream to pull from. Push it first.",
  };
  const push: ActionDef = {
    label: !ownUpstream(repo) ? "Publish branch" : ahead ? `Push ${ahead}` : "Push", kind: "change", cmd: "repos.push", args: { id }, ...base, tone: toPush && !behind ? "primary" : "plain",
    disabled: !!(unread ?? noRemote ?? noBranch), reason: unread ?? noRemote ?? noBranch,
  };
  const openPr = openPrAction(repo);
  const syncReason = unread ?? noRemote ?? noBranch ?? (!repo.defaultBranch ? "MacBolt could not tell which branch is the default" : undefined);
  const sync: ActionDef = { label: `Sync with ${repo.defaultBranch ?? "main"}`, kind: "change", cmd: "repos.syncMain", args: { id }, ...base, disabled: !!syncReason, reason: syncReason };
  const onGitHub: ActionDef = { label: "Open on GitHub", kind: "launch", cmd: "repos.openRemote", args: { id }, project: repo.project, disabled: !repo.github, reason: "This repository is not on GitHub" };

  const branchPull = pulls.data?.pulls.find((p) => p.branch === repo.branch);
  // Only once GitHub has listed the pull requests does "none" mean none.
  const prKnown = pulls.data?.available === true && !pulls.data.error;
  const prNode = pullNodeAction(repo, prKnown ? (branchPull ?? null) : undefined);
  const notStaged = (repo.unstaged ?? 0) + (repo.untracked ?? 0);
  const flow: FlowNode[] = [
    { id: "work", label: "Working copy", detail: notStaged ? `${plural(notStaged, "file")} not staged` : "Nothing new", tone: notStaged ? "act" : "none" },
    { id: "staged", label: "Staged", detail: repo.staged ? `${plural(repo.staged, "file")} ready to commit` : "Nothing staged", tone: repo.staged ? "act" : "none" },
    {
      id: "local",
      label: repo.branch ?? "Detached",
      detail: toPush ? (repo.upstreamGone ? `${plural(toPush, "commit")} on no remote` : `${plural(toPush, "commit")} to push`) : "Nothing to push",
      tone: toPush ? "act" : "none",
    },
    {
      id: "remote",
      label: repo.upstream ?? "Not published",
      // A deleted upstream prints no counts, so it is never "up to date".
      detail: !repo.upstream ? "No upstream branch yet" : repo.upstreamGone ? `${repo.upstream} was deleted on the remote` : behind ? `${plural(behind, "commit")} to pull` : "Up to date as of the last fetch",
      tone: !repo.upstream ? "none" : repo.upstreamGone ? "warn" : behind ? "warn" : "go",
    },
    {
      id: "pr",
      label: branchPull ? `Pull request #${branchPull.number}` : "Pull request",
      detail: branchPull
        ? `Checks: ${checksText(branchPull.checks)}`
        : onDefault
          ? "Not needed on the default branch"
          : prNode
            ? "None yet. Click to open one"
            : "None open for this branch",
      tone: branchPull ? checksTone(branchPull.checks) : prNode ? "act" : "none",
    },
  ];

  const login = pulls.data?.login;
  const pullRows = [...(pulls.data?.pulls ?? [])].sort(byRepoUrgency(login));
  const links: BranchLinks = {
    pull: (b) => pulls.data?.pulls.find((p) => p.branch === b.name),
    worktree: (b) => {
      const w = repo.worktreeList.find((x) => x.branch === b.name && x.path !== repo.id);
      return w && { path: w.path, listed: listed.has(w.path) };
    },
    suggested: (b) => {
      const p = links.pull(b);
      if (p) return { label: `See #${p.number}`, kind: "nav", to: pullPath(p.id) };
      const w = links.worktree(b);
      if (w) return { label: "Go to worktree", kind: "nav", to: repoPath(w.path), disabled: !w.listed, reason: `${w.path} is not one of your repository folders` };
      if (b.current) return { label: "See commits", kind: "nav", to: at({}, "commits") };
      return { label: "Check out", kind: "change", cmd: "repos.checkout", args: { id, branch: b.name }, project: repo.project, refresh: ["repos"], subject: b.name, disabled: broken, reason: unread };
    },
    // Never the checked-out or default branch, nor one another worktree holds; the core checks the same.
    remove: (b) =>
      !b.current && b.name !== repo.defaultBranch && (b.merged || b.upstreamGone) && !links.worktree(b)
        ? { label: "Delete branch", kind: "change", cmd: "repos.branchDelete", args: { path: id, branch: b.name }, tone: "stop", project: repo.project, refresh: ["repos"], subject: b.name }
        : undefined,
  };
  // Only a linked checkout that is clean, or whose folder is already gone. Never the one being looked at.
  const removeWorktree = (w: WorktreeRow): ActionDef | undefined =>
    !w.main && w.path !== repo.id && !w.locked && (w.changed === 0 || w.prunable)
      ? { label: "Remove", kind: "change", cmd: "repos.worktreeRemove", args: { path: id, worktree: w.path }, tone: "stop", project: repo.project, refresh: ["repos"], subject: folder(w.path) }
      : undefined;
  const branchTo = (b: BranchRow) => {
    const p = links.pull(b);
    if (p) return pullPath(p.id);
    const w = links.worktree(b);
    if (w?.listed) return repoPath(w.path);
    return b.current ? at({}, "commits") : undefined;
  };

  // Where each fact was read from: a file (a string source opens in the editor), or the exact git command.
  const headFile = repo.headFile ?? <Mono>.git/HEAD</Mono>;
  const configFile = repo.configFile ?? <Mono>.git/config</Mono>;
  const common = repo.commonDir ?? repo.gitDir;
  const defaultSource = repo.remote && common ? `${common}/refs/remotes/${repo.remote}/HEAD` : <Mono>{repo.remote ? `git remote show ${repo.remote}` : "git remote"}</Mono>;
  const fetchSource = repo.gitDir ? `${repo.gitDir}/FETCH_HEAD` : <Mono>.git/FETCH_HEAD</Mono>;
  const status = <Mono>git status --porcelain=v2 --branch</Mono>;
  const log1 = <Mono>git log -1</Mono>;
  const n = (v: number | undefined, one: string) => (broken ? "Unknown" : plural(v ?? 0, one));
  const fields: FieldRow[] = [
    { field: "Branch", value: broken && !repo.branch ? "Unknown" : repo.branch ? <Mono>{repo.branch}</Mono> : `Detached at ${repo.head ?? "?"}`, source: headFile },
    { field: "Upstream", value: broken ? "Unknown" : repo.upstream ? <Mono>{repo.upstream}{repo.upstreamGone ? " (deleted on the remote)" : ""}</Mono> : "None", source: configFile },
    { field: "To push", value: toPush && !broken ? <Go to={at({ commits: "toPush", day: null }, "commits")}>{plural(toPush, "commit")}</Go> : n(toPush, "commit"), source: ahead ? status : <Mono>git rev-list --count HEAD --not --remotes</Mono>, action: toPush && !push.disabled ? push : undefined },
    { field: "To pull", value: behind && !broken ? <Go to={at({ commits: "toPull", day: null }, "commits")}>{plural(behind, "commit")}</Go> : n(behind, "commit"), source: status, action: behind ? pull : undefined },
    { field: "Changed", value: repo.changed && !broken ? <Go to={at({}, "files")}>{plural(repo.changed, "file")}</Go> : n(repo.changed, "file"), source: status },
    { field: "Staged", value: n(repo.staged, "file"), source: status },
    { field: "Not staged", value: n(repo.unstaged, "file"), source: status },
    { field: "New", value: n(repo.untracked, "file"), source: status },
    ...(repo.conflicts ? [{ field: "Conflicts", value: <Status tone="stop">{plural(repo.conflicts, "file")}</Status>, source: status }] : []),
    { field: "Default branch", value: repo.defaultBranch ? <Mono>{repo.defaultBranch}</Mono> : "Unknown", source: defaultSource, action: sync.disabled ? undefined : sync },
    { field: "Remote", value: repo.remoteUrl ? <Mono>{repo.remoteUrl}</Mono> : "None", source: configFile },
    { field: "GitHub", value: repo.github ?? "Not on GitHub", source: configFile, action: repo.github ? onGitHub : undefined },
    { field: "Last commit", value: repo.lastCommitSubject ? (repo.lastCommitHash ? <Go to={at({ commit: repo.lastCommitHash }, "commit")}>{repo.lastCommitSubject}</Go> : repo.lastCommitSubject) : "No commits yet", source: log1 },
    ...(repo.lastCommitAt ? [{ field: "Committed", value: fmt.ago(repo.lastCommitAt), source: log1 }] : []),
    ...(repo.lastCommitAuthor ? [{ field: "By", value: repo.lastCommitAuthor, source: log1 }] : []),
    ...(repo.lastCommitHash ? [{ field: "Hash", value: <Mono>{repo.lastCommitHash}</Mono>, source: log1 }] : []),
    { field: "Last fetched", value: repo.fetchedAt ? fmt.ago(repo.fetchedAt) : "Never", source: fetchSource, action: fetch.disabled ? undefined : fetch },
    { field: "Project", value: <Go to={`/projects/${fmt.enc(repo.project)}`}>{repo.projectName}</Go>, source: <Mono>{repo.path}</Mono> },
    ...(repo.worktreeOf ? [{ field: "Worktree of", value: <Go to={repoPath(repo.worktreeOf)}>{folder(repo.worktreeOf)}</Go>, source: `${repo.path}/.git` }] : []),
  ];

  // The commits shown: the day or set that was picked (read from git for it), else the last 50 on HEAD.
  const picking = !!(day || only);
  const commits: CommitRow[] = picking ? (picked.data?.commits ?? []) : repo.commits;
  const total90 = repo.commitDays.reduce((n, d) => n + d.commits, 0);
  const commitColumns: Column<CommitRow>[] = [
    { key: "subject", header: "Commit", value: (c) => c.subject },
    { key: "suggested", header: "Suggested", plain: true, value: (c) => (c.hash === commit ? "Showing" : "See commit"), cell: (c) => <ActionButton action={c.hash === commit ? { label: "Showing", kind: "nav", to: at({ commit: null }), current: true } : { label: "See commit", kind: "nav", to: at({ commit: c.hash }, "commit") }} /> },
    { key: "when", header: "When", value: (c) => c.at, cell: (c) => fmt.dateTime(c.at) },
    { key: "author", header: "Author", value: (c) => c.author },
    { key: "hash", header: "Hash", value: (c) => c.hash, mono: true },
  ];
  const commitsNote = day ? `Only ${fmt.day(day)}, every branch` : only === "toPush" ? "Only the commits to push" : only === "toPull" ? "Only the commits to pull" : `Last ${repo.commits.length} on ${repo.branch ?? "this checkout"}`;
  // When git could not read the repository its lists came back empty, not because there is nothing in them.
  const notRead = (what: string) => ({ title: "Not read", body: `Git could not read this repository, so its ${what} are unknown.` });
  const showAll: ActionDef = { label: "Show all", kind: "nav", to: at({ day: null, commits: null }, "commits") };

  return (
    <Page
      title={repo.name}
      sub={<><Mono>{repo.path}</Mono> on <Mono>{repo.branch ?? `detached ${repo.head ?? ""}`}</Mono>{repo.github ? <> · {repo.github}</> : null}</>}
      crumbs={[{ to: "/repos", label: "Repositories" }]}
      actions={[fetch, pull, push]}
    >
      {broken ? (
        <Problem title="Git could not read this repository" error={repo.error} retry={() => q.refetch()} />
      ) : (
        <Section title="Where the changes are" note="From your files to the remote" actions={[sync]}>
          <Flow
            height={130}
            nodes={flow}
            edges={flow.slice(1).map((n, i) => ({ from: flow[i].id, to: n.id }))}
            onPick={(node) => {
              if (node === "pr" && prNode) void run(prNode);
              else if (node === "pr") navigate(at({}, "pulls"));
              else if (node === "work" || node === "staged") navigate(at({ file: WHOLE }, "diff"));
              else if (node === "local") navigate(toPush ? at({ commits: "toPush", day: null }, "commits") : at({}, "commits"));
              else if (node === "remote") navigate(behind ? at({ commits: "toPull", day: null }, "commits") : at({}, "details"));
            }}
          />
        </Section>
      )}
      <Split
        main={
          <>
            <Anchor id="files">
              <Section
                title="Changed files"
                note={broken ? "Unknown" : `${repo.files.length} changed`}
                actions={repo.files.length ? [{ label: file === WHOLE ? "Hide whole diff" : "See whole diff", kind: "nav", to: file === WHOLE ? at({ file: null }) : at({ file: WHOLE }, "diff") }] : undefined}
              >
                <DataTable id="repo.files"
                  rows={repo.files}
                  columns={filled(repo.files, fileColumns)}
                  rowKey={(f) => f.path}
                  rowTo={(f) => (f.path === file ? at({ file: null }) : at({ file: f.path }, "diff"))}
                  tone={(f) => (f.conflict ? "stop" : f.path === file ? "act" : undefined)}
                  empty={broken ? { title: "Not read", body: "Git could not read this repository, so its changed files are unknown." } : { title: "Nothing has changed", body: "The working copy matches the last commit." }}
                />
                {repo.files.length && !broken ? <CommitBox key={repo.id} repo={repo} file={file} /> : null}
              </Section>
            </Anchor>
            {file ? (
              <Anchor id="diff">
                <Section
                  title={file === WHOLE ? "Whole diff" : `Changes in ${file}`}
                  note={<Mono>{file === WHOLE ? "git diff HEAD" : `git diff HEAD -- ${file}`}</Mono>}
                  actions={[{ label: "Close", kind: "nav", to: at({ file: null }) }]}
                >
                  <DiffPanel id={id} path={file} />
                </Section>
              </Anchor>
            ) : null}
            <Anchor id="pulls">
              <Section title="Pull requests" note={pulls.data?.repo ? <Mono>gh pr list -R {pulls.data.repo}</Mono> : (repo.github ?? undefined)} actions={[...(onDefault ? [] : [openPr]), onGitHub]}>
                {!repo.github ? (
                  <Empty title="Not on GitHub" body="This repository has no GitHub remote, so there are no pull requests to show." />
                ) : pulls.isLoading ? (
                  <Loading what="Asking GitHub" />
                ) : pulls.error ? (
                  <Problem error={pulls.error} retry={() => pulls.refetch()} />
                ) : pulls.data && !pulls.data.available ? (
                  <Empty title={pulls.data.reason ?? "GitHub is not available"} body={pulls.data.fix ? <>Run <Mono>{pulls.data.fix}</Mono> in a terminal.</> : undefined} action={pulls.data.fix ? { label: "Set up GitHub", kind: "launch", cmd: "pulls.setup", project: repo.project } : undefined} />
                ) : pulls.data?.error ? (
                  <Problem title="GitHub did not answer" error={pulls.data.error} retry={() => pulls.refetch()} />
                ) : (
                  <DataTable id="repo.pulls"
                    rows={pullRows}
                    columns={filled(pullRows, pullColumns(login))}
                    rowKey={(p) => p.id}
                    rowTo={(p) => pullPath(p.id)}
                    tone={(p) => {
                      const t = suggestRepoPull(p, login).tone;
                      return t === "none" ? undefined : t;
                    }}
                    empty={{ title: "No open pull requests", body: onDefault ? undefined : "Push this branch and open one when the work is ready.", action: openPr.disabled ? undefined : openPr }}
                  />
                )}
                {pulls.data?.available && !pulls.data.error && !login && pullRows.length ? (
                  <div className="border-b border-hair px-4 py-1 text-xs text-mute">GitHub did not say who you are signed in as, so nothing here is offered a merge. Yours are suggested on the Pull requests screen.</div>
                ) : null}
              </Section>
            </Anchor>
            <Anchor id="branches">
              <Section title="Branches" note={<><span>{repo.branches.length} local · </span><Mono>git for-each-ref refs/heads</Mono></>}>
                <DataTable id="repo.branches" rows={repo.branches} columns={filled(repo.branches, branchColumns(links))} rowKey={(b) => b.name} rowTo={branchTo} tone={(b) => (b.current ? "go" : undefined)} empty={broken ? notRead("branches") : { title: "No branches yet" }} />
              </Section>
            </Anchor>
            <Anchor id="commits">
              <Section title="Recent commits" note={picking && picked.data ? <Mono>{picked.data.command}</Mono> : commitsNote} actions={picking ? [showAll] : undefined}>
                {picking ? <div className="border-b border-hair px-4 py-1 text-xs text-mute">{commitsNote}{picked.data?.truncated ? " · only the first 200 are listed" : ""}</div> : null}
                {picking && picked.isLoading ? (
                  <Loading what="Reading those commits" />
                ) : picking && picked.error ? (
                  <Problem title="Those commits could not be read" error={picked.error} retry={() => picked.refetch()} />
                ) : (
                  <DataTable id="repo.commits"
                    rows={commits}
                    columns={commitColumns}
                    rowKey={(c) => c.hash}
                    rowTo={(c) => at({ commit: c.hash }, "commit")}
                    tone={(c) => (c.hash === commit ? "act" : undefined)}
                    empty={broken && !picking ? notRead("commits") : { title: day ? `No commits on ${fmt.day(day)}` : only === "toPush" ? "Nothing to push" : only === "toPull" ? "Nothing to pull" : "No commits yet" }}
                  />
                )}
              </Section>
            </Anchor>
            {commit ? (
              <Anchor id="commit">
                <Section title={`Commit ${commit}`} note={<Mono>git show {commit}</Mono>} actions={[{ label: "Close", kind: "nav", to: at({ commit: null }, "commits") }]}>
                  <CommitPanel id={id} hash={commit} />
                </Section>
              </Anchor>
            ) : null}
          </>
        }
        side={
          <>
            <Anchor id="details">
              <Section title="Details">
                <FieldTable rows={fields} />
              </Section>
            </Anchor>
            <Anchor id="days">
              <Section title="Commits by day" note={<><span>{total90} in 90 days, all branches · </span><Mono>git log --branches --remotes --since=90.days.ago</Mono></>}>
                {total90 ? (
                  <>
                    <Bars data={repo.commitDays} series={[{ key: "commits", label: "Commits" }]} height={160} onPick={(row) => navigate(at({ day: String(row.day), commits: null }, "commits"))} />
                    <DayChips days={repo.commitDays.map((d) => ({ day: d.day, count: d.commits }))} current={day} to={(d) => at({ day: d, commits: null }, "commits")} />
                  </>
                ) : broken ? (
                  <Empty {...notRead("commits by day")} />
                ) : (
                  <Empty title="No commits in the last 90 days" />
                )}
              </Section>
            </Anchor>
            {repo.stashList.length ? (
              <Anchor id="stashes">
                <Section title="Stashes" note={<><span>{repo.stashList.length} set aside · </span><Mono>git stash list</Mono></>}>
                  <DataTable id="repo.stashes" rows={repo.stashList} columns={stashColumns(repo)} rowKey={(s) => s.ref} />
                </Section>
              </Anchor>
            ) : null}
            {repo.worktreeList.length > 1 ? (
              <Anchor id="worktrees">
                <Section title="Worktrees" note={<><span>{repo.worktreeList.length} checkouts share this repository · </span><Mono>git worktree list</Mono></>}>
                  <DataTable<WorktreeRow> id="repo.worktrees"
                    rows={repo.worktreeList}
                    columns={[
                      {
                        key: "name",
                        header: "Checkout",
                        value: (w) => folder(w.path),
                        cell: (w) => (w.path !== repo.id && listed.has(w.path) ? <Go to={repoPath(w.path)}>{folder(w.path)}</Go> : folder(w.path)),
                      },
                      {
                        key: "suggested",
                        header: "Suggested",
                        plain: true,
                        value: (w) => (w.path === repo.id ? "Here" : listed.has(w.path) ? "Go to checkout" : null),
                        cell: (w) => (w.path === repo.id ? <Status tone="go">Here</Status> : listed.has(w.path) ? <ActionButton action={{ label: "Go to checkout", kind: "nav", to: repoPath(w.path), subject: folder(w.path) }} /> : <Dash />),
                      },
                      { key: "branch", header: "Branch", value: (w) => w.branch ?? (w.detached ? "detached" : null), mono: true },
                      { key: "kind", header: "Kind", value: (w) => (w.main ? "Main" : w.prunable ? "Missing" : w.locked ? "Locked" : "Linked") },
                      { key: "changed", header: "Changed", value: (w) => w.changed ?? null, align: "right" },
                      { key: "path", header: "Folder", value: (w) => w.shown, mono: true },
                      {
                        key: "remove",
                        header: "",
                        plain: true,
                        cell: (w) => {
                          const a = removeWorktree(w);
                          return a ? <ActionButton action={a} /> : null;
                        },
                      },
                    ]}
                    rowKey={(w) => w.path}
                    rowTo={(w) => (w.path !== repo.id && listed.has(w.path) ? repoPath(w.path) : undefined)}
                    tone={(w) => (w.prunable ? "warn" : w.path === repo.id ? "go" : undefined)}
                  />
                </Section>
              </Anchor>
            ) : null}
            <Anchor id="remotes">
              <Section title="Remotes" note={repo.configFile ? <Source value={repo.configFile} className="font-mono" /> : undefined}>
                <DataTable id="repo.remotes" rows={repo.remotes} columns={filled(repo.remotes, remoteColumns(repo))} rowKey={(r) => r.name} empty={broken && !repo.remotes.length ? notRead("remotes") : { title: "No remote", body: <>Add one with <Mono>git remote add origin &lt;address&gt;</Mono>.</> }} />
              </Section>
            </Anchor>
          </>
        }
      />
    </Page>
  );
}
