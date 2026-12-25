/** The JSON the `usage.*` commands answer with. Field for field what `crates/bolt-core/src/domains/usage` writes. */

/** Token sums and estimated cost for any group of requests. */
export interface Sum {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  tokens: number;
  requests: number;
  sessions: number;
  /** US dollars at API prices. `null` when tokens were used and none of them has a price. */
  cost: number | null;
  /** 0 to 1: how much of the tokens a price was found for. */
  pricedShare: number;
  unpricedTokens: number;
  /** 0 to 1: this group's part of the tokens in view. */
  share: number;
  activeSeconds: number;
  /** Tokens used by sub-agents. */
  agentTokens: number;
  first: string | null;
  last: string | null;
  topModel: string | null;
  topProject: string | null;
  topProjectName: string | null;
  topProjectKnown: boolean;
}

/** Totals for a fixed stretch of days (today, this week, this month). */
export interface NowSum extends Sum {
  from: string;
  to: string;
}

export interface Totals extends Sum {
  activeDays: number;
  models: number;
  projects: number;
  firstDay: string | null;
  lastDay: string | null;
  busiestHour: string | null;
}

export interface DayRow extends Sum {
  day: string;
  weekday: string;
}

export interface ModelRow extends Sum {
  id: string;
  name: string;
  provider: string | null;
  runtime: string;
  priced: boolean;
  priceInput: number | null;
  priceOutput: number | null;
  priceCacheRead: number | null;
  priceModel: string | null;
  priceFile: string | null;
  priceVerified: string | null;
  /** True when the price is the provider's list price that ships with MacBolt. */
  pricePublished?: boolean;
  priceSource?: string | null;
  /** Prompts over this many tokens cost more. */
  priceLongOver?: number | null;
}

export interface ProjectRow extends Sum {
  project: string;
  projectName: string;
  known: boolean;
}

export interface RuntimeRow extends Sum {
  runtime: string;
  label: string;
}

export interface HourRow {
  hour: string;
  tokens: number;
  requests: number;
  sessions: number;
  cost: number | null;
}

export interface SessionRow extends Sum {
  id: string;
  runtime: string;
  runtimeLabel: string;
  project: string | null;
  projectName: string | null;
  known: boolean;
  models: number;
  /** What the session was about, when its transcript is indexed. */
  title?: string | null;
}

/** One model drawn as its own colour in a stacked chart. `key` is the field on day and hour rows. */
export interface SeriesDef {
  key: string;
  id: string | null;
  label: string;
}

export interface PriceRow {
  model: string;
  name: string;
  provider: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheReadAssumed: boolean;
  free: boolean;
  file: string;
  published?: boolean;
  longOver?: number | null;
  source: string;
  verified: string | null;
}

export interface Prices {
  available: boolean;
  reason: string | null;
  fix: string | null;
  source: string;
  files: string[];
  cacheWriteRule: string;
  basis: string;
  rows: PriceRow[];
}

export interface IndexInfo {
  path: string;
  bytes: number;
  builtAt: string;
  files: number;
  requests: number;
  duplicates: number;
  readNow: number;
  removedNow: number;
  tookMs: number;
  sources: { runtime: string; label: string; path: string; exists: boolean; files: number }[];
}

export interface Ledger {
  available: boolean;
  reason?: string;
  fix?: string;
  path: string;
  dispatches: number;
  events: number;
  allocations: number;
  duplicates: number;
  unrecorded: number;
  invalid: number;
  rows: { class: string; chargedTo: string | null; basis: string; resource: string; unit: string; value: number; events: number }[];
}

export type Scope =
  | { kind: "range"; days: number | null; from: string | null; to: string | null }
  | { kind: "day"; day: string; weekday: string; previous: string | null; next: string | null; isToday: boolean }
  | ({ kind: "model"; seen: boolean } & Pick<ModelRow, "id" | "name" | "provider" | "priced" | "priceInput" | "priceOutput" | "priceCacheRead" | "priceModel" | "priceFile" | "priceVerified" | "pricePublished" | "priceSource" | "priceLongOver">)
  | { kind: "project"; project: string; projectName: string; known: boolean; seen: boolean };

export interface Report<S extends Scope = Scope> {
  available: boolean;
  reason: string | null;
  fix: string | null;
  today: string;
  scope: S;
  totals: Totals;
  series: SeriesDef[];
  byDay: DayRow[];
  byModel: ModelRow[];
  byProject: ProjectRow[];
  byRuntime: RuntimeRow[];
  byHour: HourRow[];
  sessions: SessionRow[];
  sessionCount: number;
  prices: Prices;
  index: IndexInfo;
}

export interface Summary extends Report<Extract<Scope, { kind: "range" }>> {
  now: { today: NowSum; yesterday: NowSum; week: NowSum; month: NowSum };
  ledger: Ledger;
}

export type DayReport = Report<Extract<Scope, { kind: "day" }>>;
export type ModelReport = Report<Extract<Scope, { kind: "model" }>>;
export type ProjectReport = Report<Extract<Scope, { kind: "project" }>>;

/** What `usage.sessions` answers with. */
export interface SessionsReport {
  available: boolean;
  reason: string | null;
  fix: string | null;
  today: string;
  scope: Extract<Scope, { kind: "range" }>;
  totals: Totals;
  sessions: SessionRow[];
  sessionCount: number;
  prices: Prices;
  index: IndexInfo;
}
