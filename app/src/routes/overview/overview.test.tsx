import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { ACTION_LOG_KEY, appendAction, resetActionLogForTests } from "@/lib/actionlog";
import { renderScreen } from "@/test/render";
import { datasets, routes } from "./index";
import { since, topNeeds, workedHours } from "./shared";
import { TodayScreen } from "./today";
import { DayScreen } from "./day";
import { InboxScreen } from "./inbox";
import { ActivityScreen, daysBack, rangeFor } from "./activity";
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
  id: `repo-push:${TREE}`,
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
      changed: 3, pr: "#7", prTitle: "Parser", prTo: "/pulls/ada%2Fcalc%237", checks: "fail", checksText: "1 failing", worktrees: 1, worktreesOpen: 1, running: 1, servers: 1,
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
    { field: "Commits", value: "2", to: "/activity?days=30&day=2026-03-10&kind=Commit", source: "git log --all --shortstat in every project" },
    { field: "Estimated cost", value: 1.5, format: "money", to: "/usage/days/2026-03-10", source: "usage.day" },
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
      commits: 2, sessions: 1, prompts: 2, opened: null, merged: null, filesChanged: 4, additions: 20, deletions: 6, first: hoursAgo(30), last: hoursAgo(26), doneBy: ["You", "Codex"], didThen: "Rework the header", didThenTo: "/prompts/p1", didThenKind: "Prompt", waiting: true, conflicts: 0, changed: 3, unpushed: 0, pr: "#7", prTo: "/pulls/x", checks: "fail", checksText: "1 failing",
    },
  ],
  sessions: [
    { id: "s2", title: "Header", runtime: "Codex", status: "ended", canResume: true, project: SITE, projectName: "site", started: hoursAgo(30), lastActive: hoursAgo(26), prompts: 2, firstPrompt: "Rework the header", turns: 9, to: "/sessions/s2" },
  ],
  commits: [{ id: "bbbbbbb1", short: "bbbbbbb", at: hoursAgo(28), subject: "Shrink the header", by: "You", merge: false, files: 2, additions: 10, deletions: 3, project: SITE, projectName: "site", to: `/repos/${enc(SITE)}` }],
  pulls: [],
  byHour,
  facts: [{ field: "Commits", value: "2", to: "/activity?days=30&day=2026-03-09&kind=Commit", source: "git log --all --shortstat in every project" }],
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
  day: null,
  hour: null,
  kind: null,
  events: [
    { id: "session:s2", at: "2026-03-09T12:00:00Z", kind: "Session", what: "Started: Header", project: SITE, projectName: "site", by: "Codex", turns: 9, model: "fable", to: "/sessions/s2", day: "2026-03-09", timed: true },
    { id: "job:x:2026-03-08", at: "2026-03-08", kind: "Job", what: "com.me.backup ran", project: null, projectName: null, by: "launchd", lines: 12, to: "/jobs/user%3Acom.me.backup", day: "2026-03-08", timed: false },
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

  it("every count leads to the list behind it, and every fact names its source", async () => {
    show();
    await screen.findByText("Tighten the parser");
    const pickup = within(section("Pick up where you left off"));
    expect(pickup.getByRole("columnheader", { name: /Servers/ })).toBeInTheDocument();
    expect(pickup.queryByRole("columnheader", { name: /Agents/ })).not.toBeInTheDocument();
    const calc = pickup.getByRole("link", { name: "calc" }).closest("tr")!;
    expect(within(calc).getByRole("link", { name: "3" })).toHaveAttribute("href", `/repos/${enc(CALC)}`);
    const ones = within(calc).getAllByRole("link", { name: "1" }).map((a) => a.getAttribute("href"));
    expect(ones).toContain(`/running?project=${enc(CALC)}`);
    expect(ones).toContain(`/today?show=worktrees&of=${enc(CALC)}`);
    expect(pickup.getByText("Parser")).toBeInTheDocument();
    const facts = within(section("Today so far"));
    expect(facts.getByRole("link", { name: "2" })).toHaveAttribute("href", "/activity?days=30&day=2026-03-10&kind=Commit");
    expect(facts.getByText("git log --all --shortstat in every project")).toBeInTheDocument();
  });

  it("lists one project's worktrees when a count asked for them", async () => {
    const other = row({ id: `${SITE}.worktrees/blog`, project: `${SITE}.worktrees/blog`, projectName: "blog", to: "/projects/x", worktreeOf: SITE, worktreeOfName: "site", suggested: push.action });
    renderScreen(<TodayScreen />, { path: `/today?show=worktrees&of=${enc(CALC)}`, route: "/today", mock: { "overview.today": { ...today, pickup: [...today.pickup, other] } } });
    await screen.findByText(/Worktrees of calc/);
    const pickup = within(screen.getByRole("heading", { name: "Pick up where you left off" }).closest("section")!);
    expect(pickup.getByRole("link", { name: "parser" })).toBeInTheDocument();
    expect(pickup.queryByRole("link", { name: "blog" })).not.toBeInTheDocument();
    await userEvent.click(pickup.getByRole("button", { name: "Show every worktree" }));
    expect(pickup.getByRole("link", { name: "blog" })).toBeInTheDocument();
  });

  it("keeps the project when the narrowed worktree list shows all of them", async () => {
    const trees = Array.from({ length: 14 }, (_, i) => row({ id: `${CALC}.worktrees/t${i}`, project: `${CALC}.worktrees/t${i}`, projectName: `tree ${i}`, to: `/projects/t${i}`, worktreeOf: CALC, worktreeOfName: "calc", suggested: push.action }));
    const other = row({ id: `${SITE}.worktrees/blog`, project: `${SITE}.worktrees/blog`, projectName: "blog", to: "/projects/x", worktreeOf: SITE, worktreeOfName: "site", suggested: push.action });
    renderScreen(<TodayScreen />, { path: `/today?show=worktrees&of=${enc(CALC)}`, route: "/today", mock: { "overview.today": { ...today, pickup: [today.pickup[0], ...trees, other] } } });
    await screen.findByText(/Worktrees of calc/);
    await userEvent.click(screen.getByRole("button", { name: "Show all 14" }));
    expect(await screen.findByRole("link", { name: "tree 13" })).toBeInTheDocument();
    expect(screen.getByText(/Worktrees of calc/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "blog" })).not.toBeInTheDocument();
  });

  it("offers the one button that mends a source, and names the command behind a note", async () => {
    show({
      notes: [
        {
          source: "pullsYours",
          command: "pulls.list",
          problem: "GitHub is not signed in. To fix it: gh auth login",
          stale: false,
          fix: "gh auth login",
          action: { label: "Sign in to GitHub", kind: "launch", cmd: "accounts.signIn", args: { id: "github" }, tone: "primary" },
        },
      ],
    });
    expect(await screen.findByRole("button", { name: "Sign in to GitHub" })).toBeInTheDocument();
    expect(screen.getByText("pulls.list")).toBeInTheDocument();
  });

  it("can show every command the screen was read from, with its age", async () => {
    show({ reads: [{ source: "repos", command: "repos.list", ageSeconds: 12 }, { source: "commits", command: "git log --all --shortstat", ageSeconds: 400 }] });
    await userEvent.click(await screen.findByText("Read from 2 commands"));
    expect(screen.getByText("repos.list")).toBeInTheDocument();
    expect(screen.getByText("6 min ago")).toBeInTheDocument();
    expect(screen.getByText("just now")).toBeInTheDocument();
  });

  it("links the newest session of a project", async () => {
    show({ pickup: [{ ...today.pickup[0], session: "s1", sessionStatus: "waiting", sessionTo: "/sessions/s1" }] });
    await screen.findByText("Tighten the parser");
    const pickup = within(section("Pick up where you left off"));
    expect(pickup.getByRole("link", { name: "Waiting" })).toHaveAttribute("href", "/sessions/s1");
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

  it("says how old a kept answer is, and plainly when it is more than a day old", async () => {
    show({ notes: [{ source: "repos", command: "repos.list", problem: "still reading", stale: true, ageSeconds: 180 }] });
    expect(await screen.findByText(/Reading repositories again\. Shown as of 3 min ago\./)).toBeInTheDocument();
    expect(screen.queryByText(/more than a day old/)).not.toBeInTheDocument();
  });

  it("calls out an answer that is more than a day old", async () => {
    show({
      notes: [
        { source: "repos", command: "repos.list", problem: "still reading", stale: true, ageSeconds: 2 * 86_400 + 60 },
        { source: "domains", command: "dns.domains", problem: "could not be read just now", stale: true, ageSeconds: 5 * 3600 },
      ],
    });
    expect(await screen.findByText(/Shown as of 2 days ago\./)).toBeInTheDocument();
    expect(screen.getByText(/could not be read just now \(shown as of 5 hours ago\)/)).toBeInTheDocument();
    expect(screen.getByText("What is shown for repositories is more than a day old.")).toBeInTheDocument();
  });

  it("says that no project folder is set instead of that nothing was worked on", async () => {
    show({ needs: [], pickup: [], projectsProblem: { reason: "No project folder is set", fix: "Add one in Settings" } });
    expect(await screen.findByText("No project folder is set")).toBeInTheDocument();
    expect(screen.getByText(/Add one in Settings\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Settings" })).toBeInTheDocument();
    expect(screen.queryByText("No project was worked on in the last 14 days")).not.toBeInTheDocument();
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
    expect(done.getByRole("link", { name: "Rework the header" })).toHaveAttribute("href", "/prompts/p1");
    expect(done.getByRole("columnheader", { name: /Changed/ })).toBeInTheDocument();
    expect(done.getByRole("link", { name: "3" })).toHaveAttribute("href", `/repos/${enc(SITE)}`);
    expect(done.getByRole("link", { name: "4" })).toHaveAttribute("href", `/yesterday?day=2026-03-09&part=commits&project=${enc(SITE)}`);
    // The prompts count leads to the prompts themselves, on the prompt history screen for that day.
    const prompts = done.getByRole("columnheader", { name: /Prompts/ });
    const col = [...prompts.parentElement!.children].indexOf(prompts);
    const siteRow = done.getByRole("link", { name: "site" }).closest("tr")!;
    expect(within(siteRow.children[col] as HTMLElement).getByRole("link", { name: "2" })).toHaveAttribute("href", "/prompts?day=2026-03-09");
    expect(done.getByText("Codex")).toBeInTheDocument();
    expect(done.getByText("You")).toBeInTheDocument();
    expect(done.getByRole("link", { name: "#7" })).toHaveAttribute("href", "/pulls/x");
    expect(done.getByText("1 failing")).toBeInTheDocument();
    expect(done.getByRole("button", { name: "Resume session" })).toBeInTheDocument();
    expect(done.getByRole("link", { name: "site" })).toHaveAttribute("href", `/projects/${enc(SITE)}`);
    await userEvent.click(screen.getByRole("button", { name: /^Commits ?1$/ }));
    expect(screen.getByRole("link", { name: "Shrink the header" })).toHaveAttribute("href", `/repos/${enc(SITE)}`);
  });

  it("narrows the details to one project, and names the day it shows", async () => {
    renderScreen(<DayScreen />, { path: `/yesterday?day=2026-03-09&part=commits&project=${enc(SITE)}`, route: "/yesterday", mock: { "overview.day": day } });
    expect(await screen.findByRole("heading", { name: "The details of site" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveTextContent("Yesterday");
    expect(screen.getByRole("link", { name: "Shrink the header" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Every project" }));
    expect(screen.getByRole("heading", { name: "The details" })).toBeInTheDocument();
  });

  it("is honest when the project asked for did nothing in that part", async () => {
    renderScreen(<DayScreen />, { path: `/yesterday?day=2026-03-09&part=commits&project=${enc(CALC)}`, route: "/yesterday", mock: { "overview.day": day } });
    expect(await screen.findByText(new RegExp(`No commit was made in .* that day`))).toBeInTheDocument();
  });

  it("lists a worktree's sessions under the project they were counted for", async () => {
    const inTree = { ...day.sessions[0], id: "s9", title: "In the parser worktree", project: TREE, projectName: "parser", worktreeOf: CALC, to: "/sessions/s9" };
    renderScreen(<DayScreen />, { path: `/yesterday?day=2026-03-09&part=sessions&project=${enc(CALC)}`, route: "/yesterday", mock: { "overview.day": { ...day, sessions: [...day.sessions, inTree] } } });
    expect(await screen.findByRole("link", { name: "In the parser worktree" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Header" })).not.toBeInTheDocument();
  });

  it("leads to the timeline over a range that holds the day", async () => {
    renderScreen(<DayScreen />, { path: "/yesterday?day=2026-03-09", route: "/yesterday", mock: { "overview.day": day } });
    expect(await screen.findByRole("link", { name: "Timeline" })).toHaveAttribute("href", "/activity?days=30&day=2026-03-09");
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

  const behind = {
    id: `repo-behind:${SITE}`,
    kind: "Repository",
    title: "site is 3 commits behind",
    detail: "main is behind origin/main",
    project: SITE,
    projectName: "site",
    tone: "none",
    to: `/repos/${enc(SITE)}`,
    action: { label: "Pull 3", kind: "change", cmd: "repos.pull", args: { id: SITE }, project: SITE },
  };
  const aside = { ...drift, id: "drift-sum:unmanaged", title: "2 options loaded here but not in the source", until: null, dismissedAt: hoursAgo(20) };
  const snoozed = { ...waiting, id: "session-waiting:s9", title: "Old question", until: new Date(Date.now() + 3_600_000).toISOString(), dismissedAt: hoursAgo(1) };
  const put = (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview: { effect: "Hides it.", command: "write dismissed.json", cwd: null, destructive: false } });
  const full = { ...answer, later: [behind], dismissed: [aside, snoozed] };

  it("keeps information under Later and lets a row be dismissed or snoozed", async () => {
    const { calls } = renderScreen(<InboxScreen />, { path: "/inbox", route: "/inbox", mock: { "overview.notifications": full, "overview.dismiss": put } });
    await screen.findByText("Tighten the parser");
    const later = within(section("Later"));
    expect(later.getByRole("link", { name: "site is 3 commits behind" })).toHaveAttribute("href", `/repos/${enc(SITE)}`);
    expect(later.getByRole("button", { name: "Pull 3" })).toBeInTheDocument();
    // The bell's own count is the "Needs you" chip: Later and Dismissed are not in it.
    expect(screen.getByRole("button", { name: /^Needs you ?3$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Dismissed ?2$/ })).toBeInTheDocument();

    await userEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[0]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "overview.dismiss" && c.args.confirm && c.args.id === waiting.id && c.args.hours == null)).toBe(true));
    await userEvent.click(screen.getAllByRole("button", { name: "Snooze a day" })[1]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "overview.dismiss" && c.args.confirm && c.args.id === push.id && c.args.hours === 24)).toBe(true));
  });

  it("lists what was put aside, with when it comes back, and brings one back", async () => {
    const { calls } = renderScreen(<InboxScreen />, { path: "/inbox", route: "/inbox", mock: { "overview.notifications": full, "overview.undismiss": put } });
    await userEvent.click(await screen.findByRole("button", { name: /^Dismissed ?2$/ }));
    expect(screen.getByText("2 options loaded here but not in the source")).toBeInTheDocument();
    expect(screen.getByText("For good")).toBeInTheDocument();
    expect(screen.getByText("Old question")).toBeInTheDocument();
    expect(screen.queryByText("Tighten the parser")).not.toBeInTheDocument();
    // The one that comes back soonest is listed first; what was put aside for good comes last.
    await userEvent.click(screen.getAllByRole("button", { name: "Bring back" })[0]);
    await waitFor(() => expect(calls.some((c) => c.cmd === "overview.undismiss" && c.args.confirm && c.args.id === snoozed.id)).toBe(true));
  });

  it("has an honest empty Dismissed tab", async () => {
    renderScreen(<InboxScreen />, { path: "/inbox?show=dismissed", route: "/inbox", mock: { "overview.notifications": answer } });
    expect(await screen.findByText("Nothing is put aside")).toBeInTheDocument();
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

  it("shows one fact per column and lists one hour of a day on request", async () => {
    const { calls } = renderScreen(<ActivityScreen />, {
      path: "/activity?day=2026-03-09&hour=12",
      route: "/activity",
      mock: { "overview.activity": { ...activity, day: "2026-03-09", hour: 12, events: [activity.events[0]], total: 1 } },
    });
    expect(await screen.findByRole("link", { name: "Started: Header" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "overview.activity")!.args).toMatchObject({ day: "2026-03-09", hour: 12 });
    expect(screen.getByRole("columnheader", { name: /Turns/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Model/ })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Detail" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /Log lines/ })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /2026|March|Mar|Monday/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Prompts typed that day" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show the whole day" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "overview.activity" && c.args.day === "2026-03-09" && c.args.hour == null)).toBe(true));
  });

  it("an hour leads on to the prompt history, which the hour bars counted but the timeline does not list", async () => {
    renderScreen(<ActivityScreen />, {
      path: "/activity?day=2026-03-09&hour=12",
      route: "/activity",
      mock: { "overview.activity": { ...activity, day: "2026-03-09", hour: 12, events: [], total: 0 } },
    });
    expect(await screen.findByText(/Prompts typed are counted on the hour chart/)).toBeInTheDocument();
    expect(screen.queryByText(/jobs known by their day alone are not/)).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Prompts typed that day" })[0]);
    await waitFor(() => expect(screen.getByTestId("elsewhere")).toBeInTheDocument());
  });

  it("reads a range that holds a day picked further back than 14 days", async () => {
    const now = new Date(2026, 11, 25, 9);
    expect(daysBack("2026-12-05", now)).toBe(20);
    expect(daysBack("2026-12-25", now)).toBe(0);
    expect(rangeFor(NaN, "2026-12-05", now)).toBe(30);
    expect(rangeFor(NaN, "2026-12-20", now)).toBe(14);
    expect(rangeFor(7, "2026-12-20", now)).toBe(7);
    expect(rangeFor(7, "2026-12-15", now)).toBe(14);
    expect(rangeFor(NaN, null, now)).toBe(14);
    const old = new Date(Date.now() - 20 * 86_400_000);
    const iso = `${old.getFullYear()}-${String(old.getMonth() + 1).padStart(2, "0")}-${String(old.getDate()).padStart(2, "0")}`;
    const { calls } = renderScreen(<ActivityScreen />, { path: `/activity?day=${iso}`, route: "/activity", mock: { "overview.activity": { ...activity, day: iso } } });
    await screen.findByRole("link", { name: "Started: Header" });
    expect(calls.find((c) => c.cmd === "overview.activity")!.args).toMatchObject({ day: iso, days: 30 });
  });

  it("keeps the shown rows' own day in the title while another day is read", async () => {
    const { calls } = renderScreen(<ActivityScreen />, {
      path: "/activity?day=2026-03-09",
      route: "/activity",
      // The second day never answers, so the first answer stays on screen as a placeholder.
      mock: { "overview.activity": (args: Record<string, unknown>) => (args.day === "2026-03-09" ? { ...activity, day: "2026-03-09", events: [activity.events[0]], total: 1 } : new Promise(() => {})) },
    });
    const title = await screen.findByRole("heading", { name: /9/ });
    const shown = title.textContent;
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Day" }), "2026-03-08");
    await waitFor(() => expect(calls.some((c) => c.cmd === "overview.activity" && c.args.day === "2026-03-08")).toBe(true));
    expect(screen.getByRole("link", { name: "Started: Header" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: shown! })).toBeInTheDocument();
    expect(screen.getByText(/^Reading /)).toBeInTheDocument();
  });

  it("names the kind when a kind has nothing", async () => {
    renderScreen(<ActivityScreen />, {
      path: "/activity?kind=Commit",
      route: "/activity",
      mock: { "overview.activity": { ...activity, kind: "Commit", events: [], total: 0 } },
    });
    expect(await screen.findByText("No commits in the last 14 days")).toBeInTheDocument();
  });

  it("explains an empty timeline", async () => {
    renderScreen(<ActivityScreen />, {
      path: "/activity",
      route: "/activity",
      mock: { "overview.activity": { ...activity, events: [], total: 0, byDay: [], kinds: activity.kinds.map((k) => ({ ...k, count: 0 })) } },
    });
    expect(await screen.findByText("Nothing happened in the last 14 days")).toBeInTheDocument();
  });

  it("lists what MacBolt ran, newest first, with a failure's output, and can clear it", async () => {
    localStorage.removeItem(ACTION_LOG_KEY);
    resetActionLogForTests();
    appendAction({ cmd: "repos.fetch", label: "Fetch", at: Date.now() - 60_000, ms: 800, ok: true, message: "Fetched" });
    appendAction({ cmd: "repos.push", label: "Push", at: Date.now(), ms: 300, ok: false, message: "Rejected", args: { id: SITE }, stderr: "! [rejected] main -> main (non-fast-forward)" });
    renderScreen(<ActivityScreen />, { path: "/activity", route: "/activity", mock: { "overview.activity": activity } });
    const ran = within((await screen.findByRole("heading", { name: "What MacBolt ran" })).closest("section")!);
    const rows = ran.getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Push");
    expect(rows[0]).toHaveTextContent("Failed");
    expect(rows[0]).toHaveTextContent("Rejected");
    expect(rows[1]).toHaveTextContent("Done");
    await userEvent.click(within(rows[0]).getByText("Details"));
    expect(within(rows[0]).getByText(/non-fast-forward/)).toBeInTheDocument();
    await userEvent.click(ran.getByRole("button", { name: "Clear" }));
    expect(ran.getByText("MacBolt has not run anything yet")).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(ACTION_LOG_KEY)!)).toEqual([]);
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

describe("datasets", () => {
  const byId = (id: string) => datasets.find((d) => d.id === id)!;

  it("are named once each, after this domain, with a name field among their fields", () => {
    const ids = datasets.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.startsWith("overview."))).toBe(true);
    for (const d of datasets) {
      expect(d.domain).toBe("overview");
      expect(d.fields.map((f) => f.key), d.id).toContain(d.nameField);
      if (d.dateField) expect(d.fields.map((f) => f.key), d.id).toContain(d.dateField);
      expect(d.listTo.startsWith("/"), d.id).toBe(true);
      expect(d.about.length, d.id).toBeGreaterThan(20);
    }
  });

  it("pull their rows out of the answers the core sends", () => {
    const needs = byId("overview.needs");
    const items = needs.rows({ ...base, items: [waiting, push, drift], kinds: [], total: 3 });
    expect(items).toHaveLength(3);
    expect(needs.detailTo!(items[0])).toBe("/sessions/s1");
    expect(needs.rowKey(items[1])).toBe(push.id);
    expect(byId("overview.needsByKind").detailTo!({ kind: "Session waiting", count: 1 })).toBe("/inbox?kind=Session%20waiting");
    expect(byId("overview.pickup").rows(today)).toHaveLength(3);
    expect(byId("overview.running").rows(today).map((r) => byId("overview.running").rowKey(r))).toEqual(["Server:4242"]);
    expect(byId("overview.byHour").rows(today)).toHaveLength(24);
    expect(byId("overview.byHour").detailTo!(today.byHour[9])).toMatch(/^\/activity\?day=\d{4}-\d{2}-\d{2}&hour=9$/);
    // Timed rows group by their time, never by the date-only `day` (read as UTC midnight, a day early west of Greenwich).
    expect(byId("overview.activity").dateField).toBe("at");
    expect(byId("overview.activityByDay").dateField).toBeUndefined();
    expect(byId("overview.facts").detailTo!(today.facts[0])).toBe(today.facts[0].to);
    expect(byId("overview.dayProjects").rows(day).map((r) => byId("overview.dayProjects").rowKey(r))).toEqual([SITE]);
    expect(byId("overview.dayCommits").rows(day)).toHaveLength(1);
    expect(byId("overview.daySessions").detailTo!(day.sessions[0])).toBe("/sessions/s2");
    expect(byId("overview.dayPulls").rows(day)).toEqual([]);
    expect(byId("overview.activity").rows(activity)).toHaveLength(2);
    expect(byId("overview.activityByDay").detailTo!(activity.byDay[0])).toBe("/activity?day=2026-03-08");
    expect(byId("overview.commits").rows({ ...base, days: 30, total: 1, commits: day.commits, command: "git log --all --shortstat in every project" })).toHaveLength(1);
    expect(byId("overview.sources").rows({ ...base, notes: [{ source: "repos", command: "repos.list", problem: "still reading", stale: false }] })).toHaveLength(1);
  });

  it("ask the core for a sample day and a bounded range, never for everything", () => {
    expect(byId("overview.dayCommits").args).toEqual({ day: "yesterday" });
    expect(byId("overview.activity").args).toEqual({ days: 14 });
    expect(byId("overview.commits").args).toEqual({ days: 30 });
  });
});

describe("overview.sources leads each note to its source's screen", () => {
  const sources = datasets.find((d) => d.id === "overview.sources")!;
  const note = (source: string, command = "x") => ({ source, command, problem: "timed out", stale: false });

  it("maps the sources the core names to their screens", () => {
    expect(sources.detailTo!(note("repos", "repos.list"))).toBe("/repos");
    expect(sources.detailTo!(note("pullsReview", "pulls.list"))).toBe("/pulls/review");
    expect(sources.detailTo!(note("commits"))).toBe("/activity?days=30&kind=Commit");
    expect(sources.detailTo!(note("usageToday", "usage.day"))).toMatch(/^\/usage\/days\/\d{4}-\d{2}-\d{2}$/);
    // The header's switcher holds workspaces; an unknown key has no screen. Neither gets a made-up link.
    expect(sources.detailTo!(note("workspaces", "workspaces.list"))).toBeUndefined();
    expect(sources.detailTo!(note("nope"))).toBeUndefined();
    // That every mapped screen is a real route is checked across all domains in src/routes/datasets.test.ts.
  });
});
