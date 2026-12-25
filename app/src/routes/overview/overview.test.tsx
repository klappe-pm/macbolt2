import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { routes } from "./index";
import { since, topNeeds, workedHours } from "./shared";
import { TodayScreen } from "./today";
import { DayScreen } from "./day";
import { InboxScreen } from "./inbox";
import { ActivityScreen } from "./activity";
import type { Need } from "./types";

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const CALC = "/Users/ada/projects/calc";
const TREE = "/Users/ada/projects/calc.worktrees/parser";
const SITE = "/Users/ada/projects/site";
const enc = encodeURIComponent;

const waiting = {
  id: "session-waiting:s1",
  kind: "Session waiting",
  title: "Tighten the parser",
  detail: "Claude Code is waiting for your answer",
  project: CALC,
  projectName: "calc",
  tone: "act",
  to: "/sessions/s1",
  when: hoursAgo(1),
  action: { label: "Answer", kind: "launch", cmd: "sessions.show", args: { id: "s1" }, project: CALC, tone: "primary" },
};
const push = {
  id: `repo:${TREE}`,
  kind: "Repository",
  title: "2 commits to push in parser",
  detail: "parser is ahead of origin/parser",
  project: TREE,
  projectName: "parser",
  worktreeOf: CALC,
  tone: "act",
  to: `/repos/${enc(TREE)}`,
  when: hoursAgo(5),
  action: { label: "Push 2 commits", kind: "change", cmd: "repos.push", args: { id: TREE }, project: TREE, tone: "primary" },
};
const drift = {
  id: "drift-sum:missing",
  kind: "Drift",
  title: "3 options switched on in source but not loaded here",
  detail: "A sync delivers them.",
  tone: "warn",
  to: "/drift",
  action: { label: "Review sync", kind: "nav", to: "/config/sync" },
};

const row = (over: Record<string, unknown>) => ({
  known: true,
  tone: null,
  branch: "main",
  lastWorked: hoursAgo(2),
  by: "You",
  did: "Add the tokenizer",
  didTo: `/repos/${enc(CALC)}`,
  next: null,
  nextTo: null,
  nextKind: null,
  changed: 0,
  unpushed: 0,
  behind: 0,
  repoTo: `/repos/${enc(CALC)}`,
  pr: null,
  prTitle: null,
  prTo: null,
  checks: null,
  checksText: null,
  running: 0,
  servers: 0,
  agents: 0,
  space: null,
  spaceTo: null,
  spaceSaved: false,
  session: null,
  sessionStatus: null,
  sessionTo: null,
  ...over,
});

const byHour = Array.from({ length: 24 }, (_, h) => ({ hour: String(h).padStart(2, "0"), commits: h === 9 ? 2 : 0, sessions: h === 11 ? 1 : 0, prompts: 0, pulls: 0 }));
const base = { readAt: hoursAgo(0), notes: [] as unknown[] };

const today = {
  ...base,
  day: "2026-03-10",
  weekday: "Tuesday",
  needs: [waiting, push, drift],
  pickup: [
    row({
      id: CALC, project: CALC, projectName: "calc", to: `/projects/${enc(CALC)}`, tone: "act", suggested: waiting.action, next: "Handle negatives", nextTo: "/plan/p1", nextKind: "Plan",
      changed: 3, pr: "#7", prTitle: "Parser", prTo: "/pulls/ada%2Fcalc%237", checks: "fail", checksText: "1 failing", worktrees: 1, worktreesOpen: 1,
    }),
    row({ id: SITE, project: SITE, projectName: "site", to: `/projects/${enc(SITE)}`, worktrees: 0, worktreesOpen: 0, suggested: { label: "Start dev", kind: "launch", cmd: "projects.run", args: { id: SITE, script: "pnpm:dev" }, project: SITE } }),
    row({ id: TREE, project: TREE, projectName: "parser", to: `/projects/${enc(TREE)}`, worktreeOf: CALC, worktreeOfName: "calc", unpushed: 2, suggested: push.action }),
  ],
  start: [
    { id: "space:morning", kind: "Space", name: "Morning", detail: "4 steps in site", project: SITE, projectName: "site", to: "/spaces/morning", last: null, used: 0, action: { label: "Open space", kind: "launch", cmd: "spaces.launch", args: { id: "morning" }, project: SITE } },
  ],
  running: [
    {
      id: "4242", pid: 4242, kind: "Server", name: "node vite", title: null, waiting: false, project: SITE, projectName: "site", port: 5173, url: "http://localhost:5173", exposed: false, started: hoursAgo(1), upSeconds: 3600, to: "/running/4242",
      open: { label: "Open :5173", kind: "launch", cmd: "running.open", args: { id: "4242" }, project: SITE, tone: "go" },
      stop: { label: "Stop", kind: "change", cmd: "running.stop", args: { pid: 4242 }, project: SITE, tone: "stop" },
    },
  ],
  byHour,
  facts: [
    { field: "Commits", value: "2", to: "/activity" },
    { field: "Estimated cost", value: 1.5, format: "money", to: "/usage/days/2026-03-10" },
  ],
};

const day = {
  ...base,
  day: "2026-03-09",
  weekday: "Monday",
  isToday: false,
  previous: "2026-03-08",
  next: "2026-03-10",
  projects: [
    {
      ...row({ id: SITE, project: SITE, projectName: "site", to: `/projects/${enc(SITE)}`, suggested: { label: "Resume session", kind: "launch", cmd: "sessions.resume", args: { id: "s2" }, project: SITE } }),
      commits: 2, sessions: 1, prompts: 2, opened: null, merged: null, filesChanged: 4, additions: 20, deletions: 6, first: hoursAgo(30), last: hoursAgo(26), doneBy: "You, Codex", didThen: "Rework the header", leftOpen: "3 uncommitted", waiting: true, conflicts: 0, changed: 3, unpushed: 0, pr: "#7", prTo: "/pulls/x", checks: "fail", checksText: "1 failing",
    },
  ],
  sessions: [
    { id: "s2", title: "Header", runtime: "Codex", status: "ended", canResume: true, project: SITE, projectName: "site", started: hoursAgo(30), lastActive: hoursAgo(26), prompts: 2, firstPrompt: "Rework the header", turns: 9, to: "/sessions/s2" },
  ],
  commits: [{ id: "bbbbbbb1", short: "bbbbbbb", at: hoursAgo(28), subject: "Shrink the header", by: "You", merge: false, files: 2, additions: 10, deletions: 3, project: SITE, projectName: "site", to: `/repos/${enc(SITE)}` }],
  pulls: [],
  byHour,
  facts: [{ field: "Commits", value: "2", to: "/activity" }],
  totals: {},
};

const activity = {
  ...base,
  days: 14,
  maxDays: 30,
  from: "2026-03-08",
  to: "2026-03-09",
  total: 2,
  truncated: false,
  events: [
    { id: "session:s2", at: "2026-03-09T12:00:00Z", kind: "Session", what: "Started: Header", project: SITE, projectName: "site", by: "Codex", detail: "9 turns", to: "/sessions/s2", day: "2026-03-09", timed: true },
    { id: "job:x:2026-03-08", at: "2026-03-08", kind: "Job", what: "com.me.backup ran", project: null, projectName: null, by: "launchd", detail: null, to: "/jobs/user%3Acom.me.backup", day: "2026-03-08", timed: false },
  ],
  byDay: [
    { day: "2026-03-08", commits: 0, sessions: 0, pulls: 0, spaces: 0, commands: 0, jobs: 1, total: 1 },
    { day: "2026-03-09", commits: 0, sessions: 1, pulls: 0, spaces: 0, commands: 0, jobs: 0, total: 1 },
  ],
  kinds: [
    { kind: "Commit", key: "commits", count: 0 },
    { kind: "Session", key: "sessions", count: 1 },
    { kind: "Job", key: "jobs", count: 1 },
  ],
};

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

const section = (name: string) => screen.getByRole("heading", { name }).closest("section")!;

describe("Today", () => {
  const show = (over: Record<string, unknown> = {}) => renderScreen(<TodayScreen />, { path: "/today", route: "/today", mock: { "overview.today": { ...today, ...over }, "sessions.show": { done: true, ok: true } } });

  it("puts what needs an answer first, then the projects with their next step, then what can be started", async () => {
    show();
    await screen.findByText("Tighten the parser");
    const titles = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(titles).toEqual(["Needs you", "Pick up where you left off", "Start something", "Running now", "Today so far"]);
    const pickup = within(section("Pick up where you left off"));
    expect(pickup.getByRole("link", { name: "calc" })).toHaveAttribute("href", `/projects/${enc(CALC)}`);
    expect(pickup.getByRole("link", { name: "Handle negatives" })).toHaveAttribute("href", "/plan/p1");
    expect(pickup.getByRole("link", { name: "#7" })).toHaveAttribute("href", "/pulls/ada%2Fcalc%237");
    expect(pickup.getByText("1 failing")).toBeInTheDocument();
    expect(within(section("Running now")).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    expect(within(section("Today so far")).getByRole("link", { name: "$1.50" })).toHaveAttribute("href", "/usage/days/2026-03-10");
  });

  it("asks for a context before it launches, and sends the row's own arguments", async () => {
    useUi.setState({ context: { kind: "project", id: CALC, name: "calc", projects: [CALC] } });
    const { calls } = show();
    await screen.findByText("Tighten the parser");
    await userEvent.click(within(section("Needs you")).getByRole("button", { name: "Answer" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.show" && c.args.id === "s1")).toBe(true));
  });

  it("keeps worktrees out of the project list until they are asked for", async () => {
    show();
    await screen.findByText("Tighten the parser");
    const pickup = () => within(section("Pick up where you left off"));
    expect(pickup().queryByRole("link", { name: "parser" })).not.toBeInTheDocument();
    await userEvent.click(pickup().getByRole("button", { name: /^Worktrees ?1$/ }));
    expect(pickup().getByRole("link", { name: "parser" })).toHaveAttribute("href", `/projects/${enc(TREE)}`);
    expect(pickup().getByRole("button", { name: "Push 2 commits" })).toBeInTheDocument();
  });

  it("lists the newest dozen and the rest on request", async () => {
    show({ pickup: Array.from({ length: 15 }, (_, i) => ({ ...today.pickup[1], id: `/p/${i}`, project: `/p/${i}`, projectName: `site ${i}` })) });
    await screen.findByRole("link", { name: "site 11" });
    expect(screen.queryByRole("link", { name: "site 12" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all 15" }));
    expect(screen.getByRole("link", { name: "site 14" })).toBeInTheDocument();
  });

  it("does not link a folder that has no project screen", async () => {
    show({ needs: [{ ...waiting, project: "/Users/ada/projects", projectName: "projects", known: false }] });
    expect(await screen.findByText("projects")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "projects" })).not.toBeInTheDocument();
  });

  it("shows a worktree's needs in the context of its project and hides other projects", async () => {
    useUi.setState({ context: { kind: "project", id: CALC, name: "calc", projects: [CALC] } });
    show();
    await screen.findByText("2 commits to push in parser");
    expect(within(section("Pick up where you left off")).queryByRole("link", { name: "site" })).not.toBeInTheDocument();
  });

  it("shows a worktree's own rows when that worktree is the context", async () => {
    useUi.setState({ context: { kind: "project", id: TREE, name: "parser", projects: [TREE] } });
    show();
    expect(await screen.findByText("2 commits to push in parser")).toBeInTheDocument();
    expect(screen.queryByText("Tighten the parser")).not.toBeInTheDocument();
    await userEvent.click(within(section("Pick up where you left off")).getByRole("button", { name: /^Worktrees ?1$/ }));
    expect(within(section("Pick up where you left off")).getByRole("link", { name: "parser" })).toBeInTheDocument();
  });

  it("opens the record when a row is clicked", async () => {
    show();
    await userEvent.click(await screen.findByText("Claude Code is waiting for your answer"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("says what is missing instead of looking complete", async () => {
    show({
      notes: [
        { source: "pullsYours", command: "pulls.list", problem: "still reading", stale: false },
        { source: "prHistory", command: "gh api graphql", problem: "The GitHub tool (gh) is not installed", stale: false },
      ],
    });
    expect(await screen.findByText(/Still reading, not shown yet: your open pull requests/)).toBeInTheDocument();
    expect(screen.getByText(/gh\) is not installed/)).toBeInTheDocument();
  });

  it("does not claim there is nothing while it is still reading", async () => {
    show({ needs: [], pickup: [], notes: [{ source: "repos", command: "repos.list", problem: "still reading", stale: false }] });
    expect(await screen.findByText(/Reading your projects/)).toBeInTheDocument();
    expect(screen.queryByText("Nothing is waiting on you")).not.toBeInTheDocument();
  });

  it("has an honest empty state in every part", async () => {
    show({ needs: [], pickup: [], start: [], running: [], byHour: byHour.map((h) => ({ ...h, commits: 0, sessions: 0 })), facts: [] });
    expect(await screen.findByText("Nothing is waiting on you")).toBeInTheDocument();
    expect(screen.getByText("No project was worked on in the last 14 days")).toBeInTheDocument();
    expect(screen.getByText("Nothing saved to start yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New space" })).toBeInTheDocument();
    expect(screen.getByText("Nothing is running")).toBeInTheDocument();
  });

  it("shows the problem and a way to try again", async () => {
    renderScreen(<TodayScreen />, {
      mock: () => {
        throw new Error("could not read");
      },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("could not read");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("Yesterday", () => {
  it("says what was done, what is open, and offers to carry on", async () => {
    const { calls } = renderScreen(<DayScreen />, { path: "/yesterday", route: "/yesterday", mock: { "overview.day": day } });
    const done = within((await screen.findByRole("heading", { name: "What was done" })).closest("section")!);
    expect(calls.find((c) => c.cmd === "overview.day")!.args).toEqual({ day: "yesterday" });
    expect(done.getByText("Rework the header")).toBeInTheDocument();
    expect(done.getByRole("columnheader", { name: /Changed/ })).toBeInTheDocument();
    expect(done.getByRole("link", { name: "3" })).toHaveAttribute("href", `/repos/${enc(SITE)}`);
    expect(done.getByRole("link", { name: "#7" })).toHaveAttribute("href", "/pulls/x");
    expect(done.getByText("1 failing")).toBeInTheDocument();
    expect(done.getByRole("button", { name: "Resume session" })).toBeInTheDocument();
    expect(done.getByRole("link", { name: "site" })).toHaveAttribute("href", `/projects/${enc(SITE)}`);
    await userEvent.click(screen.getByRole("button", { name: /^Commits ?1$/ }));
    expect(screen.getByRole("link", { name: "Shrink the header" })).toHaveAttribute("href", `/repos/${enc(SITE)}`);
  });

  it("goes to the day before", async () => {
    const { calls } = renderScreen(<DayScreen />, { path: "/yesterday", route: "/yesterday", mock: { "overview.day": day } });
    await userEvent.click(await screen.findByRole("button", { name: "Day before" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "overview.day" && c.args.day === "2026-03-08")).toBe(true));
  });

  it("is plain about a day with nothing in it", async () => {
    renderScreen(<DayScreen />, { path: "/yesterday", route: "/yesterday", mock: { "overview.day": { ...day, projects: [], sessions: [], commits: [], facts: [] } } });
    expect(await screen.findByText("Nothing was done on this Mac that day")).toBeInTheDocument();
    expect(screen.getByText("No agent session was worked in that day")).toBeInTheDocument();
  });
});

describe("Needs you", () => {
  const answer = {
    ...base,
    items: [waiting, push, drift],
    total: 3,
    kinds: [
      { kind: "Session waiting", count: 1 },
      { kind: "Repository", count: 1 },
      { kind: "Drift", count: 1 },
    ],
  };

  it("lists everything with its action and narrows to one kind", async () => {
    renderScreen(<InboxScreen />, { path: "/inbox", route: "/inbox", mock: { "overview.notifications": answer } });
    expect(await screen.findByRole("link", { name: "2 commits to push in parser" })).toHaveAttribute("href", `/repos/${enc(TREE)}`);
    expect(screen.getByRole("button", { name: "Review sync" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Drift ?1$/ }));
    expect(screen.queryByText("Tighten the parser")).not.toBeInTheDocument();
    expect(screen.getByText(drift.title)).toBeInTheDocument();
  });

  it("says so when nothing waits", async () => {
    renderScreen(<InboxScreen />, { path: "/inbox", route: "/inbox", mock: { "overview.notifications": { ...base, items: [], kinds: [], total: 0 } } });
    expect(await screen.findByText("Nothing is waiting on you")).toBeInTheDocument();
  });
});

describe("Needs you without GitHub", () => {
  it("says pull requests are missing and how to fix it", async () => {
    const notes = [{ source: "pullsYours", command: "pulls.list", problem: "GitHub is not signed in. To fix it: gh auth login", stale: false }];
    renderScreen(<InboxScreen />, { path: "/inbox", route: "/inbox", mock: { "overview.notifications": { ...base, notes, items: [], kinds: [], total: 0 } } });
    expect(await screen.findByText(/gh auth login/)).toBeInTheDocument();
    expect(screen.getByText("Not shown")).toBeInTheDocument();
  });
});

describe("Activity", () => {
  it("lists events that lead to their record and asks for one day", async () => {
    const { calls } = renderScreen(<ActivityScreen />, { path: "/activity", route: "/activity", mock: { "overview.activity": activity } });
    expect(await screen.findByRole("link", { name: "Started: Header" })).toHaveAttribute("href", "/sessions/s2");
    expect(screen.getByRole("link", { name: "com.me.backup ran" })).toHaveAttribute("href", "/jobs/user%3Acom.me.backup");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Day" }), "2026-03-08");
    await waitFor(() => expect(calls.some((c) => c.cmd === "overview.activity" && c.args.day === "2026-03-08")).toBe(true));
    expect(screen.getByRole("button", { name: "Show every day" })).toBeInTheDocument();
  });

  it("explains an empty timeline", async () => {
    renderScreen(<ActivityScreen />, {
      path: "/activity",
      route: "/activity",
      mock: { "overview.activity": { ...activity, events: [], total: 0, byDay: [], kinds: activity.kinds.map((k) => ({ ...k, count: 0 })) } },
    });
    expect(await screen.findByText("Nothing happened in the last 14 days")).toBeInTheDocument();
  });
});

describe("helpers", () => {
  it("the short list keeps room for every kind", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ ...waiting, id: `w${i}` }) as Need);
    const { rows, total } = topNeeds([...many, drift as Need], null, true);
    expect(rows.map((r) => r.id)).toEqual(["w0", "w1", "w2", "drift-sum:missing"]);
    expect(total).toBe(10);
  });

  it("a due date reads as a date, the past as how long ago", () => {
    expect(since("2030-01-02")).toMatch(/2/);
    expect(since(hoursAgo(3))).toBe("3h ago");
    expect(since(undefined)).toBe("");
  });

  it("the hour chart starts and ends with work", () => {
    expect(workedHours(byHour).map((h) => h.hour)).toEqual(["09", "10", "11"]);
  });

  it("serves the sidebar's paths", () => {
    expect(routes.map((r) => r.path)).toEqual(["/today", "/yesterday", "/inbox", "/activity"]);
  });
});
