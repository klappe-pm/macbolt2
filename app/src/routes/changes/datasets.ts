import type { Dataset, Field, FieldKind } from "@/lib/datasets";
import { rowsAt } from "@/lib/datasets";
import { fmt } from "@/components/bolt";
import { pullPath, repoPath, suggestPull, suggestRepo } from "./suggest";
import type { PullGroup, PullRow, RepoRow } from "./types";

/**
 * The datasets of the Changes domain: what a view's panel can show and the Inspector can name.
 *
 * Only commands that run without a record id are here. The sub-tables of one repository (`repos.get`:
 * files, branches, stashes, worktrees, commits, remotes, commits by day) and of one pull request
 * (`pulls.get`: checks, files, commits, reviews, comments, events, activity by day) need an `id`, which
 * the `Dataset` type cannot carry yet; they stay on their detail screens.
 */

type Opts = Pick<Field, "numeric" | "groupable" | "mono" | "secondary">;
const f = (key: string, label: string, kind: FieldKind, opts: Opts = {}): Field => ({ key, label, kind, ...opts });
const n = (key: string, label: string, opts: Opts = {}): Field => f(key, label, "number", { numeric: true, ...opts });

const repoFields: Field[] = [
  f("name", "Repository", "text"),
  f("project", "Project", "path", { secondary: true }),
  f("branch", "Branch", "text", { mono: true }),
  n("changed", "Changed"),
  n("ahead", "To push"),
  n("behind", "To pull"),
  n("unpublished", "Unpublished", { secondary: true }),
  n("conflicts", "Conflicts"),
  f("lastCommitSubject", "Last commit", "text"),
  f("lastCommitAt", "When", "date"),
  f("lastCommitAuthor", "Author", "text", { groupable: true, secondary: true }),
  f("lastCommitHash", "Hash", "id", { mono: true, secondary: true }),
  n("staged", "Staged", { secondary: true }),
  n("unstaged", "Not staged", { secondary: true }),
  n("untracked", "New", { secondary: true }),
  n("stashes", "Stashes", { secondary: true }),
  n("branchCount", "Branches", { secondary: true }),
  n("worktrees", "Worktrees", { secondary: true }),
  f("linkedWorktree", "Worktree", "boolean", { groupable: true, secondary: true }),
  f("worktreeOf", "Worktree of", "path", { secondary: true }),
  f("upstream", "Upstream", "text", { mono: true, secondary: true }),
  f("defaultBranch", "Default", "text", { mono: true, secondary: true }),
  f("github", "GitHub", "text", { mono: true, groupable: true, secondary: true }),
  f("remote", "Remote", "text", { groupable: true, secondary: true }),
  f("remoteUrl", "Remote address", "url", { mono: true, secondary: true }),
  f("fetchedAt", "Fetched", "date", { secondary: true }),
  f("detached", "Detached", "boolean", { secondary: true }),
  f("head", "Head", "id", { mono: true, secondary: true }),
  f("path", "Path", "path", { mono: true, secondary: true }),
  f("error", "Problem", "text", { secondary: true }),
];

const pullFields = (group: PullGroup): Field[] => [
  f("id", "PR", "id"),
  f("title", "Title", "text"),
  f("repoName", "Repository", "text", { groupable: true }),
  // A number that names the pull request: written as it is ("1234", not "1,234"), never added up.
  f("number", "Number", "id", { mono: true, secondary: true }),
  f("state", "State", "enum", { groupable: true, secondary: group !== "merged" }),
  f("draft", "Draft", "boolean", { groupable: true, secondary: group === "merged" }),
  f("checks.state", "Checks", "tone", { groupable: true }),
  n("checks.pass", "Passed", { secondary: true }),
  n("checks.fail", "Failed", { secondary: true }),
  n("checks.pending", "Running", { secondary: true }),
  n("checks.total", "Checks run", { secondary: true }),
  f("review", "Review", "enum", { groupable: true }),
  f("mergeable", "Mergeable", "enum", { groupable: true, secondary: true }),
  f("mergeState", "In the way", "enum", { groupable: true, secondary: true }),
  f("autoMerge", "Auto-merge", "enum", { secondary: true }),
  f(group === "merged" ? "mergedAt" : "updatedAt", group === "merged" ? "Merged" : "Updated", "date"),
  f("createdAt", "Opened", "date", { secondary: true }),
  f("branch", "Branch", "text", { mono: true }),
  f("base", "Into", "text", { mono: true, secondary: true }),
  n("additions", "Added"),
  n("deletions", "Removed"),
  n("changedFiles", "Files"),
  n("comments", "Comments", { secondary: true }),
  f("author", "Author", "text", { groupable: true }),
  f("project", "On this Mac", "path", { secondary: true }),
  f("projectName", "Checkout", "text", { groupable: true, secondary: true }),
  f("checkedOut", "Checked out", "boolean", { secondary: true }),
  f("repo", "GitHub", "text", { mono: true, secondary: true }),
  f("url", "Address", "url", { secondary: true }),
];

const pulls = (group: PullGroup, title: string, about: string, listTo: string): Dataset<PullRow> => ({
  id: `changes.pulls.${group}`,
  domain: "changes",
  title,
  about,
  cmd: "pulls.list",
  args: { group },
  rows: rowsAt<PullRow>(group),
  rowKey: (p) => p.id,
  fields: pullFields(group),
  nameField: "id",
  projectField: "project",
  dateField: group === "merged" ? "mergedAt" : "updatedAt",
  tone: (p) => suggestPull(p, group).tone,
  detailTo: (p) => pullPath(p.id),
  listTo,
  slow: true,
});

export const repos: Dataset<RepoRow> = {
  id: "changes.repos",
  domain: "changes",
  title: "Repositories",
  about: "A local checkout against its remote: what is changed, to push and to pull.",
  cmd: "repos.list",
  rows: rowsAt<RepoRow>("repos"),
  rowKey: (r) => r.id,
  fields: repoFields,
  nameField: "name",
  projectField: "project",
  dateField: "lastCommitAt",
  tone: (r) => suggestRepo(r).tone,
  detailTo: (r) => repoPath(r.id),
  listTo: "/repos",
};

export const mergedByDay: Dataset<{ day: string; merged: number }> = {
  id: "changes.mergedByDay",
  domain: "changes",
  title: "Merged by day",
  about: "How many of your pull requests were merged on one of the last 14 days.",
  cmd: "pulls.list",
  args: { group: "merged" },
  rows: rowsAt<{ day: string; merged: number }>("mergedByDay"),
  rowKey: (d) => d.day,
  fields: [f("day", "Day", "date"), n("merged", "Merged")],
  nameField: "day",
  // No dateField: the rows are already one per day, and `day` is a bare date that `byDay()` would read as UTC midnight.
  detailTo: (d) => `/pulls/merged?day=${fmt.enc(d.day)}`,
  listTo: "/pulls/merged",
  slow: true,
};

export const datasets: Dataset[] = [
  repos,
  pulls("yours", "Your open pull requests", "An open pull request you wrote, with its checks, review and the way to merge it.", "/pulls"),
  pulls("review", "Pull requests waiting for your review", "An open pull request where someone asked for your review.", "/pulls/review"),
  pulls("merged", "Recently merged pull requests", "A pull request of yours merged in the last 14 days.", "/pulls/merged"),
  mergedByDay,
] as unknown as Dataset[];
