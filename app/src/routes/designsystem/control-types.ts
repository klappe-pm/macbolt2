/** JSON from the component picker (`component-control/1`), passed through by the core. */
export interface OptionSpec {
  type?: string;
  enum?: string[];
  default?: unknown;
  description?: string;
}

export interface SharedComponent {
  name: string;
  path: string;
  version: string;
  status: string;
  kind: string;
  summary: string;
  requires: string[];
  /** Whether the component's manifest was read: "ok" or "missing". A state, not a path. */
  manifest: string;
  provides: { packages?: string[]; env?: string[]; schemas?: string[]; files?: string[] };
  options: Record<string, OptionSpec>;
  /** Registered projects with it on, and their count. Added by the core from the register. */
  projects: number;
  usedBy: { name: string; project: string | null }[];
}

export interface RegisteredProject {
  name: string;
  /** As written in the register. */
  path: string;
  /** The full folder when it is on this Mac. */
  project: string | null;
  github: string | null;
  components: string[];
}

export interface ComponentControl {
  available: boolean;
  reason?: string;
  fix?: string;
  checkout: string | null;
  project: string | null;
  components: SharedComponent[];
  projects: RegisteredProject[];
  template?: { template: string; summary: string; on: string[]; offered: string[]; stack?: { frontend: string; backend: string } } | null;
}

export interface ProjectChoice {
  name: string;
  state: "on" | "off";
  requiredBy: string[];
  options: Record<string, unknown>;
  status: string;
  kind: string;
  version: string;
  summary: string;
  manifest: string;
}

export interface ControlProject {
  /** False when the name is not in the register: then `reason` and `fix` say so, and the rest is absent. */
  available?: boolean;
  reason?: string;
  fix?: string;
  project: string;
  stack: { frontend: string; backend: string };
  components: ProjectChoice[];
  unknown: string[];
  problems: unknown[];
  entry: RegisteredProject | null;
}

export interface ControlPlan {
  project: string;
  newProject: boolean;
  ok: boolean;
  before: string[];
  after: string[];
  added: { component: string; requiredBy: string[] }[];
  /** `option` is missing from checkouts older than the field, and "" when the refusal is not about one. */
  refused: { component: string; action: string; code: string; reason: string; option?: string }[];
  warnings: string[];
  file: string;
  changed: boolean;
  diff: string;
}
