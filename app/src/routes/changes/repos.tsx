import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { ActionButton, Actions, DataTable, Go, Loading, Page, Problem, Section, useCall, fmt, type ActionDef, type Column, type TabDef } from "@/components/bolt";
import { filled } from "../filled";
import { Dash } from "./parts";
import { pullsPath, usePulls } from "./pulls";
import { repoPath, suggestRepo } from "./suggest";
import type { PullRow, RepoList, RepoRow, RepoVisibility } from "./types";

const num = (n: number | undefined) => (n ? n : null);
const folder = (path: string) => path.split("/").pop() || path;
/** Commits only this Mac has: ahead of the upstream, or on no remote when the branch has none. */
const toPush = (r: RepoRow) => r.ahead || r.unpublished;

type Show = "all" | "need" | "main" | "worktrees";
const SHOW: Record<Show, (r: RepoRow) => boolean> = {
  all: () => true,
  need: (r) => rank(r) < 4,
  main: (r) => !r.linkedWorktree,
  worktrees: (r) => !!r.linkedWorktree,
};
/** What an empty tab says, when repositories were found but none fits it. */
const EMPTY: Record<Show, string> = {
  all: "No repositories found",
  need: "Nothing to pull, push or commit",
  main: "No main checkouts",
  worktrees: "No linked worktrees",
};

/** What GitHub knows about a row, joined in when it answers. The table is complete without it. */
interface Extra {
  visibility: (r: RepoRow) => string | null;
  pulls: (r: RepoRow) => number | null;
}

function rowActions(r: RepoRow): ActionDef[] {
  const out: ActionDef[] = [];
  if (r.changed) out.push({ label: "See diff", kind: "nav", to: `${repoPath(r.id)}?file=*`, subject: r.name });
  if (r.github) out.push({ label: "Open on GitHub", kind: "launch", cmd: "repos.openRemote", args: { id: r.id }, project: r.project, subject: r.name });
  return out;
}

function columns(extra: Extra, pullFor: (r: RepoRow) => PullRow | null | undefined): Column<RepoRow>[] {
  return [
    { key: "name", header: "Repository", value: (r) => r.name, cell: (r) => <Go to={repoPath(r.id)}>{r.name}</Go> },
    { key: "suggested", header: "Suggested", plain: true, value: (r) => suggestRepo(r, pullFor(r)).action.label, cell: (r) => <ActionButton action={{ ...suggestRepo(r, pullFor(r)).action, subject: r.name }} /> },
    {
      key: "worktreeOf",
      header: "Worktree of",
      value: (r) => (r.worktreeOf ? folder(r.worktreeOf) : null),
      cell: (r) => (r.worktreeOf ? <Go to={repoPath(r.worktreeOf)}>{folder(r.worktreeOf)}</Go> : <Dash />),
    },
    { key: "branch", header: "Branch", value: (r) => r.branch ?? (r.detached ? `detached at ${r.head ?? "?"}` : null), mono: true },
    { key: "changed", header: "Changed", value: (r) => num(r.changed), align: "right" },
    { key: "ahead", header: "To push", value: (r) => num(toPush(r)), align: "right" },
    { key: "behind", header: "To pull", value: (r) => num(r.behind), align: "right" },
    // The count leads to those pull requests, narrowed to this repository.
    {
      key: "prs",
      header: "PRs",
      value: (r) => extra.pulls(r),
      align: "right",
      cell: (r) => {
        const n = extra.pulls(r);
        return n && r.github ? <Go to={pullsPath("yours", { repo: r.github })}>{n}</Go> : <Dash />;
      },
    },
    { key: "subject", header: "Last commit", value: (r) => r.lastCommitSubject },
    { key: "when", header: "When", value: (r) => r.lastCommitAt, cell: (r) => fmt.ago(r.lastCommitAt) },
    // Branches and stashes belong to the main checkout; repeating them on 50 worktrees says nothing.
    // Each count leads to the rows behind it on the repository's screen.
    {
      key: "branches",
      header: "Branches",
      value: (r) => (r.linkedWorktree ? null : num(r.branchCount)),
      align: "right",
      cell: (r) => (!r.linkedWorktree && num(r.branchCount) ? <Go to={`${repoPath(r.id)}#branches`}>{r.branchCount}</Go> : <Dash />),
    },
    {
      key: "stashes",
      header: "Stashes",
      value: (r) => (r.linkedWorktree ? null : num(r.stashes)),
      align: "right",
      cell: (r) => (!r.linkedWorktree && num(r.stashes) ? <Go to={`${repoPath(r.id)}#stashes`}>{r.stashes}</Go> : <Dash />),
    },
    { key: "visibility", header: "Visibility", value: (r) => extra.visibility(r) },
    { key: "staged", header: "Staged", value: (r) => num(r.staged), align: "right" },
    { key: "untracked", header: "New", value: (r) => num(r.untracked), align: "right" },
    { key: "conflicts", header: "Conflicts", value: (r) => num(r.conflicts), align: "right" },
    { key: "upstream", header: "Upstream", value: (r) => r.upstream, mono: true },
    { key: "default", header: "Default", value: (r) => r.defaultBranch, mono: true },
    { key: "kind", header: "Checkout", value: (r) => (r.linkedWorktree ? "Worktree" : (r.worktrees ?? 1) > 1 ? `Main of ${r.worktrees}` : "Main") },
    { key: "github", header: "GitHub", value: (r) => r.github, mono: true },
    { key: "remote", header: "Remote", value: (r) => r.remoteUrl, mono: true },
    { key: "fetched", header: "Fetched", value: (r) => r.fetchedAt, cell: (r) => fmt.ago(r.fetchedAt) },
    { key: "path", header: "Path", value: (r) => r.path, mono: true },
    { key: "actions", header: "", plain: true, cell: (r) => <Actions actions={rowActions(r)} /> },
  ];
}

/** Rows that need the operator come first: conflicts, behind, ahead, changed, then the rest by last commit. */
function rank(r: RepoRow): number {
  if (r.error || r.conflicts) return 0;
  if (r.behind) return 1;
  if (toPush(r)) return 2;
  if (r.changed) return 3;
  return 4;
}

/** The instant of an ISO time with any offset, for sorting; a missing or bad one sorts as oldest. */
function when(at: string | null | undefined): number {
  const t = at ? Date.parse(at) : NaN;
  return Number.isNaN(t) ? -Infinity : t;
}

export function Repos() {
  const q = useCall<RepoList>("repos.list");
  // Both of these ask GitHub and take a few seconds; the table shows first and they fill in.
  const visibility = useCall<RepoVisibility>("repos.visibility", {}, { staleTime: 600_000 });
  const yours = usePulls("yours");
  // Which of your open pull requests belongs to a row's branch: null once GitHub has answered and there is none,
  // undefined while it has not, so a pushed branch suggests "Open pull request" only when that is known.
  const pullFor = useMemo(() => {
    // Matched on the GitHub repository, not the folder name: a worktree's folder is named after the worktree.
    // When the page stops short of the total, a branch with no row here may still have one on GitHub: unknown, not none.
    const known = yours.data?.available ? (yours.data.yours ?? []) : null;
    const complete = known ? (yours.data?.totals?.yours ?? known.length) <= known.length : false;
    return (r: RepoRow): PullRow | null | undefined => {
      if (!known) return undefined;
      const gh = r.github?.toLowerCase();
      const hit = gh ? known.find((p) => p.repo.toLowerCase() === gh && p.branch === r.branch) : undefined;
      return hit ?? (complete && gh ? null : undefined);
    };
  }, [yours.data]);

  const extra = useMemo<Extra>(() => {
    const open = new Map<string, number>();
    for (const p of yours.data?.yours ?? []) open.set(p.repo.toLowerCase(), (open.get(p.repo.toLowerCase()) ?? 0) + 1);
    const known = yours.data?.available === true;
    const vis = visibility.data?.repos ?? {};
    const word = (v: string | null | undefined) => (v ? v[0].toUpperCase() + v.slice(1) : null);
    return {
      visibility: (r) => (r.github ? word(vis[r.github.toLowerCase()]?.visibility) : r.remote ? null : "Local only"),
      // One count per repository: a linked worktree shares its main checkout's pull requests.
      pulls: (r) => (known && r.github && !r.linkedWorktree ? open.get(r.github.toLowerCase()) ?? null : null),
    };
  }, [yours.data, visibility.data]);
  const [params] = useSearchParams();
  const asked = params.get("show") as Show | null;
  const show: Show = asked && asked in SHOW ? asked : "all";

  const found = [...(q.data?.repos ?? [])].sort((a, b) => rank(a) - rank(b) || when(b.lastCommitAt) - when(a.lastCommitAt));
  const need = found.filter(SHOW.need).length;
  const rows = found.filter(SHOW[show]);
  const cols = filled(rows, columns(extra, pullFor));
  const tab = (id: Show, label: string): TabDef => ({ to: id === "all" ? "/repos" : `/repos?show=${id}`, label, count: found.filter(SHOW[id]).length });
  const tabs = found.length ? [tab("all", "All"), tab("need", "Needs you"), tab("main", "Main checkouts"), ...(found.some(SHOW.worktrees) ? [tab("worktrees", "Worktrees")] : [])] : undefined;
  // The PRs and Visibility columns come from GitHub and fill in later; until then the header says why they are not here.
  const github = yours.isLoading || visibility.isLoading
    ? "still asking GitHub for pull requests and visibility"
    : yours.data?.available === false
      ? `${yours.data.reason ?? "GitHub is not available"}; pull requests and visibility need ${yours.data.fix ?? "gh"}`
      : yours.error || visibility.error
        ? "GitHub did not answer, so pull requests and visibility are not shown"
        : null;
  return (
    <Page title="Repositories" sub="Local checkouts against their remotes. Pull what is behind, push what is ahead, review what changed." tabs={tabs}>
      <Section
        title="Repositories"
        note={
          q.data ? (
            <>
              {found.length} found · <Go to="/repos?show=need">{need} with something to pull, push or commit</Go>
              {github ? <> · {github}</> : null}
            </>
          ) : undefined
        }
      >
        {q.isLoading ? (
          <Loading what="Reading every repository" />
        ) : q.error ? (
          <Problem error={q.error} retry={() => q.refetch()} />
        ) : (
          <DataTable id="repos"
            rows={rows}
            columns={cols}
            rowKey={(r) => r.id}
            rowTo={(r) => repoPath(r.id)}
            projectOf={(r) => r.project}
            tone={(r) => suggestRepo(r, pullFor(r)).tone}
            empty={{
              title: found.length ? EMPTY[show] : "No repositories found",
              body: found.length ? undefined : `MacBolt looks for git projects in ${q.data?.roots?.length ? q.data.roots.join(", ") : "~/projects"}. Add your code folders in Settings.`,
              action: found.length ? { label: "Show all repositories", kind: "nav", to: "/repos" } : { label: "Open Settings", kind: "nav", to: "/settings" },
            }}
          />
        )}
      </Section>
    </Page>
  );
}
