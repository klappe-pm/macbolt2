import type { Dataset, Field } from "@/lib/datasets";
import { rowsAt } from "@/lib/datasets";
import { CONTROL, controlComponentTo, controlProjectTo } from "./control-paths";
import { partTo, projectTo, releaseTo, rowTone } from "./shared";
import type { ComponentControl, RegisteredProject, SharedComponent } from "./control-types";
import type { PartRow, PartUsage, ProjectRow, Release, Releases, Status } from "./types";

/**
 * The design-system datasets: what `ds.status`, `ds.parts`, `ds.releases` and `ds.componentControl` answer,
 * described once so a view can show any of it as a panel.
 *
 * Only commands that take no id are datasets. `ds.get {id}`, `ds.part {id}`, `ds.controlProject {name}` and
 * `ds.commits {day}` need an argument a panel cannot supply, so their tables (lint findings, generated files,
 * references, vendored releases, tokens, one part's commits) stay on their record screens. The cross-project
 * forms of what they hold (stale files, part usage, projects per release) are derived here from the answers
 * that do span every project.
 */

const DOMAIN = "designsystem";
const LIST = "/components";

const num = (key: string, label: string, secondary = false): Field => ({ key, label, kind: "number", numeric: true, secondary });

/** A project's part usage with the project on each row, so it can be grouped by project or by part. */
interface PartUsageRow extends PartUsage {
  project: string;
  projectName: string;
  version: string | null;
}

/** One stale generated file of one project. */
interface StaleFileRow {
  project: string;
  projectName: string;
  file: string;
  dsRoot: string;
  lastSync: string | null;
}

/** One project on one release. */
interface ReleaseUserRow {
  version: string;
  latest: boolean;
  date: string | null;
  project: string;
  projectName: string;
}

const projectsOf = (answer: unknown): ProjectRow[] => rowsAt<ProjectRow>("projects")(answer as Status);
const releasesOf = (answer: unknown): Release[] => rowsAt<Release>("releases")(answer as Releases);

export const projects: Dataset<ProjectRow> = {
  id: `${DOMAIN}.projects`,
  domain: DOMAIN,
  title: "Projects and the design system",
  about: "A project, whether it uses the shared design system, the release it is on and how far it has drifted.",
  cmd: "ds.status",
  rows: projectsOf,
  rowKey: (p) => p.project,
  fields: [
    { key: "projectName", label: "Project", kind: "text" },
    { key: "suggested.label", label: "Suggested", kind: "text" },
    { key: "state", label: "Adopted", kind: "enum", groupable: true },
    { key: "version", label: "Version", kind: "text", mono: true, groupable: true },
    num("behind", "Behind"),
    { key: "check", label: "Generated files", kind: "enum", groupable: true },
    num("lint", "Lint"),
    num("parts", "Parts"),
    { key: "preset", label: "Preset", kind: "text", groupable: true },
    { key: "lastSync", label: "Last sync", kind: "date" },
    { key: "latest", label: "Latest", kind: "text", mono: true, secondary: true },
    { key: "installed", label: "Installed", kind: "text", mono: true, secondary: true },
    { key: "stale", label: "Stale", kind: "boolean", secondary: true },
    num("lintColors", "Hardcoded colours", true),
    num("lintCopy", "Hardcoded copy", true),
    num("components", "Components", true),
    num("imports", "Importing files", true),
    num("filesScanned", "Files read", true),
    { key: "dsDir", label: "Subfolder", kind: "path", mono: true, secondary: true },
    { key: "dsRoot", label: "Runs in", kind: "path", mono: true, secondary: true },
    { key: "project", label: "Folder", kind: "path", mono: true, secondary: true },
    { key: "checkReason", label: "Why not checked", kind: "text", secondary: true },
    { key: "candidate", label: "Could adopt", kind: "boolean", secondary: true },
    { key: "isSystem", label: "Is the source", kind: "boolean", secondary: true },
  ],
  nameField: "projectName",
  projectField: "project",
  dateField: "lastSync",
  tone: rowTone,
  detailTo: (p) => projectTo(p.project),
  listTo: LIST,
  slow: true,
};

export const staleFiles: Dataset<StaleFileRow> = {
  id: `${DOMAIN}.staleFiles`,
  domain: DOMAIN,
  title: "Stale generated design files",
  about: "A generated file that no longer matches its project's DESIGN.md, as ds check reports it. Sync rewrites it.",
  cmd: "ds.status",
  rows: (answer) => projectsOf(answer).flatMap((p) => p.staleFiles.map((file) => ({ project: p.project, projectName: p.projectName, file, dsRoot: p.dsRoot, lastSync: p.lastSync }))),
  rowKey: (r) => `${r.project}:${r.file}`,
  fields: [
    { key: "file", label: "File", kind: "path", mono: true },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    { key: "lastSync", label: "Last sync", kind: "date" },
    { key: "dsRoot", label: "Runs in", kind: "path", mono: true, secondary: true },
    { key: "project", label: "Folder", kind: "path", mono: true, secondary: true },
  ],
  nameField: "file",
  projectField: "project",
  dateField: "lastSync",
  tone: () => "warn",
  detailTo: (r) => projectTo(r.project),
  listTo: `${LIST}?show=stale`,
  slow: true,
};

export const partUsage: Dataset<PartUsageRow> = {
  id: `${DOMAIN}.partUsage`,
  domain: DOMAIN,
  title: "Part usage by project",
  about: "How often one project styles a shared part in DESIGN.md and uses it in source, by name, as a Material UI tag or by import.",
  cmd: "ds.status",
  rows: (answer) => projectsOf(answer).flatMap((p) => (p.partUsage ?? []).map((u) => ({ ...u, project: p.project, projectName: p.projectName, version: p.version }))),
  rowKey: (r) => `${r.project}:${r.name}`,
  fields: [
    { key: "name", label: "Part", kind: "text", groupable: true },
    { key: "projectName", label: "Project", kind: "text", groupable: true },
    num("uses", "Uses"),
    num("declared", "In DESIGN.md"),
    num("named", "By name"),
    num("mui", "As a tag"),
    num("imports", "Imported"),
    { key: "part", label: "Shared part", kind: "id", mono: true, secondary: true },
    { key: "version", label: "Version", kind: "text", mono: true, secondary: true },
    { key: "project", label: "Folder", kind: "path", mono: true, secondary: true },
  ],
  nameField: "name",
  projectField: "project",
  detailTo: (r) => (r.part ? partTo(r.part) : `${projectTo(r.project)}/components`),
  listTo: LIST,
  slow: true,
};

export const parts: Dataset<PartRow> = {
  id: `${DOMAIN}.parts`,
  domain: DOMAIN,
  title: "Shared parts",
  about: "A part of the design system: what Material UI component it renders, how many projects use it and when it last changed.",
  cmd: "ds.parts",
  rows: rowsAt<PartRow>("parts"),
  rowKey: (p) => p.id,
  fields: [
    { key: "id", label: "Part", kind: "id" },
    { key: "kind", label: "Kind", kind: "enum", groupable: true },
    { key: "renders", label: "Renders", kind: "text" },
    num("usedBy", "Used by"),
    num("uses", "Uses"),
    num("declared", "Declared"),
    { key: "changed", label: "Changed", kind: "date" },
    { key: "file", label: "File", kind: "path", mono: true, secondary: true },
    { key: "summary", label: "Summary", kind: "text", secondary: true },
    { key: "exports", label: "Exports", kind: "array", secondary: true },
  ],
  nameField: "id",
  dateField: "changed",
  detailTo: (p) => partTo(p.id),
  listTo: LIST,
  slow: true,
};

export const releases: Dataset<Release> = {
  id: `${DOMAIN}.releases`,
  domain: DOMAIN,
  title: "Design system releases",
  about: "A version of the design system: when it was released, what changed, whether it breaks anything and how many projects are on it.",
  cmd: "ds.releases",
  rows: releasesOf,
  rowKey: (r) => r.version,
  fields: [
    { key: "version", label: "Version", kind: "text", mono: true },
    { key: "latest", label: "Latest", kind: "boolean" },
    { key: "date", label: "Released", kind: "date" },
    num("projects", "Projects"),
    { key: "sections", label: "Changes", kind: "text" },
    { key: "breaking", label: "Breaking", kind: "boolean", groupable: true },
    { key: "file", label: "File", kind: "path", mono: true, secondary: true },
    { key: "size", label: "Size", kind: "bytes", numeric: true, secondary: true },
    { key: "dateFrom", label: "Date from", kind: "text", secondary: true },
  ],
  nameField: "version",
  dateField: "date",
  tone: (r) => (r.breaking ? "warn" : r.latest ? "go" : undefined),
  detailTo: (r) => releaseTo(r.version),
  listTo: `${LIST}/releases`,
  slow: true,
};

export const releaseUsers: Dataset<ReleaseUserRow> = {
  id: `${DOMAIN}.releaseUsers`,
  domain: DOMAIN,
  title: "Projects by release",
  about: "One project on one release of the design system, so releases can be compared by who is on them.",
  cmd: "ds.releases",
  rows: (answer) => releasesOf(answer).flatMap((r) => r.usedBy.map((u) => ({ version: r.version, latest: r.latest, date: r.date, project: u.project, projectName: u.projectName }))),
  rowKey: (r) => `${r.version}:${r.project}`,
  fields: [
    { key: "projectName", label: "Project", kind: "text" },
    { key: "version", label: "Version", kind: "text", mono: true, groupable: true },
    { key: "latest", label: "On the latest", kind: "boolean", groupable: true },
    { key: "date", label: "Released", kind: "date" },
    { key: "project", label: "Folder", kind: "path", mono: true, secondary: true },
  ],
  nameField: "projectName",
  projectField: "project",
  dateField: "date",
  tone: (r) => (r.latest ? undefined : "warn"),
  detailTo: (r) => projectTo(r.project),
  listTo: `${LIST}/releases`,
  slow: true,
};

export const commitsByDay: Dataset<{ day: string; commits: number }> = {
  id: `${DOMAIN}.commitsByDay`,
  domain: DOMAIN,
  title: "Work on the design system by day",
  about: "Commits to the design system checkout on one day, over the last 90 days. Days without a commit are listed with 0.",
  cmd: "ds.releases",
  rows: rowsAt("commitsByDay"),
  rowKey: (r) => r.day,
  fields: [
    { key: "day", label: "Day", kind: "date" },
    num("commits", "Commits"),
  ],
  nameField: "day",
  dateField: "day",
  detailTo: (r) => `${LIST}/releases?day=${r.day}`,
  listTo: `${LIST}/releases`,
  slow: true,
};

export const sharedComponents: Dataset<SharedComponent> = {
  id: `${DOMAIN}.sharedComponents`,
  domain: DOMAIN,
  title: "Shared components on offer",
  about: "A shared component in the shared-components checkout, how far along it is and how many registered projects have it on.",
  cmd: "ds.componentControl",
  rows: (answer) => rowsAt<SharedComponent>("components")(answer as ComponentControl),
  rowKey: (c) => c.name,
  fields: [
    { key: "name", label: "Component", kind: "id" },
    { key: "status", label: "Status", kind: "enum", groupable: true },
    num("projects", "Projects"),
    { key: "version", label: "Version", kind: "text", mono: true },
    { key: "kind", label: "Kind", kind: "text", groupable: true },
    { key: "requires", label: "Needs", kind: "array", secondary: true },
    { key: "manifest", label: "Manifest", kind: "enum", groupable: true, secondary: true },
    { key: "path", label: "Folder", kind: "path", mono: true, secondary: true },
    { key: "summary", label: "What it is", kind: "text", secondary: true },
  ],
  nameField: "name",
  tone: (c) => (c.status === "planned" ? "warn" : c.status === "started" ? "act" : undefined),
  detailTo: (c) => controlComponentTo(c.name),
  listTo: CONTROL,
};

export const registeredProjects: Dataset<RegisteredProject> = {
  id: `${DOMAIN}.registeredProjects`,
  domain: DOMAIN,
  title: "Projects in the shared-components register",
  about: "A project the register knows, its folder and GitHub repository, and the shared components it has switched on.",
  cmd: "ds.componentControl",
  rows: (answer) => rowsAt<RegisteredProject>("projects")(answer as ComponentControl),
  rowKey: (p) => p.name,
  fields: [
    { key: "name", label: "Project", kind: "id" },
    { key: "components", label: "On", kind: "array", numeric: true },
    { key: "github", label: "GitHub", kind: "text", mono: true },
    { key: "path", label: "Folder", kind: "path", mono: true },
    { key: "project", label: "Folder on this Mac", kind: "path", mono: true, secondary: true },
  ],
  nameField: "name",
  projectField: "project",
  detailTo: (p) => controlProjectTo(p.name),
  listTo: CONTROL,
};

export const datasets: Dataset[] = [projects, staleFiles, partUsage, parts, releases, releaseUsers, commitsByDay, sharedComponents, registeredProjects] as unknown as Dataset[];
