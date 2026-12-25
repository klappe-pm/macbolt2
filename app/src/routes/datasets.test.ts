import { matchRoutes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { DATASETS, built } from "./registry";
import { SOURCE_SCREEN } from "./overview/datasets";
import { forProject } from "./projects/datasets";

/**
 * Count → list → row → record, with no dead end (E3), across every domain this file covers. The agents
 * and deps domains are checked in their own folders.
 */
const OTHERS = new Set(["agents", "deps"]);
// A project's own tables are not in the registry (they need an id), but their rows need a way on as well.
const covered = [...DATASETS.filter((d) => !OTHERS.has(d.domain)), ...forProject("/Users/me/code/shop")];

/** Datasets whose rows have no screen to lead to, and why. Anything else without `detailTo` fails. */
const NO_ROW_SCREEN: Record<string, string> = {
  "projects.scripts": "a script has no screen of its own; the project's Can run section (its list) is where it is run",
};

const isRoute = (to: string) => matchRoutes(built, to.split(/[?#]/)[0]) != null;

describe("datasets across the domains", () => {
  it("give every row a record or the nearest screen that shows it, except the few that have none", () => {
    const missing = covered.filter((d) => !d.detailTo && !(d.id in NO_ROW_SCREEN)).map((d) => d.id);
    expect(missing).toEqual([]);
    for (const id of Object.keys(NO_ROW_SCREEN)) expect(covered.some((d) => d.id === id), id).toBe(true);
  });

  it("name a list screen that exists", () => {
    for (const d of covered) expect(isRoute(d.listTo), `${d.id} → ${d.listTo}`).toBe(true);
  });

  it("have unique ids", () => {
    const ids = DATASETS.map((d) => d.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it("describe every dataset fully: a unique id, some fields, and a name field among them", () => {
    const all = [...DATASETS, ...forProject("/Users/me/code/shop")];
    const ids = all.map((d) => d.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect(all.filter((d) => d.fields.length === 0).map((d) => d.id)).toEqual([]);
    expect(all.filter((d) => !d.fields.some((f) => f.key === d.nameField)).map((d) => `${d.id}: ${d.nameField}`)).toEqual([]);
    expect(all.filter((d) => !d.listTo.startsWith("/")).map((d) => d.id)).toEqual([]);
  });

  it("mark the datasets that need a record's id, so the Add panel list leaves them out", () => {
    const needing = DATASETS.filter((d) => d.needs?.length).map((d) => d.id).sort();
    expect(needing).toEqual([
      "sessions.sessionAgents", "sessions.sessionFiles", "sessions.sessionPrompts", "sessions.sessionPullRequests",
      "sessions.sessionTimeline", "sessions.sessionTools", "sessions.setupFlags", "sessions.setupLoads",
    ]);
  });

  it("lead each overview source note to a screen that exists", () => {
    for (const [key, to] of Object.entries(SOURCE_SCREEN)) expect(isRoute(typeof to === "function" ? to() : to), key).toBe(true);
  });

  it("describe the list commands added in this round", () => {
    const by = (id: string) => DATASETS.find((d) => d.id === id);
    expect(by("views.workspaces")?.cmd).toBe("workspaces.list");
    expect(by("config.hookEvents")?.cmd).toBe("hooks.status");
    for (const id of ["usage.todayByModel", "usage.todayByProject", "usage.todaySessions", "usage.todayByHour"]) expect(by(id)?.cmd, id).toBe("usage.day");
  });
});
