// ds-lint-ignore-file: the colour values and words below are test data shaped like the core's JSON.
/** Sample answers shaped like the `ds.*` commands, shared by the screen tests and the dataset test. */
import type { ComponentControl, SharedComponent } from "./control-types";
import type { PartDetail, Parts, ProjectDetail, ProjectRow, Releases, Status } from "./types";

export const system = { available: true, repo: "/Users/me/p/design-system", repoName: "design-system", path: "~/p/design-system", latest: "0.1.12", versions: ["0.1.12", "0.1.11", "0.1.10"] };

export function row(over: Partial<ProjectRow>): ProjectRow {
  return {
    project: "/Users/me/p/shop", projectName: "shop", dsRoot: "~/p/shop", dsDir: ".", state: "adopted", adopted: true, candidate: false, isSystem: false,
    version: "0.1.12", installed: "0.1.12", latest: "0.1.12", behind: 0, preset: "intent", lastSync: "2026-12-01T19:18:00Z",
    check: "current", stale: false, staleFiles: [], checkReason: null, lint: 0, lintColors: 0, lintCopy: 0, parts: 2, components: 3,
    imports: 4, filesScanned: 20, suggested: { kind: "open", label: "Open" }, rank: 1,
    partUsage: [{ name: "button", part: "button", declared: 3, named: 1, mui: 2, imports: 0, uses: 3 }],
    ...over,
  };
}

export const behind = row({
  project: "/Users/me/p/portal", projectName: "portal", version: "0.1.10", installed: "0.1.10", behind: 2, rank: 0, lint: 3, lintColors: 2, lintCopy: 1,
  suggested: { kind: "upgrade", label: "Upgrade to 0.1.12", version: "0.1.12" },
});
export const stale = row({
  project: "/Users/me/p/watch", projectName: "watch", dsRoot: "~/p/watch/web", dsDir: "web", check: "stale", stale: true, staleFiles: ["design/ds.css"], rank: 0,
  suggested: { kind: "sync", label: "Sync" },
});
export const current = row({});
export const plain = row({
  project: "/Users/me/p/cli", projectName: "cli", state: "none", adopted: false, candidate: true, version: null, installed: null, behind: null, preset: null,
  lastSync: null, check: null, stale: null, lint: null, lintColors: null, lintCopy: null, parts: null, components: null, imports: null,
  suggested: { kind: "adopt", label: "Adopt" }, rank: 2, partUsage: [],
});

export const status: Status = {
  available: true, reason: null, fix: null, system, latest: "0.1.12", projects: [behind, stale, current, plain],
  counts: { projects: 4, adopted: 3, behind: 1, stale: 1 }, worktreesHidden: 2, readAt: "2026-12-24T10:00:00Z", cached: false,
};

export const parts: Parts = {
  available: true, system,
  parts: [
    { id: "button", file: "src/parts/button.tsx", kind: "renderer", materials: ["Button"], renders: "Button", exports: ["button", "ButtonPart"], summary: "Part renderer for Button", usedBy: 2, declared: 9, uses: 14, changed: "2026-11-18T08:16:26-08:00" },
    { id: "core", file: "src/parts/core.tsx", kind: "helper", materials: [], renders: "", exports: ["createPart"], summary: "What every Part shares", usedBy: 0, declared: 0, uses: 0, changed: null },
  ],
};

export const releases: Releases = {
  available: true, system, latest: "0.1.12", changelogFile: "~/p/design-system/CHANGELOG.md", releasesDir: "~/p/design-system/releases",
  releases: [
    { version: "0.1.12", latest: true, file: "releases/klappe-design-system-0.1.12.tgz", path: "~/p/design-system/releases/klappe-design-system-0.1.12.tgz", size: 423906, date: "2026-11-18T08:16:26-08:00", dateFrom: "git log CHANGELOG.md", breaking: false, sections: "Fixed", notes: "### Fixed\n\n- Checkboxes keep their contrast.", projects: 2, usedBy: [{ project: "/Users/me/p/shop", projectName: "shop" }] },
    { version: "0.1.11", latest: false, file: null, path: null, size: null, date: "2026-11-15T10:00:00Z", dateFrom: "git log CHANGELOG.md", breaking: true, sections: "Fixed, Added, Breaking", notes: "### Breaking\n\n- hub.config.json is no longer read.", projects: 0, usedBy: [] },
  ],
  commitsByDay: [{ day: "2026-11-15", commits: 3 }, { day: "2026-11-18", commits: 1 }],
};

export const noControl: ComponentControl = { available: false, reason: "component-control is not installed yet", fix: "The shared-components checkout has no component-control folder yet.", checkout: "~/p/shared-components", project: "/Users/me/p/shared-components", components: [], projects: [] };

export const component = (name: string, over: Partial<SharedComponent> = {}): SharedComponent => ({
  name, path: name, version: "0.1.0", status: "started", kind: "library", summary: `About ${name}`, requires: [], manifest: "ok", provides: {}, options: {}, projects: 0, usedBy: [], ...over,
});

export const control: ComponentControl = {
  available: true, checkout: "~/p/shared-components", project: "/Users/me/p/shared-components",
  components: [
    component("emails"),
    component("notifications", { status: "planned", requires: ["emails"] }),
    component("billing", { options: { mode: { enum: ["test", "live"] } }, projects: 1, usedBy: [{ name: "shop", project: "/Users/me/p/shop" }] }),
  ],
  projects: [{ name: "shop", path: "~/p/shop", project: "/Users/me/p/shop", github: "example/shop", components: ["billing"] }],
  template: { template: "default", summary: "The usual start", on: ["billing"], offered: ["emails", "notifications"] },
};

export const detail: ProjectDetail = {
  ...stale,
  lint: 2, lintColors: 1, lintCopy: 1,
  available: true, worktree: false, path: "~/p/watch", system, configFile: "~/p/watch/web/ds.config.json", designFile: "~/p/watch/DESIGN.md",
  designModified: "2026-12-20T10:00:00Z", otherRoots: [], tool: "~/p/watch/web/node_modules/.bin/ds",
  references: [{ file: "~/p/watch/web/package.json", section: "devDependencies", spec: "file:vendor/klappe-design-system-0.1.12.tgz", version: "0.1.12" }],
  vendor: [{ version: "0.1.12", file: "klappe-design-system-0.1.12.tgz", path: "~/p/watch/web/vendor/klappe-design-system-0.1.12.tgz", size: 423906, modified: "2026-12-01T19:18:00Z", inUse: true }],
  design: {
    name: "Watch", description: null, spacingUnit: "4px",
    colors: [{ name: "blue", value: "#1456f0", roles: ["primary"], role: "primary" }, { name: "paper", value: "#ffffff", roles: ["surface", "on-primary"], role: "surface, on-primary" }],
    roles: [{ role: "primary", light: "#1456f0", dark: "#6f9bff", from: "blue" }, { role: "surface", light: "#ffffff", dark: "#0d1420", from: "paper" }],
    typography: [{ name: "title-medium", fontFamily: null, fontSize: "1.0625rem", fontWeight: "800", lineHeight: null, letterSpacing: null }, { name: "code", fontFamily: "Menlo, monospace", fontSize: "0.75rem", fontWeight: null, lineHeight: null, letterSpacing: null }],
    spacing: [{ name: "small", value: "8px" }],
    rounded: [{ name: "medium", value: "6px" }],
    components: [
      { name: "button-primary", material: "Button", variant: "contained", part: "button", state: null, base: null, global: true, modifier: false, label: null, properties: 6 },
      { name: "tag", material: "Badge", variant: null, part: null, state: null, base: null, global: false, modifier: false, label: null, properties: 2 },
    ],
  },
  diff: { available: true, state: "stale", ok: false, stale: ["design/ds.css"], warnings: [], errors: [], output: "--- design/ds.css\n+++ design/ds.css\n-  --ds-role-primary: #1456f0;\n+  --ds-role-primary: #0f3fb0;", command: "node_modules/.bin/ds diff", cwd: "~/p/watch/web" },
  checkResult: { available: true, state: "stale", ok: false, stale: ["design/ds.css"], warnings: ["var(--x) was resolved from src/app.css"], errors: [], output: "stale: design/ds.css", command: "node_modules/.bin/ds check", cwd: "~/p/watch/web" },
  lintResult: {
    available: true, count: 2, colors: 1, copy: 1, summary: "2 findings (1 colors, 1 copy)", command: "node_modules/.bin/ds lint",
    findings: [
      { id: "src/app.css:7:0", file: "src/app.css", line: 7, kind: "color", text: "#7a5af8" },
      { id: "src/page.tsx:12:1", file: "src/page.tsx", line: 12, kind: "copy", text: "Close" },
    ],
  },
  partsUsed: [
    { name: "button", part: "button", declared: 1, named: 3, mui: 5, imports: 0, uses: 8 },
    { name: "Badge", part: null, declared: 1, named: 0, mui: 0, imports: 0, uses: 0 },
  ],
  files: [
    { kind: "source", label: "DESIGN.md (source)", path: "~/p/watch/DESIGN.md", file: "~/p/watch/DESIGN.md", exists: true, modified: "2026-12-20T10:00:00Z", size: 4000, stale: false },
    { kind: "spec", label: "Tokens as JSON", path: "~/p/watch/web/design/spec.json", file: "design/spec.json", exists: true, modified: "2026-12-01T19:18:00Z", size: 2944, stale: false },
    { kind: "css", label: "CSS variables", path: "~/p/watch/web/design/ds.css", file: "design/ds.css", exists: true, modified: "2026-12-01T19:18:00Z", size: 4326, stale: true },
  ],
  history: [{ day: "2026-12-01", commits: 2 }],
  upgradeTo: null,
};

export const part: PartDetail = {
  available: true, id: "button", file: "src/parts/button.tsx", path: "~/p/design-system/src/parts/button.tsx", repo: "/Users/me/p/design-system", kind: "renderer",
  summary: "Part renderer for Button", materials: ["Button"], exports: ["button", "ButtonPart"], reads: ["props", "label", "variant"], variants: ["contained", "outlined", "text"],
  imports: ["@mui/material/Button", "./core.js"], entry: "@klappe/design-system/parts/button", source: "export const button = {}\n", size: 714, modified: "2026-12-01T19:15:00Z",
  usage: [{ project: "/Users/me/p/shop", projectName: "shop", version: "0.1.12", declared: 9, named: 1, mui: 4, imports: 0, uses: 5 }],
  commits: [
    { hash: "76db299", date: "2026-11-18T08:16:26-08:00", subject: "feat(design): adopt intent as the shared visual preset" },
    { hash: "1a2b3c4", date: "2026-11-15T09:00:00-08:00", subject: "fix(button): keep the outline on focus" },
  ],
  history: [{ day: "2026-11-15", commits: 1 }, { day: "2026-11-18", commits: 1 }],
};
