import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRoutes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { renderScreen } from "@/test/render";
import { datasets, routes } from "./index";
import type { RunRow, UpdateRow, UpdatesPlan, UpdatesRuns, UpdatesStatus } from "./types";

function Updates() {
  return useRoutes(routes);
}

// ── Mock answers, shaped exactly like the Rust output ──────────────────────

const SHOP = "/p/shop";

const status: UpdatesStatus = {
  available: true,
  via: "worktree",
  viaNote: "The command line is read from the unmerged worktree ~/projects/shared-components.worktrees/sc-updates. Merge sc-updates/work in shared-components; this path goes away after that.",
  cli: "~/projects/shared-components.worktrees/sc-updates/component-updates/src/cli.mjs",
  checkout: "~/projects/shared-components.worktrees/sc-updates",
  reason: null,
  fix: null,
  node: true,
  gh: { installed: true, signedIn: false },
  auto: { installed: false, loaded: null, plist: "~/Library/LaunchAgents/dev.macbolt.component-updates.plist", script: "~/x/auto-run.sh", intervalMinutes: 30 },
  publish: false,
  lastRun: null,
  stateDir: "~/Library/Application Support/MacBolt/component-updates",
};

const prepare = (component: string) => ({ label: "Prepare", kind: "change" as const, cmd: "updates.prepare", args: { project: SHOP, component }, project: SHOP, tone: "primary" as const });

const row = (over: Partial<UpdateRow>): UpdateRow => ({
  id: "shop/safe-files/0.2.1", project: "shop", projectPath: SHOP, component: "safe-files", from: "0.2.0", to: "0.2.1", kind: "patch", bump: "patch", breaking: false,
  reason: "a patch release, not breaking", changedFiles: ["server/safe-files.mjs"], filesChanged: 1, editedFiles: [], missingFiles: [], checks: "Not run", checksTone: "none",
  run: null, worktree: null, worktreeExists: false, url: null, pullId: null, suggested: prepare("safe-files"), ...over,
});

const plan: UpdatesPlan = {
  available: true,
  via: "worktree",
  readAt: new Date().toISOString(),
  summary: { projects: 1, current: 3, patch: 1, minor: 1, major: 1 },
  updates: [
    row({}),
    row({
      id: "shop/kit/2.0.0", component: "kit", from: "1.0.0", to: "2.0.0", kind: "major", breaking: true, checks: "Passed", checksTone: "go", run: "run-kit.json", worktreeExists: true, filesChanged: 3,
      suggested: { label: "Publish", kind: "change", cmd: "updates.publish", args: { project: SHOP, component: "kit" }, project: SHOP, tone: "primary" },
    }),
    row({ id: "shop/box/1.1.0", component: "box", from: "1.0.0", to: "1.1.0", kind: "minor", checks: "No checks ran", checksTone: "warn", pullId: "o/shop#7", suggested: { label: "Open the pull request", kind: "nav", to: "/pulls/o%2Fshop%237" } }),
  ],
  problems: [{ project: "gone", path: "/p/gone", problem: "the folder is missing" }],
};

const run: RunRow = {
  id: "run-kit.json", file: "~/state/run-kit.json", command: "prepare", project: "shop", projectPath: SHOP, component: "kit", from: "1.0.0", to: "2.0.0", kind: "major", breaking: true,
  state: "prepared", stateLabel: "Prepared, checks passed", tone: "go", passed: true, startedAt: "2026-12-25T10:00:00Z", finishedAt: "2026-12-25T10:01:00Z",
  branch: "sc-update/kit-2.0.0", worktree: "/p/shop.worktrees/sc-update-kit-2.0.0", worktreeExists: true, commit: "abcdef1234567890", problem: null, url: null, pullId: null,
  checksRun: 1, checksPassed: 1, checksLabel: "1 of 1 passed",
};

const runs: UpdatesRuns = { stateDir: "~/state", runs: [run] };

const mock = { "updates.status": status, "updates.plan": plan, "updates.runs": runs };

describe("Component updates", () => {
  it("lists what is behind with the next step for each, and the runs", async () => {
    renderScreen(<Updates />, { path: "/updates", mock });
    expect(await screen.findByText("safe-files")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Prepare" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open the pull request" })).toBeInTheDocument();
    // The kind is a word, not only a colour.
    expect(screen.getAllByText("Major").length).toBeGreaterThan(0);
    expect(screen.getByText("Patch")).toBeInTheDocument();
    // Passed with nothing checked is not called passed.
    expect(screen.getByText("No checks ran")).toBeInTheDocument();
    expect(screen.getByText(/gone: the folder is missing/)).toBeInTheDocument();
    expect(await screen.findByText("Prepared, checks passed")).toBeInTheDocument();
  });

  it("says where the command line comes from and that gh is not signed in", async () => {
    renderScreen(<Updates />, { path: "/updates", mock });
    expect(await screen.findByText(/unmerged worktree/)).toBeInTheDocument();
    expect(screen.getByText("Not signed in: gh auth login")).toBeInTheDocument();
    expect(screen.getByText("Not run yet")).toBeInTheDocument();
  });

  it("says plainly when the command line is missing", async () => {
    const missing = { ...status, available: false, via: null, cli: null, checkout: null, reason: "component-updates is not in the shared-components checkout yet", fix: "Merge sc-updates/work in shared-components and pull the checkout." };
    renderScreen(<Updates />, {
      path: "/updates",
      mock: { ...mock, "updates.status": missing, "updates.plan": { available: false, reason: missing.reason, fix: missing.fix } },
    });
    expect((await screen.findAllByText("component-updates is not in the shared-components checkout yet")).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Merge sc-updates\/work/).length).toBeGreaterThan(0);
    // Automatic runs cannot be turned on without the command line; publishing is only a setting.
    expect(screen.getAllByRole("button", { name: "Turn on" })[0]).toBeDisabled();
  });

  it("asks before turning automatic runs on, and saves publishing through settings", async () => {
    const asked: { cmd: string; args: Record<string, unknown> }[] = [];
    renderScreen(<Updates />, {
      path: "/updates",
      mock: (cmd, args) => {
        asked.push({ cmd, args });
        if (cmd === "updates.auto") return { preview: { effect: "Installs a background job that every 30 minutes fetches", command: "write ~/Library/LaunchAgents/dev.macbolt.component-updates.plist", destructive: true } };
        if (cmd === "settings.save") return { preview: { effect: "Lets the automatic component update runs push", command: "write settings.json", destructive: true } };
        return (mock as Record<string, unknown>)[cmd] ?? {};
      },
    });
    const buttons = await screen.findAllByRole("button", { name: "Turn on" });
    await userEvent.click(buttons[0]);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Installs a background job/)).toBeInTheDocument();
    expect(asked.find((a) => a.cmd === "updates.auto")?.args).toEqual({ on: true });
    expect(asked.some((a) => a.cmd === "updates.auto" && a.args.confirm)).toBe(false);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(screen.getAllByRole("button", { name: "Turn on" })[1]);
    await screen.findByRole("dialog");
    expect(asked.find((a) => a.cmd === "settings.save")?.args).toEqual({ patch: { componentUpdatesPublish: true } });
  });

  it("shows a run with each check's output", async () => {
    const full: RunRow = { ...run, checks: [{ script: "test", command: ["npm", "run", "test"], exitCode: 0, passed: true, ms: 1200, output: "182 tests, 179 pass" }], install: { command: ["npm", "ci"], ran: true, passed: true, ms: 7300 } };
    renderScreen(<Updates />, { path: "/updates/runs/run-kit.json", mock: { "updates.run": full } });
    expect(await screen.findByText("182 tests, 179 pass")).toBeInTheDocument();
    expect(screen.getByText("npm run test")).toBeInTheDocument();
    expect(screen.getByText("npm ci")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Publish/ })).toBeInTheDocument();
  });

  it("says when a prepare ran no checks", async () => {
    renderScreen(<Updates />, { path: "/updates/runs/run-kit.json", mock: { "updates.run": { ...run, checks: [], checksRun: 0, checksLabel: "No checks ran" } } });
    expect((await screen.findAllByText("No checks ran")).length).toBe(2);
    expect(screen.getByText(/Only the project's required checks on GitHub/)).toBeInTheDocument();
  });

  it("leads every dataset row to a screen", () => {
    const [pending, runsSet] = datasets;
    expect(pending.detailTo?.(row({}) as never)).toBe("/updates");
    expect(pending.detailTo?.(row({ run: "a.json" }) as never)).toBe("/updates/runs/a.json");
    expect(runsSet.detailTo?.(run as never)).toBe("/updates/runs/run-kit.json");
    expect(pending.rows(plan)).toHaveLength(3);
    expect(runsSet.rows(runs)).toHaveLength(1);
  });
});
