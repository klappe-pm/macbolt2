import { describe, expect, it } from "vitest";
import { byDay, pick } from "@/lib/datasets";
import { datasets, mergedByDay, repos } from "./datasets";

// Shaped like the Rust core's answers. Names are made up for the tests.
const repoList = {
  roots: ["~/code"],
  repos: [
    { id: "/code/alpha", name: "alpha", project: "/code/alpha", projectName: "alpha", path: "~/code/alpha", branch: "main", upstream: "origin/main", ahead: 0, behind: 2, changed: 0, lastCommitAt: "2026-12-20T10:00:00+01:00", lastCommitSubject: "feat: first" },
    { id: "/code/beta", name: "beta", project: "/code/beta", projectName: "beta", path: "~/code/beta", error: "This folder's .git could not be read" },
  ],
};

const pullList = {
  available: true,
  login: "someone",
  merged: [
    { id: "example-owner/alpha#9", repo: "example-owner/alpha", repoName: "alpha", number: 9, title: "Old work", state: "merged", draft: false, checks: { pass: 1, fail: 0, pending: 0, skipped: 0, total: 1, state: "pass" }, review: null, mergeable: null, mergeState: null, autoMerge: null, checkedOut: false, updatedAt: "2026-12-22T09:00:00Z", createdAt: "2026-12-21T09:00:00Z", mergedAt: "2026-12-22T09:00:00Z", branch: "feat/old", base: "main", additions: 1, deletions: 1, changedFiles: 1, comments: 0, author: "someone", url: "https://github.com/example-owner/alpha/pull/9", project: "/code/alpha", projectName: "alpha" },
  ],
  mergedByDay: [
    { day: "2026-12-21", merged: 0 },
    { day: "2026-12-22", merged: 1 },
  ],
  totals: { merged: 1 },
  errors: [],
};

describe("changes datasets", () => {
  it("has one id per dataset and a name field that is one of its fields", () => {
    const ids = datasets.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of datasets) {
      expect(d.id.startsWith("changes.")).toBe(true);
      expect(d.fields.map((f) => f.key)).toContain(d.nameField);
      expect(d.domain).toBe("changes");
      expect(d.listTo.startsWith("/")).toBe(true);
      if (d.projectField) expect(d.fields.map((f) => f.key)).toContain(d.projectField);
      if (d.dateField) expect(d.fields.map((f) => f.key)).toContain(d.dateField);
    }
  });

  it("pulls the rows out of answers shaped like the core's, and leads each row to its record", () => {
    const rows = repos.rows(repoList);
    expect(rows.map((r) => r.name)).toEqual(["alpha", "beta"]);
    expect(repos.detailTo!(rows[0])).toBe("/repos/%2Fcode%2Falpha");
    expect(repos.tone!(rows[0])).toBe("warn");
    expect(repos.tone!(rows[1])).toBe("stop");
    expect(pick(rows[0], repos.dateField!)).toBe("2026-12-20T10:00:00+01:00");

    const merged = datasets.find((d) => d.id === "changes.pulls.merged")!;
    const prs = merged.rows(pullList);
    expect(prs.length).toBe(1);
    expect(merged.detailTo!(prs[0])).toBe("/pulls/example-owner%2Falpha%239");
    expect(pick(prs[0], "checks.state")).toBe("pass");
    // The lists that were not asked for are not in the answer: no rows, no error.
    expect(datasets.find((d) => d.id === "changes.pulls.yours")!.rows(pullList)).toEqual([]);

    const days = mergedByDay.rows(pullList);
    expect(days.length).toBe(2);
    expect(mergedByDay.detailTo!(days[1])).toBe("/pulls/merged?day=2026-12-22");
  });

  it("answers nothing when the answer is not shaped like rows", () => {
    expect(repos.rows({})).toEqual([]);
    expect(repos.rows(null)).toEqual([]);
    expect(mergedByDay.rows({ available: false })).toEqual([]);
  });

  it("groups by day only on fields that hold a time, never a bare date", () => {
    // `byDay()` reads a bare "2026-12-22" as UTC midnight, the day before in the Americas; `mergedByDay` is per day already.
    expect(mergedByDay.dateField).toBeUndefined();
    for (const d of datasets.filter((d) => d.dateField)) {
      const field = d.fields.find((f) => f.key === d.dateField)!;
      expect(field.kind).toBe("date");
    }
    const grouped = byDay([{ mergedAt: "2026-12-22T09:00:00Z" }, { mergedAt: "2026-12-22T15:00:00Z" }], "mergedAt");
    expect(grouped.length).toBe(1);
  });
});
