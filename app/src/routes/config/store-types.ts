/**
 * The configuration store's answers (`configstore.*` in crates/bolt-core/src/domains/configstore.rs). The
 * store is MacBolt's own copy of the source tree, imported and checked; delivery still runs from the tree.
 */

/** `{available: false, reason, fix}` when the tree is not on this Mac; `exists: false` before the first import. */
export interface StoreUnavailable {
  available: boolean;
  exists?: boolean;
  reason?: string;
  fix?: string;
}

export interface StoreTree {
  path: string;
  branch: string | null;
  head: string | null;
  dirty: number | null;
}

export interface StoreUnmapped {
  location: string;
  count: number;
  reason: string;
}

export type ParityClass = "same" | "format" | "changed" | "missing" | "extra" | "withheld" | "text-moved";
export type ParityTotals = Partial<Record<ParityClass, number>>;

/** Where shared-components/rules was found: `via` is `setting`, `checkout`, `worktree` (unmerged) or `env`. */
export interface StoreRulesSource {
  available: boolean;
  via: string | null;
  path: string | null;
  viaNote?: string | null;
  reason?: string;
  fix?: string;
  /** Rules and areas the store holds (not given before the first import). */
  inStore?: number;
  areas?: number;
}

export interface StoreStatus extends StoreUnavailable {
  path: string;
  schemaVersion?: string | null;
  /**
   * `rules` (the default): rule text is shared-components/rules, kept in the store with its revisions. `tree`:
   * the old behaviour, the tree's rule files, of which the store keeps a hash; kept for parity during the switch.
   */
  ruleTextOwner?: string;
  tree: StoreTree | null;
  rules?: StoreRulesSource;
  lastImport?: { id: number; at: string; sourceHead: string | null; dirty: number } | null;
  counts?: Record<string, number>;
  flaggedCredentials?: number;
  withheld?: number;
  unmapped?: StoreUnmapped[];
  treeMoved?: boolean;
  parity?: { id: string; at: string; importId: number | null; clean: boolean; totals: { totals?: Record<string, ParityTotals> } | null } | null;
}

/** One row of a kind table: the shared columns, the kind's own, and its file. */
export interface StoreRow {
  id: number;
  scope: string;
  key: string;
  source_id?: number | null;
  pointer?: string | null;
  sha256?: string;
  ord?: number;
  imported_at?: string | null;
  updated_at?: string | null;
  deleted_at?: string | null;
  source: { origin: string; path: string } | null;
  [column: string]: unknown;
}

export interface StoreItems extends StoreUnavailable {
  kind?: string;
  total?: number;
  items: StoreRow[];
}

export interface StoreRevision {
  id: number;
  at: string;
  actor: string;
  importId: number | null;
  table: string;
  scope: string;
  key: string;
  op: string;
  reason: string | null;
}

/** One file a rule came from, as `rules.json` records it; `tree` is set for the source tree's own file. */
export interface RuleSourceRef {
  repo: string;
  path: string;
  sha256: string;
  tree?: "same" | "changed" | "missing" | null;
}

export interface StoreItem extends StoreUnavailable {
  kind: string;
  item: Omit<StoreRow, "source">;
  value: unknown;
  extra: unknown;
  source: { origin: string; path: string; sha256: string; withheld: boolean; kind: string; format: string } | null;
  revisions: StoreRevision[];
  /** For a rule: its `RULES.md` section (null when withheld) and the files it came from. */
  rule?: {
    body: string | null;
    sources: RuleSourceRef[];
    /** The section split as the editor shows it: the `Tier:` line and the text under it. */
    parts?: { tierLine: string | null; text: string } | null;
    overrides?: RuleOverrideView[];
    overriddenBy?: RuleOverriddenBy[];
    /** Set while the rule is edited in MacBolt and not yet in shared-components/rules as saved. */
    edited?: { at: string; actor: string } | null;
  };
}

/** One entry of a project rule's `overrides`, as `@shared-components/rules` gives it. */
export interface RuleOverride {
  rule: string;
  override: boolean;
  reason: string;
  setAt?: string | null;
}

export interface RuleRef {
  id: string;
  title: string;
  area: string;
  tier: string;
  rowId: number;
}

/** An override on a rule's screen: the rule it names, the projects where that rule stops applying, and its state. */
export interface RuleOverrideView extends RuleOverride {
  target: RuleRef | null;
  projects: string[];
  state: "active" | "off" | "missing" | "not-overridable";
}

export interface RuleOverriddenBy {
  rule: RuleRef;
  override: boolean;
  reason: string;
  setAt: string | null;
  projects: string[];
}

/** What a save or a related check sends. `body` is the text under the heading and the tier line. */
export interface RuleDraft {
  id: string;
  title: string;
  area: string;
  tier: string;
  projects?: string[];
  body: string;
  overrides?: RuleOverride[];
}

export type RuleRelation = "overlap" | "conflict" | "needs-override" | "duplicate" | "depends";

export interface RelatedItem extends RuleRef {
  relation: RuleRelation;
  reason: string;
  confidence: number;
  /** `llm`: the semantic check by the Claude Code CLI; `precheck`: the check that runs without a model. */
  from: "llm" | "precheck";
}

export type RelatedState = "ok" | "missing" | "signed-out" | "timeout" | "invalid" | "failed";

export interface RelatedAnswer {
  done?: boolean;
  ok?: boolean;
  message?: string;
  precheck: RelatedItem[];
  excluded: string[];
  sent?: number;
  /** The check as recorded for `configstore.rules.save`, which needs it for a changed rule. */
  checkId?: string;
  llm?: { state: RelatedState; message: string; items: RelatedItem[]; dropped: number; ms?: number };
}

export interface EffectiveRule extends RuleRef {
  via?: string;
  by?: { id: string; title: string; rowId: number; reason: string; setAt: string | null }[];
}

export interface EffectiveRules extends StoreUnavailable {
  projects: string[];
  project?: string;
  known?: boolean;
  effective?: EffectiveRule[];
  overridden?: EffectiveRule[];
  notes?: { rule: string; target: string; note: string }[];
}

/** The rules comparison: the store's text from shared-components/rules against the tree's rule files. */
export type RuleClass = "same" | "merged" | "changed" | "store-only" | "tree-only" | "withheld";

export interface RuleParityItem {
  id: string;
  area: string | null;
  tier: string | null;
  class: RuleClass;
  treePath: string;
  treeSha: string | null;
  detail: string;
  sources: RuleSourceRef[];
  retired?: boolean;
}

export interface RulesParity {
  available: boolean;
  reason?: string;
  owner?: string;
  clean: boolean;
  totals: Partial<Record<RuleClass, number>>;
  items: RuleParityItem[];
  moved?: { available: boolean; via?: string; files: number; moved: boolean };
}

export interface ParityDifference {
  mode: "frame" | "rows";
  scope: string;
  runtime: string | null;
  kind: string;
  path: string;
  pointer: string | null;
  class: ParityClass;
  detail: string;
}

export interface ParityReport extends StoreUnavailable {
  run: string | null;
  at?: string;
  importId?: number;
  clean?: boolean;
  treeMoved?: { moved: boolean; headChanged: boolean; dirtyChanged: boolean; files: number };
  totals?: Record<string, ParityTotals>;
  differences: ParityDifference[];
  rules?: RulesParity;
  note?: string | null;
}

export interface StoreDiff extends StoreUnavailable {
  run: string;
  mode: string;
  path: string;
  language: "markdown" | "json" | "text";
  tree: string | null;
  store: string | null;
  note: string | null;
  /** With `mode: "rules"`: the tree's rule file shown on the left. */
  treePath?: string;
}
