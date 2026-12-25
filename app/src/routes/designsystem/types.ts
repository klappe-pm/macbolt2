/** Shapes of what the `ds.*` commands answer. Kept in step with crates/bolt-core/src/domains/designsystem.rs. */

export interface Suggested {
  kind: "adopt" | "design" | "upgrade" | "sync" | "install" | "lint" | "open";
  label: string;
  version?: string;
}

export interface PartUsage {
  /** The part id, or the Material UI component when no shared part renders it. */
  name: string;
  part: string | null;
  declared: number;
  named: number;
  mui: number;
  imports: number;
  uses: number;
}

export interface ProjectRow {
  project: string;
  projectName: string;
  dsRoot: string;
  dsDir: string;
  state: "adopted" | "partial" | "none";
  adopted: boolean;
  candidate: boolean;
  /** True for the design system's own checkout. */
  isSystem?: boolean;
  version: string | null;
  installed: string | null;
  latest: string | null;
  behind: number | null;
  preset: string | null;
  lastSync: string | null;
  check: "current" | "stale" | "errors" | "unknown" | null;
  stale: boolean | null;
  staleFiles: string[];
  checkReason: string | null;
  lint: number | null;
  lintColors: number | null;
  lintCopy: number | null;
  parts: number | null;
  components: number | null;
  imports: number | null;
  filesScanned: number;
  suggested: Suggested | null;
  rank: number;
  partUsage?: PartUsage[];
}

export interface SystemInfo {
  available: boolean;
  repo: string;
  repoName: string;
  path: string;
  latest: string | null;
  versions: string[];
}

export interface Status {
  available: boolean;
  reason?: string | null;
  fix?: string | null;
  system: SystemInfo | null;
  latest: string | null;
  projects: ProjectRow[];
  counts: { projects: number; adopted: number; behind: number; stale: number };
  worktreesHidden: number;
  readAt: string;
  cached: boolean;
}

export interface CheckResult {
  available: boolean;
  reason?: string;
  fix?: string;
  state?: "current" | "stale" | "errors";
  ok?: boolean;
  stale?: string[];
  warnings?: string[];
  errors?: string[];
  output?: string;
  command?: string;
  cwd?: string;
}

export interface Finding {
  id: string;
  file: string;
  line: number;
  kind: string;
  text: string;
}

export interface LintResult {
  available: boolean;
  reason?: string;
  fix?: string;
  count?: number;
  colors?: number;
  copy?: number;
  summary?: string | null;
  command?: string;
  findings?: Finding[];
}

export interface ColorToken {
  name: string;
  value: string;
  roles: string[];
  role: string;
}
export interface RoleToken {
  role: string;
  light: string | null;
  dark: string | null;
  from: string | null;
}
export interface TypeToken {
  name: string;
  fontFamily: string | null;
  fontSize: string | null;
  fontWeight: string | null;
  lineHeight: string | null;
  letterSpacing: string | null;
}
export interface NamedToken {
  name: string;
  value: string;
}
export interface ComponentToken {
  name: string;
  material: string | null;
  variant: string | null;
  part: string | null;
  state: string | null;
  base: string | null;
  global: boolean;
  modifier: boolean;
  label: string | null;
  properties: number;
}
export interface Design {
  name: string | null;
  description: string | null;
  spacingUnit: string | null;
  colors: ColorToken[];
  roles: RoleToken[];
  typography: TypeToken[];
  spacing: NamedToken[];
  rounded: NamedToken[];
  components: ComponentToken[];
}

export interface DesignFile {
  kind: "source" | "config" | "spec" | "css" | "tailwind" | "copy";
  label: string;
  path: string;
  file: string;
  exists: boolean;
  modified: string | null;
  size: number | null;
  stale: boolean;
}

export interface Reference {
  file: string;
  section: string;
  spec: string;
  version: string | null;
}
export interface Vendored {
  version: string;
  file: string;
  path: string;
  size: number | null;
  modified: string | null;
  inUse: boolean;
}
export interface DayCount {
  day: string;
  commits: number;
  [key: string]: string | number;
}

export interface ProjectDetail extends ProjectRow {
  available: boolean;
  worktree: boolean;
  path: string;
  system: SystemInfo | null;
  configFile: string | null;
  designFile: string | null;
  designModified: string | null;
  otherRoots: string[];
  tool: string | null;
  references: Reference[];
  vendor: Vendored[];
  adopt?: { command: string; cwd: string } | null;
  design?: Design | null;
  diff?: CheckResult | null;
  checkResult?: CheckResult;
  lintResult?: LintResult;
  partsUsed?: PartUsage[];
  files?: DesignFile[];
  history?: DayCount[];
  upgradeTo?: string | null;
}

export interface PartRow {
  id: string;
  file: string;
  kind: "renderer" | "helper";
  materials: string[];
  renders: string;
  exports: string[];
  summary: string;
  usedBy: number;
  declared: number;
  uses: number;
  changed: string | null;
}
export interface Parts {
  available: boolean;
  reason?: string;
  fix?: string;
  system?: SystemInfo;
  parts: PartRow[];
}

export interface PartUser {
  project: string;
  projectName: string;
  version: string | null;
  declared: number;
  named: number;
  mui: number;
  imports: number;
  uses: number;
}
export interface PartDetail {
  available: boolean;
  reason?: string;
  fix?: string;
  id: string;
  file: string;
  path: string;
  repo: string;
  kind: "renderer" | "helper";
  summary: string;
  materials: string[];
  exports: string[];
  reads: string[];
  variants: string[];
  imports: string[];
  entry: string;
  source: string;
  size: number | null;
  modified: string | null;
  usage: PartUser[];
  commits: { hash: string; date: string; subject: string }[];
  history: DayCount[];
}

export interface Release {
  version: string;
  latest: boolean;
  file: string | null;
  path: string | null;
  size: number | null;
  date: string | null;
  dateFrom: string;
  breaking: boolean;
  sections: string | null;
  notes: string | null;
  projects: number;
  usedBy: { project: string; projectName: string }[];
}
export interface Releases {
  available: boolean;
  reason?: string;
  fix?: string;
  system?: SystemInfo;
  latest?: string | null;
  changelogFile?: string;
  releasesDir?: string;
  releases: Release[];
  commitsByDay: DayCount[];
}
