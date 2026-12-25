import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { fmt } from "@/components/bolt";
import { renderScreen } from "@/test/render";
import { Repos } from "./repos";
import { RepoDetail } from "./repo-detail";
import { Pulls } from "./pulls";
import { PullDetail } from "./pull-detail";
import { localDay } from "./parts";
import { pullNodeAction, readyToMerge, suggestPull, suggestRepo, suggestRepoPull } from "./suggest";
import type { Checks, PullDetail as PullDetailData, PullList, PullRow, RepoDetail as RepoDetailData, RepoRow } from "./types";

// Shaped exactly like the Rust core's answers. Names are made up for the tests.

const repo = (over: Partial<RepoRow>): RepoRow => ({
  id: "/code/alpha",
  name: "alpha",
  project: "/code/alpha",
  projectName: "alpha",
  path: "~/code/alpha",
  remote: "origin",
  remoteUrl: "https://github.com/example-owner/alpha.git",
  github: "example-owner/alpha",
  defaultBranch: "main",
  fetchedAt: "2026-12-24T10:00:00Z",
  stashes: 0,
  worktrees: 1,
  linkedWorktree: false,
  branch: "main",
  detached: false,
  head: "0123abcd",
  upstream: "origin/main",
  ahead: 0,
  behind: 0,
  staged: 0,
  unstaged: 0,
  untracked: 0,
  conflicts: 0,
  changed: 0,
  lastCommitAt: "2026-12-20T10:00:00+01:00",
  lastCommitSubject: "feat: first thing",
  lastCommitHash: "0123abc",
  lastCommitAuthor: "Someone",
  ...over,
});

const repos = {
  roots: ["~/code"],
  repos: [
    repo({}),
    repo({ id: "/code/beta", name: "beta", project: "/code/beta", projectName: "beta", path: "~/code/beta", behind: 3 }),
    repo({ id: "/code/gamma", name: "gamma", project: "/code/gamma", projectName: "gamma", path: "~/code/gamma", branch: "feat/x", upstream: "origin/feat/x", ahead: 2 }),
    repo({ id: "/code/delta", name: "delta", project: "/code/delta", projectName: "delta", path: "~/code/delta", changed: 4, unstaged: 3, untracked: 1 }),
  ],
};

const checks = (over: Partial<Checks>): Checks => ({ pass: 3, fail: 0, pending: 0, skipped: 1, total: 4, state: "pass", ...over });

const pull = (over: Partial<PullRow>): PullRow => ({
  id: "example-owner/alpha#12",
  repo: "example-owner/alpha",
  repoName: "alpha",
  number: 12,
  title: "Add the saved filters",
  state: "open",
  draft: false,
  checks: checks({}),
  review: null,
  mergeable: "mergeable",
  mergeState: "clean",
  autoMerge: null,
  checkedOut: false,
  updatedAt: "2026-12-24T09:00:00Z",
  createdAt: "2026-12-23T09:00:00Z",
  mergedAt: null,
  branch: "feat/filters",
  headOid: "0123456789abcdef0123456789abcdef01234567",
  base: "main",
  additions: 212,
  deletions: 40,
  changedFiles: 9,
  comments: 1,
  author: "someone",
  url: "https://github.com/example-owner/alpha/pull/12",
  project: "/code/alpha",
  projectName: "alpha",
  ...over,
});

const failing = pull({ id: "example-owner/beta#7", repo: "example-owner/beta", repoName: "beta", number: 7, title: "Bump the test runner", checks: checks({ pass: 2, fail: 1, total: 4, state: "fail" }), mergeState: "unstable", project: null, projectName: null });
const draft = pull({ id: "example-owner/alpha#13", number: 13, title: "Work in progress", draft: true, mergeState: "draft" });

const list = (group: "yours" | "review" | "merged", rows: PullRow[]): PullList =>
  ({ available: true, login: "someone", mergedSince: "2026-12-10", mergedDays: 14, pageSize: 50, [group]: rows, totals: { [group]: rows.length }, errors: [] }) as unknown as PullList;

const mergedAt = "2026-12-22T09:00:00Z";
const mergedDay = localDay(mergedAt);
const merged = pull({ id: "example-owner/alpha#9", number: 9, title: "Old work", state: "merged", mergedAt, mergeable: null, mergeState: null });
const pullsMock = (a: { group?: string }) =>
  a.group === "yours" ? list("yours", [pull({}), failing, draft]) : a.group === "review" ? list("review", []) : { ...list("merged", [merged]), mergedByDay: [{ day: mergedDay, merged: 1 }] };

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("repositories", () => {
  it("lists every repository with its one next step", async () => {
    renderScreen(<Repos />, { mock: { "repos.list": repos }, path: "/repos", route: "/repos" });
    const links = await screen.findAllByRole("link", { name: "alpha" });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/repos/%2Fcode%2Falpha"]);
    // Each button names its repository for a screen reader; on screen it keeps the short label.
    expect(screen.getByRole("button", { name: "Pull 3 beta" })).toHaveTextContent("Pull 3");
    expect(screen.getByRole("button", { name: "Push 2 gamma" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review 4 changes delta" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fetch alpha" })).toBeInTheDocument();
    // The count of what needs you leads to that tab.
    expect(screen.getByRole("link", { name: "3 with something to pull, push or commit" })).toHaveAttribute("href", "/repos?show=need");
    // What needs the operator comes first.
    const names = screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0].textContent);
    expect(names).toEqual(["beta", "gamma", "delta", "alpha"]);
  });

  it("counts commits that were never published as something to push", async () => {
    const fresh = { ...repos, repos: [{ ...repos.repos[0], id: "/code/fresh", name: "fresh", branch: "idea", upstream: null, ahead: 0, behind: 0, changed: 0, unpublished: 2 }] };
    renderScreen(<Repos />, { mock: { "repos.list": fresh }, path: "/repos", route: "/repos" });
    expect(await screen.findByRole("button", { name: "Publish branch fresh" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "1 with something to pull, push or commit" })).toHaveAttribute("href", "/repos?show=need");
  });

  it("suggests opening a pull request in the list once GitHub says a pushed branch has none", async () => {
    const pushed = { ...repos, repos: [{ ...repos.repos[0], id: "/code/fresh", name: "fresh", branch: "feat/y", upstream: "origin/feat/y", ahead: 0, behind: 0, changed: 0 }] };
    renderScreen(<Repos />, { mock: { "repos.list": pushed, "pulls.list": { available: true, yours: [], totals: { yours: 0 } } }, path: "/repos", route: "/repos" });
    expect(await screen.findByRole("button", { name: "Open pull request fresh" })).toBeInTheDocument();
  });

  it("joins in what GitHub knows when it answers: visibility and open pull requests", async () => {
    renderScreen(<Repos />, {
      mock: {
        "repos.list": repos,
        "repos.visibility": { available: true, repos: { "example-owner/alpha": { visibility: "private", archived: false } } },
        "pulls.list": pullsMock,
      },
      path: "/repos",
      route: "/repos",
    });
    const row = (await screen.findAllByRole("link", { name: "alpha" }))[0].closest("tr")!;
    expect(await within(row).findByText("Private")).toBeInTheDocument();
    // Two of the three open pull requests in the mock belong to example-owner/alpha.
    await waitFor(() => {
      const at = screen.getAllByRole("columnheader").findIndex((h) => h.textContent === "PRs");
      expect(within(row).getAllByRole("cell")[at]).toHaveTextContent("2");
    });
    expect(within(row).getByRole("button", { name: "Open on GitHub alpha" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^See diff / }).length).toBe(1);
  });

  it("leads from every count to the rows behind it", async () => {
    const withStash = { ...repos, repos: [repo({ stashes: 2, branchCount: 3 }), repos.repos[1]] };
    renderScreen(<Repos />, { mock: { "repos.list": withStash, "pulls.list": pullsMock }, path: "/repos", route: "/repos" });
    const row = (await screen.findAllByRole("link", { name: "alpha" }))[0].closest("tr")!;
    // Two open pull requests on alpha: the count leads to the list narrowed to that repository.
    await waitFor(() => expect(within(row).getAllByRole("link").map((l) => l.getAttribute("href"))).toContain("/pulls?repo=example-owner%2Falpha"));
    const hrefs = within(row).getAllByRole("link").map((l) => l.getAttribute("href"));
    // Branches and stashes lead to their tables on the repository's screen.
    expect(hrefs).toContain("/repos/%2Fcode%2Falpha#branches");
    expect(hrefs).toContain("/repos/%2Fcode%2Falpha#stashes");
  });

  it("says why the GitHub columns are not there yet", async () => {
    renderScreen(<Repos />, { mock: { "repos.list": repos, "pulls.list": { available: false, reason: "gh is not installed", fix: "brew install gh", yours: [], totals: { yours: 0 } }, "repos.visibility": { available: false } }, path: "/repos", route: "/repos" });
    expect(await screen.findByText(/gh is not installed; pull requests and visibility need brew install gh/)).toBeInTheDocument();
  });

  it("opens a repository from its row and from its Review button", async () => {
    renderScreen(<Repos />, { mock: { "repos.list": repos }, path: "/repos", route: "/repos" });
    await userEvent.click(await screen.findByRole("button", { name: "Review 4 changes delta" }));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("pulls after a preview without asking, and asks before a push", async () => {
    const preview = (command: string, destructive: boolean) => ({ effect: "Does it.", command, cwd: "~/code/x", destructive });
    const { calls } = renderScreen(<Repos />, {
      mock: {
        "repos.list": repos,
        "repos.pull": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Pulled main" } : { preview: preview("git pull --ff-only", false) }),
        "repos.push": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Pushed" } : { preview: preview("git push", true) }),
      },
      path: "/repos",
      route: "/repos",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Pull 3 beta" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "repos.pull" && c.args.confirm).length).toBe(1));
    expect(calls.find((c) => c.cmd === "repos.pull")!.args.id).toBe("/code/beta");

    await userEvent.click(screen.getByRole("button", { name: "Push 2 gamma" }));
    expect(await screen.findByText("git push")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "repos.push" && c.args.confirm).length).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("git push")).not.toBeInTheDocument());
    expect(calls.filter((c) => c.cmd === "repos.push" && c.args.confirm).length).toBe(0);
  });

  it("says what to do when no repository is found, and shows a problem when reading fails", async () => {
    const first = renderScreen(<Repos />, { mock: { "repos.list": { repos: [], roots: ["~/code"] } }, path: "/repos", route: "/repos" });
    expect(await screen.findByText("No repositories found")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Settings" })).toBeInTheDocument();
    first.unmount();
    renderScreen(<Repos />, {
      mock: (cmd) => {
        if (cmd === "repos.list") throw new Error("git is not installed");
        return {};
      },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("git is not installed");
  });
});

const detail: RepoDetailData = {
  ...repo({ id: "/code/delta", name: "delta", project: "/code/delta", projectName: "delta", path: "~/code/delta", branch: "feat/x", upstream: "origin/feat/x", ahead: 1, changed: 2, unstaged: 1, untracked: 1 }),
  files: [
    { path: "src/app.ts", origPath: null, state: "Changed", kind: "Modified", staged: false, unstaged: true, untracked: false, conflict: false, additions: 5, deletions: 2 },
    { path: ".env", origPath: null, state: "New", kind: "Untracked", staged: false, unstaged: false, untracked: true, conflict: false, additions: null, deletions: null },
  ],
  branches: [
    { name: "feat/x", current: true, upstream: "origin/feat/x", upstreamGone: false, merged: false, ahead: 1, behind: 0, lastCommitAt: "2026-12-20T10:00:00+01:00", subject: "feat: first thing", hash: "0123abc", author: "Someone" },
    { name: "main", current: false, upstream: "origin/main", upstreamGone: false, merged: true, ahead: 0, behind: 0, lastCommitAt: "2026-12-18T10:00:00+01:00", subject: "chore: tidy", hash: "89abcde", author: "Someone" },
    // Its remote copy was deleted after a squash merge, so git does not see it as merged.
    { name: "old", current: false, upstream: "origin/old", upstreamGone: true, merged: false, ahead: 0, behind: 0, lastCommitAt: "2026-12-01T10:00:00+01:00", subject: "fix: old thing", hash: "aaa1111", author: "Someone" },
    { name: "done", current: false, upstream: "origin/done", upstreamGone: false, merged: true, ahead: 0, behind: 0, lastCommitAt: "2026-12-10T10:00:00+01:00", subject: "feat: done thing", hash: "bbb2222", author: "Someone" },
    // Still has work that is nowhere else: stays.
    { name: "wip", current: false, upstream: "origin/wip", upstreamGone: false, merged: false, ahead: 0, behind: 0, lastCommitAt: "2026-12-15T10:00:00+01:00", subject: "wip", hash: "ccc3333", author: "Someone" },
  ],
  stashList: [{ ref: "stash@{0}", at: "2026-12-23T10:00:00+01:00", message: "WIP on feat/x: 0123abc feat: first thing" }],
  worktreeList: [
    { path: "/code/delta", shown: "~/code/delta", head: "0123abcd", branch: "feat/x", detached: false, bare: false, locked: false, prunable: false, main: true, changed: 2 },
    { path: "/code/delta-wt", shown: "~/code/delta-wt", head: "bbb22220", branch: "side", detached: false, bare: false, locked: false, prunable: false, main: false, changed: 0 },
    { path: "/code/delta-busy", shown: "~/code/delta-busy", head: "ccc33330", branch: "busy", detached: false, bare: false, locked: false, prunable: false, main: false, changed: 3 },
  ],
  commits: [{ hash: "0123abc", at: "2026-12-20T10:00:00+01:00", author: "Someone", subject: "feat: first thing" }],
  commitDays: [
    { day: "2026-12-19", commits: 0 },
    { day: "2026-12-20", commits: 1 },
  ],
  remotes: [{ name: "origin", url: "https://github.com/example-owner/delta.git", github: "example-owner/delta" }],
  configFile: "~/code/delta/.git/config",
  gitDir: "~/code/delta/.git",
  headFile: "~/code/delta/.git/HEAD",
  commonDir: "~/code/delta/.git",
};

describe("one repository", () => {
  const theirs = pull({ id: "example-owner/delta#6", repo: "example-owner/delta", repoName: "delta", number: 6, title: "Theirs, clean", author: "colleague", review: "approved", branch: "feat/theirs", project: "/code/delta", projectName: "delta" });
  const forYou = pull({ id: "example-owner/delta#8", repo: "example-owner/delta", repoName: "delta", number: 8, title: "Please look", author: "colleague", reviewRequested: true, branch: "feat/look", project: "/code/delta", projectName: "delta" });
  const repoPulls = { available: true, repo: "example-owner/delta", login: "someone", pulls: [pull({ id: "example-owner/delta#4", repo: "example-owner/delta", repoName: "delta", number: 4, branch: "feat/x", project: "/code/delta", projectName: "delta" }), theirs, forYou] };
  const mock = {
    "repos.get": detail,
    "repos.pulls": repoPulls,
    "repos.diff": (a: { path?: string }) =>
      a.path === ".env"
        ? { path: ".env", command: "git diff HEAD -- .env", withheld: true, note: "This looks like a file that holds keys or passwords, so MacBolt does not show its contents." }
        : a.path
          ? { path: a.path, command: `git diff HEAD -- ${a.path}`, patch: "@@ -1 +1 @@\n-old line\n+new line\n", before: "old line\n", after: "new line\n", isNew: false, isDeleted: false, truncated: false }
          : { path: null, command: "git diff HEAD", patch: "", truncated: false, note: null },
    "repos.commit": (a: { confirm?: boolean }) =>
      a.confirm ? { done: true, ok: true, message: "Committed" } : { preview: { effect: "Stages all 2 changed file(s).", command: "git add -A && git commit -m 'fix it'", cwd: "~/code/delta", destructive: false } },
  };
  const at = { path: "/repos/%2Fcode%2Fdelta", route: "/repos/:id" };

  it("shows the changed files, branches, pull requests and where the fields come from", async () => {
    const { calls } = renderScreen(<RepoDetail />, { mock, ...at });
    expect(await screen.findByRole("heading", { name: "delta" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "repos.get")!.args.id).toBe("/code/delta");
    expect(screen.getByText("src/app.ts")).toBeInTheDocument();
    // Sources are the real files, and each opens in the editor.
    expect(screen.getAllByText("~/code/delta/.git/config").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "~/code/delta/.git/HEAD" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "~/code/delta/.git/refs/remotes/origin/HEAD" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "~/code/delta/.git/FETCH_HEAD" })).toBeInTheDocument();
    // Once in the header and once beside the field it changes.
    for (const b of screen.getAllByRole("button", { name: "Push 1" })) expect(b).toBeEnabled();
    expect(screen.getAllByRole("button", { name: "Sync with main" }).length).toBe(2);
    expect(screen.getByRole("button", { name: "Open pull request" })).toBeEnabled();
    // Once in the pull request table and once on the branch it belongs to.
    for (const link of await screen.findAllByRole("link", { name: "#4" })) expect(link).toHaveAttribute("href", "/pulls/example-owner%2Fdelta%234");
    expect(screen.getByRole("link", { name: "delta" })).toHaveAttribute("href", "/projects/%2Fcode%2Fdelta");
  });

  it("offers a merge only on your own pull requests, Review where yours is asked for, and nothing without a login", async () => {
    const first = renderScreen(<RepoDetail />, { mock, ...at });
    expect(await screen.findByRole("button", { name: "Squash and merge Add the saved filters" })).toBeEnabled();
    // A colleague's clean, approved pull request is not offered a merge: it leads to its record.
    expect(screen.queryByRole("button", { name: /^(Squash and merge|Merge with|Rebase and merge) Theirs/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Theirs, clean" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review Please look" })).toBeInTheDocument();
    first.unmount();
    // GitHub did not say who is signed in: nothing is assumed to be yours.
    renderScreen(<RepoDetail />, { mock: { ...mock, "repos.pulls": { ...repoPulls, login: null } }, ...at });
    expect(await screen.findByRole("button", { name: "Open Add the saved filters" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Squash and merge|Merge with|Rebase and merge)/ })).not.toBeInTheDocument();
    expect(screen.getByText(/did not say who you are signed in as/)).toBeInTheDocument();
  });

  it("says what could not be read when git fails on the repository, instead of empty lists", async () => {
    const broken: RepoDetailData = { ...detail, error: "git status did not work in ~/code/delta: fatal: bad object HEAD", ahead: undefined, behind: undefined, changed: undefined, staged: undefined, unstaged: undefined, untracked: undefined, files: [], branches: [], commits: [], commitDays: [], remotes: [], stashList: [], worktreeList: [] };
    renderScreen(<RepoDetail />, { mock: { ...mock, "repos.get": broken, "repos.pulls": { available: true, repo: "example-owner/delta", login: "someone", pulls: [] } }, ...at });
    expect(await screen.findByRole("alert")).toHaveTextContent("bad object HEAD");
    expect(screen.getAllByText("Unknown").length).toBeGreaterThan(3);
    expect(screen.getAllByText("Not read").length).toBe(5);
    for (const wrong of ["No branches yet", "No commits yet", "No remote", "No commits in the last 90 days", "Nothing has changed"]) expect(screen.queryByText(wrong)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fetch" })).toBeDisabled();
  });

  it("lists the commits behind a day of the chart and shows one commit on a click", async () => {
    const fuller = {
      ...mock,
      "repos.commits": (a: { day?: string; only?: string }) => ({ commits: a.day ? [{ hash: "0123abc", at: "2026-12-20T10:00:00+01:00", author: "Someone", subject: "feat: first thing" }, { hash: "9999999", at: "2026-12-20T12:00:00+01:00", author: "Someone", subject: "feat: on another branch" }] : [], command: a.day ? `git log --branches --remotes --since=${a.day}` : "git log @{upstream}..HEAD", truncated: false, day: a.day ?? null, only: a.only ?? null }),
      "repos.show": { hash: "0123abc0123abc", shortHash: "0123abc", at: "2026-12-20T10:00:00+01:00", author: "Someone", subject: "feat: first thing", files: [{ path: "src/app.ts", additions: 5, deletions: 2 }], patch: "diff --git a/src/app.ts b/src/app.ts\n+new line\n", truncated: false, withheld: 0, command: "git show 0123abc" },
    };
    const { calls } = renderScreen(<RepoDetail />, { mock: fuller, path: "/repos/%2Fcode%2Fdelta?day=2026-12-20", route: "/repos/:id" });
    expect(await screen.findByText("feat: on another branch")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "repos.commits")!.args).toEqual({ id: "/code/delta", day: "2026-12-20" });
    // The day is a chip too, so the chart is not the only way to it.
    expect(screen.getByRole("button", { name: `${fmt.day("2026-12-20")} · 1`, pressed: true })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show all" })).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "See commit" })[0]);
    expect(await screen.findByText("Commit 0123abc")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "repos.show")!.args).toEqual({ id: "/code/delta", hash: "0123abc" });
    expect(screen.getAllByText("git show 0123abc").length).toBeGreaterThan(0);
  });

  it("lists the commits to push from the To push field", async () => {
    const { calls } = renderScreen(<RepoDetail />, { mock: { ...mock, "repos.commits": { commits: [], command: "git log @{upstream}..HEAD", truncated: false, day: null, only: "toPush" } }, path: "/repos/%2Fcode%2Fdelta?commits=toPush", route: "/repos/:id" });
    expect(await screen.findByText("Nothing to push")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "repos.commits")!.args).toEqual({ id: "/code/delta", only: "toPush" });
    expect(screen.getByRole("link", { name: "1 commit" })).toHaveAttribute("href", "/repos/%2Fcode%2Fdelta?commits=toPush#commits");
  });

  it("offers one next step per branch and names where the fields were read", async () => {
    renderScreen(<RepoDetail />, { mock, ...at });
    expect(await screen.findByRole("button", { name: "See #4" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check out main" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check out feat/x" })).not.toBeInTheDocument();
    expect(screen.getAllByText("git status --porcelain=v2 --branch").length).toBeGreaterThan(2);
    // A remote that is on GitHub opens there.
    expect(screen.getByRole("button", { name: "Open on GitHub origin" })).toBeEnabled();
  });

  it("opens a file's changes on a click and never shows a key file's contents", async () => {
    const { calls } = renderScreen(<RepoDetail />, { mock, ...at });
    await userEvent.click(await screen.findByText(".env"));
    expect(await screen.findByText("Contents not shown")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "repos.diff")!.args).toEqual({ id: "/code/delta", path: ".env" });
  });

  it("puts the last commit beside the working copy for a changed file, and can commit that file alone", async () => {
    const { calls } = renderScreen(<RepoDetail />, { mock, path: "/repos/%2Fcode%2Fdelta?file=src%2Fapp.ts", route: "/repos/:id" });
    expect(await screen.findByText("Working copy")).toBeInTheDocument();
    expect(screen.getByText("Changes in src/app.ts")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "repos.diff")!.args).toEqual({ id: "/code/delta", path: "src/app.ts" });
    await userEvent.type(screen.getByLabelText("Commit message"), "only this");
    await userEvent.click(screen.getByRole("button", { name: "Commit this file only" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "repos.commit")).toBe(true));
    expect(calls.find((c) => c.cmd === "repos.commit")!.args).toMatchObject({ message: "only this", paths: ["src/app.ts"] });
  });

  it("commits with the message that was typed, and not before one is typed", async () => {
    const { calls } = renderScreen(<RepoDetail />, { mock, ...at });
    const button = await screen.findByRole("button", { name: "Commit all 2" });
    expect(button).toBeDisabled();
    // The reason sits in a tooltip the keyboard reaches.
    await userEvent.tab();
    await userEvent.hover(button.parentElement!);
    expect((await screen.findAllByText("Write a commit message first")).length).toBeGreaterThan(0);
    await userEvent.type(screen.getByLabelText("Commit message"), "fix it");
    // Enabled once there is a message; the disabled one sat in a tooltip that said why.
    await userEvent.click(screen.getByRole("button", { name: "Commit all 2" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "repos.commit" && c.args.confirm).length).toBe(1));
    expect(calls.find((c) => c.cmd === "repos.commit")!.args).toMatchObject({ id: "/code/delta", message: "fix it" });
    await waitFor(() => expect(screen.getByLabelText("Commit message")).toHaveValue(""));
  });

  it("shows a problem when the folder is not a known repository", async () => {
    renderScreen(<RepoDetail />, {
      mock: (cmd) => {
        if (cmd === "repos.get") throw new Error("/code/nope is not one of your repositories");
        return {};
      },
      path: "/repos/%2Fcode%2Fnope",
      route: "/repos/:id",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("is not one of your repositories");
  });

  it("offers Pop and Drop on a stash, Delete on a merged or orphaned branch, and Remove on a clean worktree", async () => {
    const preview = (command: string, destructive: boolean) => ({ effect: "Does it.", command, cwd: "~/code/delta", destructive });
    const { calls } = renderScreen(<RepoDetail />, {
      mock: {
        ...mock,
        "repos.stashPop": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Brought back stash@{0}" } : { preview: preview("git stash pop 'stash@{0}'", false) }),
        "repos.stashDrop": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview: preview("git stash drop 'stash@{0}'", true) }),
        "repos.branchDelete": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview: preview("git branch -D old", true) }),
        "repos.worktreeRemove": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview: preview("git worktree remove /code/delta-wt", true) }),
      },
      ...at,
    });
    expect(await screen.findByRole("heading", { name: "delta" })).toBeInTheDocument();

    // Branches: old (remote copy deleted) and done (merged) can go. Not main (default), feat/x (checked out) or wip.
    // Each button names what it acts on for a screen reader; on screen it keeps the short label.
    const name = (b: HTMLElement) => within(b.closest("tr")!).getAllByRole("cell")[0].textContent;
    const deletes = screen.getAllByRole("button", { name: /^Delete branch / });
    expect(deletes.map(name)).toEqual(["old", "done"]);
    expect(deletes[0]).toHaveAccessibleName("Delete branch old");
    expect(deletes[0]).toHaveTextContent("Delete branch");
    // Worktrees: only the clean linked checkout, never the main one or the one with changes.
    expect(screen.getAllByRole("button", { name: /^Remove / }).map(name)).toEqual(["delta-wt"]);

    // Pop runs after its preview. Drop, Delete and Remove show the exact command and wait.
    await userEvent.click(screen.getByRole("button", { name: "Pop stash@{0}" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "repos.stashPop" && c.args.confirm).length).toBe(1));
    expect(calls.find((c) => c.cmd === "repos.stashPop")!.args).toMatchObject({ path: "/code/delta", stash: "stash@{0}" });

    await userEvent.click(screen.getByRole("button", { name: "Drop stash@{0}" }));
    expect(await screen.findByText("git stash drop 'stash@{0}'")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "repos.stashDrop")!.args).toMatchObject({ path: "/code/delta", stash: "stash@{0}" });
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("git stash drop 'stash@{0}'")).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "Delete branch old" }));
    expect(await screen.findByText("git branch -D old")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "repos.branchDelete")!.args).toEqual({ path: "/code/delta", branch: "old" });
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("git branch -D old")).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "Remove delta-wt" }));
    expect(await screen.findByText("git worktree remove /code/delta-wt")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "repos.worktreeRemove")!.args).toEqual({ path: "/code/delta", worktree: "/code/delta-wt" });
    expect(calls.filter((c) => c.args.confirm && c.cmd !== "repos.stashPop").length).toBe(0);
  });

  it("opens a pull request from the flow's Pull request step when GitHub says there is none", async () => {
    const { calls } = renderScreen(<RepoDetail />, {
      mock: {
        ...mock,
        // Everything is pushed, and GitHub lists no pull request for feat/x.
        "repos.get": { ...detail, ahead: 0 },
        "repos.pulls": { available: true, repo: "example-owner/delta", pulls: [] },
        "repos.openPr": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview: { effect: "Publishes feat/x and opens a pull request.", command: "git push -u origin feat/x && gh pr create --fill", cwd: "~/code/delta", destructive: true } }),
      },
      ...at,
    });
    expect(await screen.findByRole("heading", { name: "delta" })).toBeInTheDocument();
    const step = await screen.findByTestId("rf__node-pr");
    await waitFor(() => expect(step).toHaveAttribute("aria-label", "Pull request, None yet. Click to open one"));
    step.focus();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByText("git push -u origin feat/x && gh pr create --fill")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "repos.openPr")!.args).toEqual({ id: "/code/delta" });
    expect(calls.filter((c) => c.cmd === "repos.openPr" && c.args.confirm).length).toBe(0);
  });
});

describe("pull requests", () => {
  it("lists yours with a next step on every row and counts on the tabs", async () => {
    renderScreen(<Pulls group="yours" />, { mock: { "pulls.list": pullsMock }, path: "/pulls", route: "/pulls" });
    expect(await screen.findByRole("link", { name: "alpha #12" })).toHaveAttribute("href", "/pulls/example-owner%2Falpha%2312");
    // Each button names its pull request for a screen reader; on screen it keeps the short label.
    expect(screen.getByRole("button", { name: "Squash and merge Add the saved filters" })).toHaveTextContent("Squash and merge");
    expect(screen.getByRole("button", { name: "See checks Bump the test runner" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark ready Work in progress" })).toBeInTheDocument();
    expect(screen.getByText("1 failing")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("link", { name: /Yours\s*3/ })).toBeInTheDocument());
    // Check out is offered where the repository is cloned here; the failing one is not.
    expect(screen.getAllByRole("button", { name: /^Open on GitHub / }).length).toBe(3);
    expect(screen.getAllByRole("button", { name: /^Check out / }).length).toBe(2);
    await waitFor(() => expect(screen.getByRole("link", { name: /Recently merged\s*1/ })).toHaveAttribute("href", "/pulls/merged"));
    expect(screen.getByRole("link", { name: /Review requested/ })).toHaveAttribute("href", "/pulls/review");
  });

  it("asks GitHub again through a previewed change, once, and leads beyond the page to GitHub", async () => {
    const big = (a: { group?: string }) => (a.group === "yours" ? { ...pullsMock(a), totals: { yours: 73 } } : pullsMock(a));
    const refresh = (a: { confirm?: boolean }) =>
      a.confirm ? { done: true, ok: true, message: "Read 3 your open pull requests from GitHub" } : { preview: { effect: "Asks GitHub again for your open pull requests.", command: "gh api graphql -f 'q=is:pr is:open author:@me'", cwd: null, destructive: false } };
    const { calls } = renderScreen(<Pulls group="yours" />, { mock: { "pulls.list": big, "pulls.refresh": refresh }, path: "/pulls", route: "/pulls" });
    await screen.findByRole("link", { name: "alpha #12" });
    const before = calls.filter((c) => c.cmd === "pulls.list").length;
    await userEvent.click(screen.getByRole("button", { name: "Ask GitHub again" }));
    // Not destructive: previewed, then run without a dialog. The lists are then read again.
    await waitFor(() => expect(calls.filter((c) => c.cmd === "pulls.refresh" && c.args.confirm).length).toBe(1));
    expect(calls.filter((c) => c.cmd === "pulls.refresh").map((c) => c.args.group)).toEqual(["yours", "yours"]);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "pulls.list").length).toBeGreaterThanOrEqual(before + 1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See all 73 on GitHub" })).toBeInTheDocument();
  });

  it("narrows the list to one repository or one day from the address", async () => {
    const first = renderScreen(<Pulls group="yours" />, { mock: { "pulls.list": pullsMock }, path: "/pulls?repo=example-owner%2Fbeta", route: "/pulls" });
    expect(await screen.findByRole("link", { name: "beta #7" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "alpha #12" })).not.toBeInTheDocument();
    expect(screen.getByText(/Showing only/)).toHaveTextContent("example-owner/beta");
    expect(screen.getByRole("button", { name: "Show all" })).toBeInTheDocument();
    // The repository column leads to the same narrowing.
    expect(screen.getByRole("link", { name: "example-owner/beta" })).toHaveAttribute("href", "/pulls?repo=example-owner%2Fbeta");
    first.unmount();
    // A day with a merge on it lists that merge; the day is a pressed chip.
    const second = renderScreen(<Pulls group="merged" />, { mock: { "pulls.list": pullsMock }, path: `/pulls/merged?day=${mergedDay}`, route: "/pulls/merged" });
    expect(await screen.findByRole("link", { name: "alpha #9" })).toBeInTheDocument();
    expect(screen.getByText(/Showing only/)).toHaveTextContent(fmt.day(mergedDay));
    expect(screen.getByRole("button", { name: `${fmt.day(mergedDay)} · 1`, pressed: true })).toBeInTheDocument();
    expect(screen.queryByText(/GitHub counts/)).not.toBeInTheDocument();
    second.unmount();
    // Both filters: the repository is what narrows the rows, so the short page is not blamed.
    const third = renderScreen(<Pulls group="merged" />, { mock: { "pulls.list": pullsMock }, path: `/pulls/merged?day=${mergedDay}&repo=example-owner%2Fbeta`, route: "/pulls/merged" });
    expect(await screen.findByText(`None of the 1 listed on ${fmt.day(mergedDay)} are in example-owner/beta`)).toBeInTheDocument();
    expect(screen.queryByText(/GitHub counts/)).not.toBeInTheDocument();
    third.unmount();
    const fourth = renderScreen(<Pulls group="merged" />, { mock: { "pulls.list": pullsMock }, path: "/pulls/merged?day=2000-01-01", route: "/pulls/merged" });
    expect(await screen.findByText(/None of the listed pull requests merged on/)).toBeInTheDocument();
    fourth.unmount();
    // The chips under the chart are the keyboard's way to a day.
    renderScreen(<Pulls group="merged" />, { mock: { "pulls.list": pullsMock }, path: "/pulls/merged", route: "/pulls/merged" });
    await userEvent.click(await screen.findByRole("button", { name: `${fmt.day(mergedDay)} · 1` }));
    expect(await screen.findByText(/Showing only/)).toHaveTextContent(fmt.day(mergedDay));
    await userEvent.click(screen.getByRole("button", { name: "Show all" }));
    await waitFor(() => expect(screen.queryByText(/Showing only/)).not.toBeInTheDocument());
  });

  it("shows the exact command and waits before merging", async () => {
    const preview = { effect: "Merges pull request #12.", command: "gh pr merge 12 -R example-owner/alpha --squash", cwd: null, destructive: true };
    const { calls } = renderScreen(<Pulls group="yours" />, {
      mock: { "pulls.list": pullsMock, "pulls.merge": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) },
      path: "/pulls",
      route: "/pulls",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Squash and merge Add the saved filters" }));
    expect(await screen.findByText("gh pr merge 12 -R example-owner/alpha --squash")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "pulls.merge" && c.args.confirm).length).toBe(0);
    expect(calls.find((c) => c.cmd === "pulls.merge")!.args).toMatchObject({ id: "example-owner/alpha#12", method: "squash", head: "0123456789abcdef0123456789abcdef01234567" });
    // Left open, the dialog would keep the same action busy on the next screen.
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("gh pr merge 12 -R example-owner/alpha --squash")).not.toBeInTheDocument());
  });

  it("goes to the pull request from See checks", async () => {
    renderScreen(<Pulls group="yours" />, { mock: { "pulls.list": pullsMock }, path: "/pulls", route: "/pulls" });
    await userEvent.click(await screen.findByRole("button", { name: "See checks Bump the test runner" }));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("says whose review is wanted on the review tab", async () => {
    const mock = (a: { group?: string }) => (a.group === "review" ? list("review", [pull({ review: null, author: "colleague" })]) : pullsMock(a));
    renderScreen(<Pulls group="review" />, { mock: { "pulls.list": mock }, path: "/pulls/review", route: "/pulls/review" });
    const row = (await screen.findByText("Wants yours")).closest("tr")!;
    expect(within(row).getByRole("button", { name: "Review Add the saved filters" })).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: /^(Squash and merge|Merge with|Rebase and merge)/ })).toEqual([]); // not the Mergeable column's sort button
  });

  it("says so when nobody waits for a review, and lists what merged", async () => {
    const first = renderScreen(<Pulls group="review" />, { mock: { "pulls.list": pullsMock }, path: "/pulls/review", route: "/pulls/review" });
    expect(await screen.findByText("Nobody is waiting for your review")).toBeInTheDocument();
    first.unmount();
    renderScreen(<Pulls group="merged" />, { mock: { "pulls.list": pullsMock }, path: "/pulls/merged", route: "/pulls/merged" });
    expect(await screen.findByRole("link", { name: "alpha #9" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See what changed Old work" })).toBeInTheDocument();
  });

  it("explains how to sign in when GitHub is not available", async () => {
    const off = { available: false, reason: "gh is not signed in to GitHub", fix: "gh auth login", yours: [], review: [], merged: [], totals: { yours: 0, review: 0, merged: 0 } };
    renderScreen(<Pulls group="yours" />, { mock: { "pulls.list": off }, path: "/pulls", route: "/pulls" });
    expect(await screen.findByText("gh is not signed in to GitHub")).toBeInTheDocument();
    expect(screen.getByText("gh auth login")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in to GitHub" })).toBeInTheDocument();
  });

  it("shows a problem with a retry when GitHub fails", async () => {
    renderScreen(<Pulls group="yours" />, {
      mock: (cmd) => {
        if (cmd === "pulls.list") throw new Error("GitHub did not answer: gh: HTTP 502");
        return {};
      },
      path: "/pulls",
      route: "/pulls",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("HTTP 502");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

const pullDetail: PullDetailData = {
  ...pull({ checks: checks({ pass: 1, fail: 1, pending: 0, skipped: 0, total: 2, state: "fail" }), mergeState: "unstable" }),
  available: true,
  body: "Why this change exists.",
  closedAt: null,
  mergedBy: null,
  head: "0123abcd",
  fromFork: false,
  labels: ["feature"],
  reviewRequests: [],
  files: [{ path: "src/filters.ts", additions: 200, deletions: 40, change: "modified" }],
  commits: [{ hash: "0123abcd", subject: "feat: saved filters", at: "2026-12-23T08:59:00Z", author: "someone" }],
  checkList: [
    { name: "build", workflow: "ci", state: "pass", result: "success", startedAt: "2026-12-23T09:00:10Z", completedAt: "2026-12-23T09:01:40Z", seconds: 90, link: "https://github.com/example-owner/alpha/actions/runs/1" },
    { name: "lint", workflow: "ci", state: "fail", result: "failure", startedAt: "2026-12-23T09:00:10Z", completedAt: "2026-12-23T09:00:40Z", seconds: 30, link: "https://github.com/example-owner/alpha/actions/runs/2" },
  ],
  reviews: [],
  commentList: [],
  events: [
    { at: "2026-12-23T08:59:00Z", kind: "commit", who: "someone", what: "feat: saved filters" },
    { at: "2026-12-23T09:00:00Z", kind: "opened", who: "someone", what: "Opened the pull request" },
  ],
  eventDays: [{ day: "2026-12-23", commits: 1, reviews: 0, comments: 0, other: 1 }],
};

/** Merge buttons among the page's actions; the flow's own boxes are buttons too (named "Merge, Ready to merge"), but not actions. */
const mergeActions = () => screen.queryAllByRole("button", { name: /merge/i }).filter((b) => !b.closest('[role="group"] ul'));

describe("one pull request", () => {
  const at = { path: "/pulls/example-owner%2Falpha%2312", route: "/pulls/:id" };

  it("shows checks with the failing one first, files, and the way to its repository", async () => {
    const { calls } = renderScreen(<PullDetail />, { mock: { "pulls.get": pullDetail }, ...at });
    expect(await screen.findByRole("heading", { name: "#12 Add the saved filters" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "pulls.get")!.args.id).toBe("example-owner/alpha#12");
    expect(screen.getByText("src/filters.ts")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Read the log" })).toBeInTheDocument();
    expect(screen.getByText("1 passed · 1 failed · 0 running · 0 skipped")).toBeInTheDocument();
    expect(screen.getByText("Not ready yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "alpha" })).toHaveAttribute("href", "/repos/%2Fcode%2Falpha");
    expect(screen.getByRole("button", { name: "Squash and merge" })).toBeEnabled();
    const rows = screen.getAllByRole("row").filter((r) => within(r).queryByText(/^(build|lint)$/));
    expect(within(rows[0]).getByText("lint")).toBeInTheDocument();
  });

  it("names the field each value came from and leads from the counts into the page", async () => {
    const { calls } = renderScreen(<PullDetail />, { mock: { "pulls.get": pullDetail, "pulls.diff": { available: true, path: "src/filters.ts", command: "gh pr diff 12 -R example-owner/alpha", patch: "diff --git a/src/filters.ts b/src/filters.ts\n+saved\n", truncated: false, withheld: false, note: null } }, ...at });
    // Every source names the repository too, so the line works from anywhere.
    expect(await screen.findByText("gh pr view 12 -R example-owner/alpha --json statusCheckRollup")).toBeInTheDocument();
    expect(screen.getByText("gh pr view 12 -R example-owner/alpha --json mergeStateStatus")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "9 files" })).toHaveAttribute("href", "/pulls/example-owner%2Falpha%2312#files");
    // One value per cell: lines added and removed are two fields.
    expect(screen.getByText("212 lines")).toBeInTheDocument();
    expect(screen.getByText("40 lines")).toBeInTheDocument();
    // The three ways to merge sit together in one place, beside the flow; none in the header.
    const merges = mergeActions();
    expect(merges.map((b) => b.textContent)).toEqual(["Squash and merge", "Merge with a merge commit", "Rebase and merge"]);
    expect(new Set(merges.map((b) => b.parentElement)).size).toBe(1);
    expect(merges[0].parentElement).not.toBe(screen.getByRole("button", { name: "Open on GitHub" }).parentElement);
    expect(screen.getByRole("button", { name: "Open commit" })).toBeInTheDocument();
    // Author and reviewers open on GitHub; an event row leads into the page.
    expect(screen.getByRole("button", { name: "someone on GitHub" })).toBeInTheDocument();
    expect(screen.getByText("Opened the pull request").closest("tr")).toHaveAttribute("tabindex");
    // A file's changes open in a section the address lands on, read through pulls.diff for that file.
    await userEvent.click(screen.getByRole("button", { name: "See changes" }));
    expect(await screen.findByText("Changes in src/filters.ts")).toBeInTheDocument();
    expect(document.getElementById("diff")).not.toBeNull();
    expect(calls.find((c) => c.cmd === "pulls.diff")!.args).toEqual({ id: "example-owner/alpha#12", path: "src/filters.ts" });
    expect(screen.getByText("gh pr diff 12 -R example-owner/alpha")).toBeInTheDocument();
  });

  it("narrows what happened to one day from the address and the chips, and names teams as words", async () => {
    const later = "2026-12-24T10:00:00Z";
    const busy: PullDetailData = {
      ...pullDetail,
      author: "app/dependabot",
      reviewRequests: ["second"],
      reviewTeams: ["Core"],
      events: [...pullDetail.events, { at: later, kind: "review", who: "reviewer", what: "Review: approved" }],
      eventDays: [{ day: localDay("2026-12-23T08:59:00Z"), commits: 1, reviews: 0, comments: 0, other: 1 }, { day: localDay(later), commits: 0, reviews: 1, comments: 0, other: 0 }],
    };
    const firstDay = localDay("2026-12-23T08:59:00Z");
    renderScreen(<PullDetail />, { mock: { "pulls.get": busy }, path: `/pulls/example-owner%2Falpha%2312?day=${firstDay}`, route: "/pulls/:id" });
    // The commit shows in the commits table and in what happened that day; the later review does not.
    expect((await screen.findAllByText("feat: saved filters")).length).toBe(2);
    expect(screen.queryByText("Review: approved")).not.toBeInTheDocument();
    expect(screen.getByText(`Only ${fmt.day(firstDay)}`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `${fmt.day(firstDay)} · 2`, pressed: true })).toBeInTheDocument();
    // A bot is still a button (its page is under /apps); a team is words, since github.com/<slug> is not its page.
    expect(screen.getByRole("button", { name: "app/dependabot on GitHub" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "second on GitHub" })).toBeInTheDocument();
    expect(screen.getByText("Core")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Core/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "All days" }));
    expect(await screen.findByText("Review: approved")).toBeInTheDocument();
    expect(screen.getByText("Oldest first")).toBeInTheDocument();
  });

  it("turns merging off once it is merged", async () => {
    const merged = { ...pullDetail, state: "merged", mergedAt: "2026-12-24T09:00:00Z", mergedBy: "someone", mergeable: null, mergeState: null };
    renderScreen(<PullDetail />, { mock: { "pulls.get": merged }, ...at });
    expect(await screen.findByRole("heading", { name: "#12 Add the saved filters" })).toBeInTheDocument();
    expect(mergeActions()).toEqual([]);
    expect(screen.getByRole("button", { name: "Open on GitHub" })).toBeInTheDocument();
  });

  it("explains how to sign in when GitHub is not available", async () => {
    renderScreen(<PullDetail />, { mock: { "pulls.get": { available: false, reason: "gh is not signed in to GitHub", fix: "gh auth login", id: "example-owner/alpha#12", repo: "example-owner/alpha", number: 12 } }, ...at });
    expect(await screen.findByText("gh is not signed in to GitHub")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in to GitHub" })).toBeInTheDocument();
  });
});

describe("suggestions", () => {
  it("picks one step for a repository: pull, push, review, then fetch", () => {
    expect(suggestRepo(repo({ behind: 2 })).action.cmd).toBe("repos.pull");
    expect(suggestRepo(repo({ ahead: 2 })).action.cmd).toBe("repos.push");
    expect(suggestRepo(repo({ ahead: 1, behind: 1 })).action.kind).toBe("nav");
    expect(suggestRepo(repo({ changed: 1 })).action.label).toBe("Review 1 change");
    expect(suggestRepo(repo({ conflicts: 2, changed: 2 })).tone).toBe("stop");
    expect(suggestRepo(repo({})).action.cmd).toBe("repos.fetch");
    expect(suggestRepo(repo({ upstream: null, branch: "feat/y" })).action.label).toBe("Publish branch");
    expect(suggestRepo(repo({ remote: null, upstream: null })).action.kind).toBe("nav");
  });

  it("suggests opening a pull request for a pushed branch once GitHub has said there is none", () => {
    const pushed = repo({ branch: "feat/y", upstream: "origin/feat/y" });
    expect(suggestRepo(pushed, null).action).toMatchObject({ label: "Open pull request", kind: "change", cmd: "repos.openPr", args: { id: "/code/alpha" }, tone: "primary" });
    expect(suggestRepo(pushed, null).tone).toBe("act");
    // One is open already, or GitHub has not answered: nothing to suggest about pull requests.
    expect(suggestRepo(pushed, pull({ branch: "feat/y" })).action.cmd).toBe("repos.fetch");
    expect(suggestRepo(pushed).action.cmd).toBe("repos.fetch");
    // Not pushed, not its own upstream, remote copy deleted, on the default branch, or not on GitHub.
    expect(suggestRepo(repo({ ...pushed, ahead: 1 }), null).action.label).toBe("Push 1");
    expect(suggestRepo(repo({ branch: "feat/y", upstream: "origin/main" }), null).action.cmd).toBe("repos.fetch");
    expect(suggestRepo(repo({ ...pushed, upstreamGone: true }), null).action.cmd).toBe("repos.fetch");
    expect(suggestRepo(repo({}), null).action.cmd).toBe("repos.fetch");
    expect(suggestRepo(repo({ ...pushed, github: null }), null).action.cmd).toBe("repos.fetch");
    // Uncommitted changes do not stand in the way: the pull request can grow.
    expect(suggestRepo(repo({ ...pushed, changed: 2 }), null).action.cmd).toBe("repos.openPr");
  });

  it("sends the flow's Pull request step to the open pull request, or to opening one", () => {
    const pushed = repo({ branch: "feat/y", upstream: "origin/feat/y" });
    expect(pullNodeAction(pushed, pull({ id: "example-owner/alpha#5", number: 5 }))).toMatchObject({ kind: "nav", to: "/pulls/example-owner%2Falpha%235" });
    expect(pullNodeAction(pushed, undefined)).toBeUndefined();
    expect(pullNodeAction(pushed, null)).toMatchObject({ kind: "change", cmd: "repos.openPr", tone: "primary" });
    expect(pullNodeAction(repo({}), null)).toBeUndefined();
    expect(pullNodeAction(repo({ ...pushed, ahead: 2 }), null)).toBeUndefined();
  });

  it("suggests a merge on a repository's pull requests only for the signed-in author", () => {
    expect(suggestRepoPull(pull({}), "someone").action.cmd).toBe("pulls.merge");
    expect(suggestRepoPull(pull({ author: "colleague", review: "approved" }), "someone").action).toMatchObject({ label: "Open", kind: "nav" });
    expect(suggestRepoPull(pull({ author: "colleague", reviewRequested: true }), "someone").action).toMatchObject({ label: "Review", cmd: "pulls.open" });
    expect(suggestRepoPull(pull({ author: "colleague", checks: checks({ fail: 1, state: "fail" }) }), "someone").action.label).toBe("See checks");
    expect(suggestRepoPull(pull({ author: "colleague", state: "merged" }), "someone").action.label).toBe("See what changed");
    // No login: nothing is assumed to be yours.
    expect(suggestRepoPull(pull({}), null).action.label).toBe("Open");
    expect(suggestRepoPull(pull({}), undefined).action.cmd).toBeUndefined();
  });

  it("picks one step for a pull request and only offers Merge when nothing is in the way", () => {
    expect(suggestPull(pull({}), "yours").action.label).toBe("Squash and merge");
    expect(suggestPull(pull({}), "yours").action.args).toMatchObject({ method: "squash" });
    expect(suggestPull(pull({ review: "approved" }), "yours").action.label).toBe("Squash and merge");
    expect(suggestPull(failing, "yours").action.label).toBe("See checks");
    expect(suggestPull(draft, "yours").action.cmd).toBe("pulls.ready");
    expect(suggestPull(pull({ mergeable: "conflicting", mergeState: "dirty" }), "yours").action.label).toBe("See conflicts");
    expect(suggestPull(pull({ review: "changes_requested", mergeState: "blocked" }), "yours").action.label).toBe("See review");
    expect(suggestPull(pull({ checks: checks({ pass: 1, pending: 2, state: "pending" }), mergeState: "blocked" }), "yours").action.label).toBe("Watch checks");
    expect(suggestPull(pull({ mergeState: "blocked" }), "yours").action.label).toBe("See what blocks it");
    expect(suggestPull(pull({}), "review").action.cmd).toBe("pulls.open");
    expect(suggestPull(pull({ state: "merged" }), "merged").action.kind).toBe("nav");
    expect(readyToMerge(pull({ mergeable: "unknown" }))).toBe(false);
    expect(readyToMerge(pull({ review: "review_required" }))).toBe(false);
  });
});

describe("regressions", () => {
  const noPulls = { available: true, repo: "example-owner/delta", login: "someone", pulls: [] };
  // A worktree's folder is named after the worktree, not the GitHub repository.
  const worktree = repo({ id: "/code/sc-70g", name: "sc-70g", project: "/code/sc-70g", projectName: "sc-70g", path: "~/code/sc-70g", github: "o/shared-components", branch: "sc-70g/work", upstream: "origin/sc-70g/work", linkedWorktree: true });

  it("finds a row's open pull request by its GitHub repository, not its folder name", async () => {
    const yours = { available: true, yours: [pull({ id: "o/shared-components#278", repo: "o/shared-components", repoName: "shared-components", number: 278, branch: "sc-70g/work" })], totals: { yours: 1 } };
    renderScreen(<Repos />, { mock: { "repos.list": { roots: ["~/code"], repos: [worktree] }, "pulls.list": yours }, path: "/repos", route: "/repos" });
    expect(await screen.findByRole("button", { name: "Fetch sc-70g" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Open pull request/ })).not.toBeInTheDocument();
  });

  it("does not claim a branch has no pull request when the page stopped short of the total", async () => {
    const yours = { available: true, yours: [pull({})], totals: { yours: 80 } };
    renderScreen(<Repos />, { mock: { "repos.list": { roots: ["~/code"], repos: [worktree] }, "pulls.list": yours }, path: "/repos", route: "/repos" });
    expect(await screen.findByRole("button", { name: "Fetch sc-70g" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Open pull request/ })).not.toBeInTheDocument();
  });

  it("sorts rows by the instant of their last commit, whatever offset git wrote", async () => {
    const rows = [
      repo({ id: "/code/utc", name: "utc", project: "/code/utc", lastCommitAt: "2026-12-24T20:00:00Z" }),
      repo({ id: "/code/denver", name: "denver", project: "/code/denver", lastCommitAt: "2026-12-24T15:00:30-07:00" }),
      repo({ id: "/code/none", name: "none", project: "/code/none", lastCommitAt: undefined }),
    ];
    renderScreen(<Repos />, { mock: { "repos.list": { roots: ["~/code"], repos: rows } }, path: "/repos", route: "/repos" });
    await screen.findAllByRole("link", { name: "utc" });
    const names = screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0].textContent);
    expect(names).toEqual(["denver", "utc", "none"]);
  });

  it("asks for the repository whose id holds a literal %XX, decoded only once", async () => {
    const odd = "/code/a%41b%25c";
    const { calls } = renderScreen(<RepoDetail />, { mock: { "repos.get": { ...detail, id: odd }, "repos.pulls": noPulls }, path: `/repos/${fmt.enc(odd)}`, route: "/repos/:id" });
    await waitFor(() => expect(calls.some((c) => c.cmd === "repos.get")).toBe(true));
    expect(calls.find((c) => c.cmd === "repos.get")!.args.id).toBe(odd);
  });

  it("says the upstream was deleted instead of up to date", async () => {
    const gone = { ...detail, upstreamGone: true, ahead: 0, unpublished: 2 };
    renderScreen(<RepoDetail />, { mock: { "repos.get": gone, "repos.pulls": noPulls }, path: "/repos/%2Fcode%2Fdelta", route: "/repos/:id" });
    expect(await screen.findByRole("button", { name: "origin/feat/x, origin/feat/x was deleted on the remote" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "feat/x, 2 commits on no remote" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Up to date as of the last fetch/ })).not.toBeInTheDocument();
    // Commits on no remote after a deleted upstream are often a merged branch: not a reason to publish again.
    expect(suggestRepo(repo({ branch: "feat/x", upstream: "origin/feat/x", upstreamGone: true, unpublished: 2 }), null).action.label).not.toBe("Publish branch");
  });

  it("says why a commit's patch is empty", async () => {
    const mergeShow = { hash: "f4925985f4925985", shortHash: "f4925985", at: "2026-12-20T10:00:00+01:00", author: "Someone", subject: "Merge pull request #252", files: [{ path: "src/app.ts", additions: 5, deletions: 2 }], patch: "", truncated: false, withheld: 0, merge: true, note: "git printed no patch for these files; they may be binary or changed only in mode.", command: "git show f4925985" };
    renderScreen(<RepoDetail />, { mock: { "repos.get": detail, "repos.pulls": noPulls, "repos.show": mergeShow }, path: "/repos/%2Fcode%2Fdelta?commit=f4925985", route: "/repos/:id" });
    expect(await screen.findByText(/git printed no patch for these files/)).toBeInTheDocument();
  });

  it("counts the merged chart's own days in its note", async () => {
    const days = [{ day: "2026-12-23", merged: 3 }, { day: "2026-12-24", merged: 2 }];
    const mock = (a: { group?: string }) => (a.group === "merged" ? { ...list("merged", [merged]), totals: { merged: 9 }, mergedByDay: days } : pullsMock(a));
    renderScreen(<Pulls group="merged" />, { mock: { "pulls.list": mock }, path: "/pulls/merged", route: "/pulls/merged" });
    expect(await screen.findByText(/5 in 2 days/)).toBeInTheDocument();
  });
});
