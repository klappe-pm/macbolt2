import { useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ActionButton, Bars, CodeEditor, DataTable, DiffView, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Split, Status,
  useCall, useRunAction, fmt, type ActionDef, type Column, type FieldRow, type FlowNode,
} from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { filled } from "../filled";
import { BOTH, byUrgency, checksText, checksTone, plural, pullPath, repoPath, reviewText, suggestPull, ownUpstream } from "./suggest";
import type { BranchRow, CommitRow, FileChange, FileDiff, PullRow, RemoteRow, RepoDetail as Detail, RepoList, RepoPulls, StashRow, WorktreeRow } from "./types";

const WHOLE = "*";
const localDay = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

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

/** Message and Commit. Commits everything, or only the file being looked at. */
function CommitBox({ repo, file }: { repo: Detail; file: string | null }) {
  const run = useRunAction();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = message.trim().length > 0 && !busy;
  const commit = async (paths?: string[]) => {
    setBusy(true);
    const result = await run({
      label: "Commit",
      kind: "change",
      cmd: "repos.commit",
      args: paths ? { id: repo.id, message, paths } : { id: repo.id, message },
      project: repo.project,
      refresh: BOTH,
    });
    setBusy(false);
    if (result?.done && result.ok !== false) setMessage("");
  };
  return (
    <div className="flex flex-wrap items-start gap-2 border-b border-hair px-4 py-2">
      <Textarea
        aria-label="Commit message"
        placeholder={`What changed, in one line (commits on ${repo.branch ?? "a detached HEAD"})`}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        className="min-h-9 min-w-64 flex-1 rounded-sm py-1.5 text-sm"
      />
      <Button size="sm" disabled={!ready} className="border border-act bg-act font-semibold text-act-on hover:bg-act/85" onClick={() => void commit()}>
        Commit all {repo.files.length}
      </Button>
      {file && file !== WHOLE ? (
        <Button size="sm" variant="outline" disabled={!ready} className="font-semibold" onClick={() => void commit([file])}>
          Commit this file only
        </Button>
      ) : null}
      <ActionButton size="sm" action={{ label: "Stash all", kind: "change", cmd: "repos.stash", args: { id: repo.id }, project: repo.project }} />
    </div>
  );
}

const pullColumns: Column<PullRow>[] = [
  { key: "pr", header: "PR", value: (p) => p.number, cell: (p) => <Go to={pullPath(p.id)}>#{p.number}</Go> },
  { key: "suggested", header: "Suggested", plain: true, value: (p) => suggestPull(p, "yours").action.label, cell: (p) => <ActionButton action={suggestPull(p, "yours").action} /> },
  { key: "title", header: "Title", value: (p) => p.title },
  { key: "checks", header: "Checks", value: (p) => checksText(p.checks), cell: (p) => <Status tone={checksTone(p.checks)}>{checksText(p.checks)}</Status> },
  { key: "review", header: "Review", value: (p) => (p.review ? reviewText(p.review) : null) },
  { key: "draft", header: "Draft", value: (p) => (p.draft ? "Draft" : null) },
  { key: "branch", header: "Branch", value: (p) => p.branch, mono: true },
  { key: "updated", header: "Updated", value: (p) => p.updatedAt, cell: (p) => fmt.ago(p.updatedAt) },
  { key: "add", header: "+", value: (p) => p.additions, align: "right" },
  { key: "del", header: "−", value: (p) => p.deletions, align: "right" },
];

/** Where a branch leads: its open pull request, and the worktree that has it checked out. */
interface BranchLinks {
  pull: (b: BranchRow) => PullRow | undefined;
  worktree: (b: BranchRow) => { path: string; listed: boolean } | undefined;
}

const folder = (path: string) => path.split("/").pop() || path;

const branchColumns = (links: BranchLinks): Column<BranchRow>[] => [
  { key: "name", header: "Branch", value: (b) => b.name, mono: true },
  {
    key: "pull",
    header: "Pull request",
    value: (b) => links.pull(b)?.number,
    cell: (b) => {
      const p = links.pull(b);
      return p ? <Go to={pullPath(p.id)}>#{p.number}</Go> : <span className="text-mute/60">–</span>;
    },
  },
  {
    key: "current",
    header: "Checked out in",
    value: (b) => (b.current ? "Here" : folder(links.worktree(b)?.path ?? "")),
    cell: (b) => {
      if (b.current) return <Status tone="go">Here</Status>;
      const w = links.worktree(b);
      if (!w) return <span className="text-mute/60">–</span>;
      return w.listed ? <Go to={repoPath(w.path)}>{folder(w.path)}</Go> : folder(w.path);
    },
  },
  { key: "ahead", header: "To push", value: (b) => b.ahead || null, align: "right" },
  { key: "behind", header: "To pull", value: (b) => b.behind || null, align: "right" },
  { key: "subject", header: "Last commit", value: (b) => b.subject },
  { key: "when", header: "Committed", value: (b) => b.lastCommitAt, cell: (b) => fmt.ago(b.lastCommitAt) },
  { key: "author", header: "Author", value: (b) => b.author },
  { key: "upstream", header: "Upstream", value: (b) => (b.upstreamGone ? `${b.upstream} (deleted)` : b.upstream), mono: true },
  { key: "hash", header: "Hash", value: (b) => b.hash, mono: true },
];

const commitColumns: Column<CommitRow>[] = [
  { key: "subject", header: "Commit", value: (c) => c.subject },
  { key: "when", header: "When", value: (c) => c.at, cell: (c) => fmt.dateTime(c.at) },
  { key: "author", header: "Author", value: (c) => c.author },
  { key: "hash", header: "Hash", value: (c) => c.hash, mono: true },
];

const stashColumns: Column<StashRow>[] = [
  { key: "ref", header: "Stash", value: (s) => s.ref, mono: true },
  { key: "message", header: "What", value: (s) => s.message },
  { key: "when", header: "Saved", value: (s) => s.at, cell: (s) => fmt.ago(s.at) },
];

const remoteColumns: Column<RemoteRow>[] = [
  { key: "name", header: "Remote", value: (r) => r.name, mono: true },
  { key: "url", header: "Address", value: (r) => r.url, mono: true },
  { key: "github", header: "GitHub", value: (r) => r.github, mono: true },
];

export function RepoDetail() {
  const id = fmt.dec(useParams().id);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const file = params.get("file");
  const [day, setDay] = useState<string | null>(null);
  const q = useCall<Detail>("repos.get", { id, pulls: false });
  const repo = q.data;
  const pulls = useCall<RepoPulls>("repos.pulls", { id }, { enabled: !!repo?.github, staleTime: 60_000 });
  // Only a worktree that is itself one of the listed repositories gets a link.
  const all = useCall<RepoList>("repos.list", {}, { enabled: (repo?.worktreeList.length ?? 0) > 1, staleTime: 60_000 });
  const listed = useMemo(() => new Set((all.data?.repos ?? []).map((r) => r.id)), [all.data]);

  const here = repoPath(id);
  const pick = (path: string | null) => setParams(path ? { file: path } : {}, { replace: true });

  const fileColumns = useMemo<Column<FileChange>[]>(
    () => [
      { key: "path", header: "File", value: (f) => f.path, mono: true },
      {
        key: "suggested",
        header: "Suggested",
        plain: true,
        value: (f) => (f.conflict ? "Resolve conflict" : "See changes"),
        cell: (f) => <ActionButton action={{ label: f.conflict ? "Resolve conflict" : "See changes", kind: "nav", to: `${here}?file=${fmt.enc(f.path)}`, tone: f.conflict ? "stop" : "plain" }} />,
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
        cell: (f) => <ActionButton action={{ label: "Discard", kind: "change", cmd: "repos.discard", args: { id, path: f.path }, tone: "stop", project: id }} />,
      },
    ],
    [here, id],
  );

  if (q.isLoading) return <Page title="Repository" crumbs={[{ to: "/repos", label: "Repositories" }]}><Loading what="Reading this repository" /></Page>;
  if (q.error || !repo)
    return (
      <Page title="Repository" crumbs={[{ to: "/repos", label: "Repositories" }]}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );

  const ahead = repo.ahead ?? 0;
  const behind = repo.behind ?? 0;
  // Without an upstream git counts nothing as ahead: these are the commits that are on no remote.
  const toPush = ahead || (repo.unpublished ?? 0);
  const onDefault = !!repo.branch && repo.branch === repo.defaultBranch;
  const noRemote = !repo.remote ? "This repository has no remote" : undefined;
  const noBranch = repo.detached ? "Not on a branch" : undefined;
  const base = { project: repo.project, refresh: BOTH };
  const fetch: ActionDef = { label: "Fetch", kind: "change", cmd: "repos.fetch", args: { id }, ...base, disabled: !!noRemote, reason: noRemote };
  const pull: ActionDef = {
    label: behind ? `Pull ${behind}` : "Pull", kind: "change", cmd: "repos.pull", args: { id }, ...base, tone: behind && !ahead ? "primary" : "plain",
    disabled: !repo.upstream, reason: noBranch ?? "This branch has no upstream to pull from. Push it first.",
  };
  const push: ActionDef = {
    label: !ownUpstream(repo) ? "Publish branch" : ahead ? `Push ${ahead}` : "Push", kind: "change", cmd: "repos.push", args: { id }, ...base, tone: toPush && !behind ? "primary" : "plain",
    disabled: !!(noRemote ?? noBranch), reason: noRemote ?? noBranch,
  };
  const prReason = !repo.github ? "This repository is not on GitHub" : noBranch ?? (onDefault ? `You are on ${repo.branch}, the default branch. Create a branch first.` : undefined);
  const openPr: ActionDef = { label: "Open pull request", kind: "change", cmd: "repos.openPr", args: { id }, ...base, disabled: !!prReason, reason: prReason };
  const syncReason = noRemote ?? noBranch ?? (!repo.defaultBranch ? "MacBolt could not tell which branch is the default" : undefined);
  const sync: ActionDef = { label: `Sync with ${repo.defaultBranch ?? "main"}`, kind: "change", cmd: "repos.syncMain", args: { id }, ...base, disabled: !!syncReason, reason: syncReason };
  const onGitHub: ActionDef = { label: "Open on GitHub", kind: "launch", cmd: "repos.openRemote", args: { id }, project: repo.project, disabled: !repo.github, reason: "This repository is not on GitHub" };

  const branchPull = pulls.data?.pulls.find((p) => p.branch === repo.branch);
  const notStaged = (repo.unstaged ?? 0) + (repo.untracked ?? 0);
  const flow: FlowNode[] = [
    { id: "work", label: "Working copy", detail: notStaged ? `${plural(notStaged, "file")} not staged` : "Nothing new", tone: notStaged ? "act" : "none" },
    { id: "staged", label: "Staged", detail: repo.staged ? `${plural(repo.staged, "file")} ready to commit` : "Nothing staged", tone: repo.staged ? "act" : "none" },
    { id: "local", label: repo.branch ?? "Detached", detail: toPush ? `${plural(toPush, "commit")} to push` : "Nothing to push", tone: toPush ? "act" : "none" },
    {
      id: "remote",
      label: repo.upstream ?? "Not published",
      detail: !repo.upstream ? "No upstream branch yet" : behind ? `${plural(behind, "commit")} to pull` : "Up to date as of the last fetch",
      tone: !repo.upstream ? "none" : behind ? "warn" : "go",
    },
    {
      id: "pr",
      label: branchPull ? `Pull request #${branchPull.number}` : "Pull request",
      detail: branchPull ? `Checks: ${checksText(branchPull.checks)}` : onDefault ? "Not needed on the default branch" : "None open for this branch",
      tone: branchPull ? checksTone(branchPull.checks) : "none",
    },
  ];

  const pullRows = [...(pulls.data?.pulls ?? [])].sort(byUrgency("yours"));
  const links: BranchLinks = {
    pull: (b) => pulls.data?.pulls.find((p) => p.branch === b.name),
    worktree: (b) => {
      const w = repo.worktreeList.find((x) => x.branch === b.name && x.path !== repo.id);
      return w && { path: w.path, listed: listed.has(w.path) };
    },
  };
  const branchTo = (b: BranchRow) => {
    const p = links.pull(b);
    if (p) return pullPath(p.id);
    const w = links.worktree(b);
    return w?.listed ? repoPath(w.path) : undefined;
  };

  const fields: FieldRow[] = [
    { field: "Branch", value: repo.branch ? <Mono>{repo.branch}</Mono> : `Detached at ${repo.head ?? "?"}`, source: ".git/HEAD" },
    { field: "Upstream", value: repo.upstream ? <Mono>{repo.upstream}</Mono> : "None", source: ".git/config" },
    { field: "To push", value: plural(toPush, "commit"), source: ahead ? "git status" : "git rev-list" },
    { field: "To pull", value: plural(behind, "commit"), source: "git status", action: behind ? pull : undefined },
    { field: "Changed files", value: `${repo.changed ?? 0} (${repo.staged ?? 0} staged, ${repo.unstaged ?? 0} changed, ${repo.untracked ?? 0} new)`, source: "git status" },
    { field: "Default branch", value: repo.defaultBranch ? <Mono>{repo.defaultBranch}</Mono> : "Unknown", source: "git remote", action: sync.disabled ? undefined : sync },
    { field: "Remote", value: repo.remoteUrl ? <Mono>{repo.remoteUrl}</Mono> : "None", source: ".git/config" },
    { field: "GitHub", value: repo.github ?? "Not on GitHub", source: ".git/config", action: repo.github ? onGitHub : undefined },
    { field: "Last commit", value: repo.lastCommitSubject ? `${repo.lastCommitSubject} (${fmt.ago(repo.lastCommitAt)}, ${repo.lastCommitAuthor})` : "No commits yet", source: "git log -1" },
    { field: "Last fetched", value: repo.fetchedAt ? fmt.ago(repo.fetchedAt) : "Never", source: "git fetch", action: fetch.disabled ? undefined : fetch },
    { field: "Project", value: <Go to={`/projects/${fmt.enc(repo.project)}`}>{repo.projectName}</Go> },
    ...(repo.worktreeOf ? [{ field: "Worktree of", value: <Go to={repoPath(repo.worktreeOf)}>{folder(repo.worktreeOf)}</Go> }] : []),
  ];

  const commits = day ? repo.commits.filter((c) => localDay(c.at) === day) : repo.commits;
  const total90 = repo.commitDays.reduce((n, d) => n + d.commits, 0);

  return (
    <Page
      title={repo.name}
      sub={<><Mono>{repo.path}</Mono> on <Mono>{repo.branch ?? `detached ${repo.head ?? ""}`}</Mono>{repo.github ? <> · {repo.github}</> : null}</>}
      crumbs={[{ to: "/repos", label: "Repositories" }]}
      actions={[fetch, pull, push]}
    >
      {repo.error ? <Problem title="Git could not read this repository" error={repo.error} retry={() => q.refetch()} /> : null}
      <Section title="Where the changes are" note="From your files to the remote" actions={[sync]}>
        <Flow
          height={130}
          nodes={flow}
          edges={flow.slice(1).map((n, i) => ({ from: flow[i].id, to: n.id }))}
          onPick={(node) => {
            if (node === "pr" && branchPull) navigate(pullPath(branchPull.id));
            else if (node === "work" || node === "staged") pick(WHOLE);
          }}
        />
      </Section>
      <Split
        main={
          <>
            <Section
              title="Changed files"
              note={`${repo.files.length} changed`}
              actions={repo.files.length ? [{ label: file === WHOLE ? "Hide whole diff" : "See whole diff", kind: "nav", to: file === WHOLE ? here : `${here}?file=${fmt.enc(WHOLE)}` }] : undefined}
            >
              <DataTable
                rows={repo.files}
                columns={filled(repo.files, fileColumns)}
                rowKey={(f) => f.path}
                onRowClick={(f) => pick(f.path === file ? null : f.path)}
                tone={(f) => (f.conflict ? "stop" : f.path === file ? "act" : undefined)}
                empty={{ title: "Nothing has changed", body: "The working copy matches the last commit." }}
              />
              {repo.files.length ? <CommitBox repo={repo} file={file} /> : null}
            </Section>
            {file ? (
              <Section
                title={file === WHOLE ? "Whole diff" : `Changes in ${file}`}
                note={file === WHOLE ? "Against the last commit" : undefined}
                actions={[{ label: "Close", kind: "nav", to: here }]}
              >
                <DiffPanel id={id} path={file} />
              </Section>
            ) : null}
            <Section title="Pull requests" note={pulls.data?.repo ?? repo.github ?? undefined} actions={[...(onDefault ? [] : [openPr]), onGitHub]}>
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
                <DataTable
                  rows={pullRows}
                  columns={filled(pullRows, pullColumns)}
                  rowKey={(p) => p.id}
                  rowTo={(p) => pullPath(p.id)}
                  tone={(p) => (p.checks.state === "fail" ? "stop" : undefined)}
                  empty={{ title: "No open pull requests", body: onDefault ? undefined : "Push this branch and open one when the work is ready.", action: openPr.disabled ? undefined : openPr }}
                />
              )}
            </Section>
            <Section title="Branches" note={`${repo.branches.length} local`}>
              <DataTable rows={repo.branches} columns={filled(repo.branches, branchColumns(links))} rowKey={(b) => b.name} rowTo={branchTo} tone={(b) => (b.current ? "go" : undefined)} empty={{ title: "No branches yet" }} />
            </Section>
            <Section
              title="Recent commits"
              note={day ? `Only ${fmt.day(day)}` : `Last ${repo.commits.length} on ${repo.branch ?? "this checkout"}`}
            >
              {day ? (
                <div className="border-b border-hair px-4 py-1 text-xs text-mute">
                  Showing {fmt.day(day)} only.{" "}
                  <button className="underline" onClick={() => setDay(null)}>
                    Show all
                  </button>
                </div>
              ) : null}
              <DataTable
                rows={commits}
                columns={commitColumns}
                rowKey={(c) => c.hash}
                empty={{ title: day ? "None of the recent commits on this branch are from that day" : "No commits yet", body: day ? "The chart counts every branch; this table lists the branch that is checked out." : undefined }}
              />
            </Section>
          </>
        }
        side={
          <>
            <Section title="Details">
              <FieldTable rows={fields} />
            </Section>
            <Section title="Commits by day" note={`${total90} in 90 days, all branches`}>
              {total90 ? (
                <Bars data={repo.commitDays} series={[{ key: "commits", label: "Commits" }]} height={160} onPick={(row) => setDay(String(row.day))} />
              ) : (
                <Empty title="No commits in the last 90 days" />
              )}
            </Section>
            {repo.stashList.length ? (
              <Section title="Stashes" note={`${repo.stashList.length} set aside`}>
                <DataTable rows={repo.stashList} columns={stashColumns} rowKey={(s) => s.ref} />
              </Section>
            ) : null}
            {repo.worktreeList.length > 1 ? (
              <Section title="Worktrees" note={`${repo.worktreeList.length} checkouts share this repository`}>
                <DataTable<WorktreeRow>
                  rows={repo.worktreeList}
                  columns={[
                    {
                      key: "name",
                      header: "Checkout",
                      value: (w) => folder(w.path),
                      cell: (w) => (w.path !== repo.id && listed.has(w.path) ? <Go to={repoPath(w.path)}>{folder(w.path)}</Go> : folder(w.path)),
                    },
                    { key: "branch", header: "Branch", value: (w) => w.branch ?? (w.detached ? "detached" : null), mono: true },
                    { key: "kind", header: "Kind", value: (w) => (w.main ? "Main" : w.prunable ? "Missing" : w.locked ? "Locked" : "Linked") },
                    { key: "path", header: "Folder", value: (w) => w.shown, mono: true },
                  ]}
                  rowKey={(w) => w.path}
                  rowTo={(w) => (w.path !== repo.id && listed.has(w.path) ? repoPath(w.path) : undefined)}
                  tone={(w) => (w.prunable ? "warn" : w.path === repo.id ? "go" : undefined)}
                />
              </Section>
            ) : null}
            <Section title="Remotes" note={repo.configFile ?? undefined}>
              <DataTable rows={repo.remotes} columns={remoteColumns} rowKey={(r) => r.name} empty={{ title: "No remote", body: <>Add one with <Mono>git remote add origin &lt;address&gt;</Mono>.</> }} />
            </Section>
          </>
        }
      />
    </Page>
  );
}
