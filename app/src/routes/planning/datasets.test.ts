import { describe, expect, it } from "vitest";
import { fieldValue, pick } from "@/lib/datasets";
import { datasets } from "./datasets";
import { calendar, comment, draw, issue, planList, task, todoList } from "./fixtures";

const byId = (id: string) => datasets.find((d) => d.id === id)!;
/** A typed sample row as the registry sees it. */
const row = (r: unknown) => r as Record<string, unknown>;

describe("planning datasets", () => {
  it("have unique ids in the planning domain and a name field among their fields", () => {
    const ids = datasets.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of datasets) {
      expect(d.id.startsWith("planning.")).toBe(true);
      expect(d.domain).toBe("planning");
      expect(d.fields.map((f) => f.key)).toContain(d.nameField);
      if (d.projectField) expect(d.fields.map((f) => f.key)).toContain(d.projectField);
      if (d.dateField) expect(d.fields.map((f) => f.key)).toContain(d.dateField);
      expect(d.about.length).toBeGreaterThan(20);
    }
  });

  it("pull their rows out of answers shaped like the core's", () => {
    const items = byId("planning.items").rows(planList);
    expect(items).toHaveLength(3);
    expect(items.map((i) => pick(i, "text"))).toContain("Draw the table");
    expect(byId("planning.files").rows(planList)).toHaveLength(2);
    expect(byId("planning.projects").rows(planList)).toHaveLength(1);
    expect(byId("planning.todos").rows(todoList)).toHaveLength(3);
    expect(byId("planning.codeNotListed").rows(todoList)).toHaveLength(0);
    expect(byId("planning.calendar").rows(calendar)).toHaveLength(3);
    expect(byId("planning.calendarSources").rows(calendar)).toHaveLength(5);
    expect(byId("planning.milestones").rows({ items: [], source: calendar.sources[3] })).toHaveLength(0);
    // An answer of the wrong shape gives no rows, not a crash.
    for (const d of datasets) expect(d.rows({})).toEqual([]);
  });

  it("names fields the rows really carry", () => {
    // To-dos are a union of three shapes, so a field only has to be on one of them.
    const checks: [string, unknown[]][] = [
      ["planning.items", [draw]],
      ["planning.files", [planList.files[0]]],
      ["planning.projects", [planList.projects[0]]],
      ["planning.todos", [task, comment, issue]],
      ["planning.calendar", [calendar.items[0]]],
      ["planning.calendarSources", [calendar.sources[0], calendar.sources[3]]],
    ];
    for (const [id, rows] of checks) {
      const d = byId(id);
      const missing = d.fields.filter((f) => !rows.some((r) => f.key in row(r))).map((f) => f.key);
      expect(missing, `${id} fields absent from every sample row`).toEqual([]);
      for (const r of rows) expect(fieldValue(r, d.fields.find((f) => f.key === d.nameField)!)).toBeTruthy();
    }
  });

  it("send every row somewhere", () => {
    const items = byId("planning.items");
    expect(items.detailTo!(row(draw))).toBe(`/plan/${encodeURIComponent(draw.id)}`);
    expect(byId("planning.todos").detailTo!(row(issue))).toBe(`/todos/${encodeURIComponent(issue.id)}`);
    expect(byId("planning.files").detailTo!(row(planList.files[0]))).toBe(`/plan?show=all&file=${encodeURIComponent(planList.files[0].path)}`);
    expect(byId("planning.projects").detailTo!(row(planList.projects[0]))).toBe(`/plan?project=${encodeURIComponent("/Users/me/p/demo")}`);
    expect(byId("planning.calendarSources").detailTo!(row(calendar.sources[2]))).toBe("/calendar?kind=job");
    // A calendar entry with no screen of its own goes to its project.
    const cal = byId("planning.calendar");
    expect(cal.detailTo!(row(calendar.items[1]))).toBe(calendar.items[1].to);
    expect(cal.detailTo!(row({ ...calendar.items[0], to: null }))).toBe(`/projects/${encodeURIComponent("/Users/me/p/demo")}`);
    expect(cal.detailTo!(row({ ...calendar.items[0], to: null, project: null }))).toBeUndefined();
  });

  it("tint only what the screens tint: blocked, late and unavailable", () => {
    const items = byId("planning.items");
    expect(items.tone!(row({ ...draw, status: "blocked" }))).toBe("stop");
    expect(items.tone!(row({ ...draw, due: "2000-01-01" }))).toBe("warn");
    expect(items.tone!(row(draw))).toBeUndefined();
    expect(byId("planning.calendarSources").tone!(row({ ...calendar.sources[3], available: false }))).toBe("warn");
    expect(byId("planning.calendar").tone!(row({ ...calendar.items[0], state: "overdue" }))).toBe("warn");
  });
});
