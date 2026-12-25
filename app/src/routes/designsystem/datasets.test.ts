import { describe, expect, it } from "vitest";
import { byDay, byValue, fieldValue, pick } from "@/lib/datasets";
import { datasets, partUsage, projects, releaseUsers, staleFiles } from "./datasets";
import { control, releases, status, parts as partsAnswer } from "./fixtures";

/** The sample answer each dataset's command gives in the fixtures. */
const answers: Record<string, unknown> = { "ds.status": status, "ds.parts": partsAnswer, "ds.releases": releases, "ds.componentControl": control };

describe("design system datasets", () => {
  it("have unique ids in the domain, and name, project and date fields that exist", () => {
    const ids = datasets.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of datasets) {
      expect(d.id.startsWith("designsystem.")).toBe(true);
      expect(d.domain).toBe("designsystem");
      const keys = d.fields.map((f) => f.key);
      expect(keys, d.id).toContain(d.nameField);
      if (d.projectField) expect(keys, d.id).toContain(d.projectField);
      if (d.dateField) expect(keys, d.id).toContain(d.dateField);
      expect(d.listTo.startsWith("/components")).toBe(true);
      expect(d.about.length).toBeGreaterThan(20);
    }
  });

  it("pull their rows from an answer shaped like the core's, with every field reachable and a record to go to", () => {
    for (const d of datasets) {
      const rows = d.rows(answers[d.cmd]);
      expect(rows.length, d.id).toBeGreaterThan(0);
      const keys = new Set(rows.map((r) => d.rowKey(r)));
      expect(keys.size, `${d.id} row keys`).toBe(rows.length);
      // The name is a real value on every row, and a field is a real path on at least one row.
      for (const r of rows) expect(fieldValue(r, d.fields.find((f) => f.key === d.nameField)!), d.id).not.toBeNull();
      for (const f of d.fields) expect(rows.some((r) => pick(r, f.key) !== undefined), `${d.id}.${f.key}`).toBe(true);
      for (const r of rows) expect(d.detailTo?.(r), d.id).toMatch(/^\/components/);
      if (d.tone) for (const r of rows) expect([undefined, "act", "go", "warn", "stop", "none"]).toContain(d.tone(r));
    }
  });

  it("derive the cross-project rows from the status and release answers", () => {
    const stale = staleFiles.rows(status);
    expect(stale).toEqual([{ project: "/Users/me/p/watch", projectName: "watch", file: "design/ds.css", dsRoot: "~/p/watch/web", lastSync: "2026-12-01T19:18:00Z" }]);
    expect(staleFiles.detailTo!(stale[0])).toBe(`/components/projects/${encodeURIComponent("/Users/me/p/watch")}`);
    const usage = partUsage.rows(status);
    expect(usage.map((u) => u.projectName)).toEqual(["portal", "watch", "shop"]);
    expect(usage[0]).toMatchObject({ name: "button", part: "button", uses: 3, version: "0.1.10" });
    expect(byValue(usage, partUsage.fields.find((f) => f.key === "name")!)[0]).toMatchObject({ value: "button" });
    const users = releaseUsers.rows(releases);
    expect(users).toEqual([{ version: "0.1.12", latest: true, date: "2026-11-18T08:16:26-08:00", project: "/Users/me/p/shop", projectName: "shop" }]);
  });

  it("group projects by day of their last sync and read the suggested action out of its object", () => {
    const rows = projects.rows(status);
    const days = byDay(rows, projects.dateField!);
    expect(days.map((d) => d.rows.length)).toEqual([3]);
    expect(fieldValue(rows[0], projects.fields.find((f) => f.key === "suggested.label")!)).toBe("Upgrade to 0.1.12");
    expect(projects.tone!(rows[0])).toBe("warn");
    expect(projects.tone!(rows[2])).toBeUndefined();
  });
});
