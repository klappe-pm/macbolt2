import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { Repos } from "./repos";
import { RepoDetail } from "./repo-detail";
import { Pulls } from "./pulls";
import { PullDetail } from "./pull-detail";
import { readyToMerge, suggestPull, suggestRepo } from "./suggest";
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

const pullsMock = (a: { group?: string }) =>
  a.group === "yours" ? list("yours", [pull({}), failing, draft]) : a.group === "review" ? list("review", []) : list("merged", [pull({ id: "example-owner/alpha#9", number: 9, title: "Old work", state: "merged", mergedAt: "2026-12-22T09:00:00Z", mergeable: null, mergeState: null })]);

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("repositories", () => {
  it("lists every repository with its one next step", async () => {
    renderScreen(<Repos />, { mock: { "repos.list": repos }, path: "/repos", route: "/repos" });
    const links = await screen.findAllByRole("link", { name: "alpha" });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/repos/%2Fcode%2Falpha"]);
    expect(screen.getByRole("button", { name: "Pull 3" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Push 2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review 4 changes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fetch" })).toBeInTheDocument();
    expect(screen.getByText("4 found · 3 with something to pull, push or commit")).toBeInTheDocument();
    // What needs the operator comes first.
    const names = screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0].textContent);
    expect(names).toEqual(["beta", "gamma", "delta", "alpha"]);
  });

  it("counts commits that were never published as something to push", async () => {
    const fresh = { ...repos, repos: [{ ...repos.repos[0], id: "/code/fresh", name: "fresh", branch: "idea", upstream: null, ahead: 0, behind: 0, changed: 0, unpublished: 2 }] };
    renderScreen(<Repos />, { mock: { "repos.list": fresh }, path: "/repos", route: "/repos" });
    expect(await screen.findByRole("button", { name: "Publish branch" })).toBeInTheDocument();
    expect(screen.getByText("1 found · 1 with something to pull, push or commit")).toBeInTheDocument();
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
    expect(within(row).getByRole("button", { name: "Open on GitHub" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "See diff" }).length).toBe(1);
  });

  it("opens a repository from its row and from its Review button", async () => {
    renderScreen(<Repos />, { mock: { "repos.list": repos }, path: "/repos", route: "/repos" });
    await userEvent.click(await screen.findByRole("button", { name: "Review 4 changes" }));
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
    await userEvent.click(await screen.findByRole("button", { name: "Pull 3" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "repos.pull" && c.args.confirm).length).toBe(1));
    expect(calls.find((c) => c.cmd === "repos.pull")!.args.id).toBe("/code/beta");

    await userEvent.click(screen.getByRole("button", { name: "Push 2" }));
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
    { name: "feat/x", current: true, upstream: "origin/feat/x", upstreamGone: false, ahead: 1, behind: 0, lastCommitAt: "2026-12-20T10:00:00+01:00", subject: "feat: first thing", hash: "0123abc", author: "Someone" },
    { name: "main", current: false, upstream: "origin/main", upstreamGone: false, ahead: 0, behind: 0, lastCommitAt: "2026-12-18T10:00:00+01:00", subject: "chore: tidy", hash: "89abcde", author: "Someone" },
  ],
  stashList: [],
  worktreeList: [{ path: "/code/delta", shown: "~/code/delta", head: "0123abcd", branch: "feat/x", detached: false, bare: false, locked: false, prunable: false, main: true }],
  commits: [{ hash: "0123abc", at: "2026-12-20T10:00:00+01:00", author: "Someone", subject: "feat: first thing" }],
  commitDays: [
    { day: "2026-12-19", commits: 0 },
    { day: "2026-12-20", commits: 1 },
  ],
  remotes: [{ name: "origin", url: "https://github.com/example-owner/delta.git", github: "example-owner/delta" }],
  configFile: "~/code/delta/.git/config",
};

describe("one repository", () => {
  const mock = {
    "repos.get": detail,
    "repos.pulls": { available: true, repo: "example-owner/delta", pulls: [pull({ id: "example-owner/delta#4", repo: "example-owner/delta", repoName: "delta", number: 4, branch: "feat/x", project: "/code/delta", projectName: "delta" })] },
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
    expect(screen.getAllByText("~/code/delta/.git/config").length).toBeGreaterThan(0);
    // Once in the header and once beside the field it changes.
    expect(screen.getByRole("button", { name: "Push 1" })).toBeEnabled();
    expect(screen.getAllByRole("button", { name: "Sync with main" }).length).toBe(2);
    expect(screen.getByRole("button", { name: "Open pull request" })).toBeEnabled();
    // Once in the pull request table and once on the branch it belongs to.
    for (const link of await screen.findAllByRole("link", { name: "#4" })) expect(link).toHaveAttribute("href", "/pulls/example-owner%2Fdelta%234");
    expect(screen.getByRole("link", { name: "delta" })).toHaveAttribute("href", "/projects/%2Fcode%2Fdelta");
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
    await userEvent.type(screen.getByLabelText("Commit message"), "fix it");
    await userEvent.click(button);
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
});

describe("pull requests", () => {
  it("lists yours with a next step on every row and counts on the tabs", async () => {
    renderScreen(<Pulls group="yours" />, { mock: { "pulls.list": pullsMock }, path: "/pulls", route: "/pulls" });
    expect(await screen.findByRole("link", { name: "alpha #12" })).toHaveAttribute("href", "/pulls/example-owner%2Falpha%2312");
    expect(screen.getByRole("button", { name: "Merge" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See checks" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark ready" })).toBeInTheDocument();
    expect(screen.getByText("1 failing")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("link", { name: /Yours\s*3/ })).toBeInTheDocument());
    // Check out is offered where the repository is cloned here; the failing one is not.
    expect(screen.getAllByRole("button", { name: "Open on GitHub" }).length).toBe(3);
    expect(screen.getAllByRole("button", { name: "Check out" }).length).toBe(2);
    await waitFor(() => expect(screen.getByRole("link", { name: /Recently merged\s*1/ })).toHaveAttribute("href", "/pulls/merged"));
    expect(screen.getByRole("link", { name: /Review requested/ })).toHaveAttribute("href", "/pulls/review");
  });

  it("shows the exact command and waits before merging", async () => {
    const preview = { effect: "Merges pull request #12.", command: "gh pr merge 12 -R example-owner/alpha --merge", cwd: null, destructive: true };
    const { calls } = renderScreen(<Pulls group="yours" />, {
      mock: { "pulls.list": pullsMock, "pulls.merge": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) },
      path: "/pulls",
      route: "/pulls",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Merge" }));
    expect(await screen.findByText("gh pr merge 12 -R example-owner/alpha --merge")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "pulls.merge" && c.args.confirm).length).toBe(0);
    expect(calls.find((c) => c.cmd === "pulls.merge")!.args).toMatchObject({ id: "example-owner/alpha#12", method: "merge" });
  });

  it("goes to the pull request from See checks", async () => {
    renderScreen(<Pulls group="yours" />, { mock: { "pulls.list": pullsMock }, path: "/pulls", route: "/pulls" });
    await userEvent.click(await screen.findByRole("button", { name: "See checks" }));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("says whose review is wanted on the review tab", async () => {
    const mock = (a: { group?: string }) => (a.group === "review" ? list("review", [pull({ review: null, author: "colleague" })]) : pullsMock(a));
    renderScreen(<Pulls group="review" />, { mock: { "pulls.list": mock }, path: "/pulls/review", route: "/pulls/review" });
    const row = (await screen.findByText("Wants yours")).closest("tr")!;
    expect(within(row).getByRole("button", { name: "Review" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Merge" })).not.toBeInTheDocument();
  });

  it("says so when nobody waits for a review, and lists what merged", async () => {
    const first = renderScreen(<Pulls group="review" />, { mock: { "pulls.list": pullsMock }, path: "/pulls/review", route: "/pulls/review" });
    expect(await screen.findByText("Nobody is waiting for your review")).toBeInTheDocument();
    first.unmount();
    renderScreen(<Pulls group="merged" />, { mock: { "pulls.list": pullsMock }, path: "/pulls/merged", route: "/pulls/merged" });
    expect(await screen.findByRole("link", { name: "alpha #9" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See what changed" })).toBeInTheDocument();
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

  it("turns merging off once it is merged", async () => {
    const merged = { ...pullDetail, state: "merged", mergedAt: "2026-12-24T09:00:00Z", mergedBy: "someone", mergeable: null, mergeState: null };
    renderScreen(<PullDetail />, { mock: { "pulls.get": merged }, ...at });
    expect(await screen.findByRole("heading", { name: "#12 Add the saved filters" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Merge" })).not.toBeInTheDocument();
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

  it("picks one step for a pull request and only offers Merge when nothing is in the way", () => {
    expect(suggestPull(pull({}), "yours").action.label).toBe("Merge");
    expect(suggestPull(pull({ review: "approved" }), "yours").action.label).toBe("Merge");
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
