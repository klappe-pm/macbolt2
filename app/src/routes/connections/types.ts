/** Shapes of what the connections commands answer. Field for field what the Rust core sends. */

/** A row's one next action, as the core describes it. */
export interface Suggest {
  label: string;
  kind: "nav" | "launch" | "change";
  to?: string;
  cmd?: string;
  args?: Record<string, unknown>;
  tone?: "primary" | "go" | "stop" | "plain";
  project?: string;
}

/** A tool that is missing or signed out: a state, not an error. */
export interface Off {
  available?: boolean;
  reason?: string;
  fix?: string;
  signIn?: Suggest;
}

export interface FieldFact {
  field: string;
  value: string | number;
  /** The command, file or table the value came from. */
  source: string;
  /** The button that acts on the value: opens an address, runs a command. */
  action?: Suggest;
}

export interface Account {
  id: string;
  name: string;
  kind: string;
  state: string;
  stateLabel: string;
  who: string | null;
  detail: string | null;
  checkedWith: string;
  usedBy: number | null;
  usedByLabel: string | null;
  suggested: Suggest | null;
  fields: FieldFact[];
}
export interface AccountList {
  accounts: Account[];
  checkedAt: string;
}
export interface AccountUser {
  project: string;
  projectName: string;
  how: string;
  source?: string;
}
export interface ChainStep {
  id: string;
  label: string;
  detail?: string;
  state?: string;
}
export interface AccountDetail {
  account: Account;
  projects: AccountUser[];
  overrides: AccountUser[];
  domains: DomainRow[];
  chain: ChainStep[];
  checkedAt: string;
}

export interface VercelProject {
  id: string;
  name: string;
  framework: string | null;
  state: string | null;
  stateLabel: string;
  site: string | null;
  deploymentId: string | null;
  /** The deployment serving production now (vercel.get only): the newest production deploy when it went live, else the newest ready one. */
  liveDeploymentId?: string | null;
  deploymentUrl: string | null;
  deployedAt: string | null;
  branch: string | null;
  commit: string | null;
  domains: string[];
  domainCount: number;
  aliases: string[];
  project: string | null;
  projectName: string | null;
  linkedDir: string | null;
  linkSource: string | null;
  gitProvider: string | null;
  gitRepo: string | null;
  productionBranch: string | null;
  rootDirectory: string | null;
  nodeVersion: string | null;
  envCount: number;
  teamId: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  suggested: Suggest;
}
export interface VercelUnlisted {
  id: string;
  name: string;
  project: string;
  projectName: string;
  linkedDir: string;
  linkSource: string;
}
export interface VercelList extends Off {
  user?: string | null;
  team?: string | null;
  projects: VercelProject[];
  unlisted: VercelUnlisted[];
  more?: boolean;
  readAt?: string;
  cachedAt?: string;
  readWith?: string;
}
export interface Deployment {
  id: string;
  /** The Vercel project it belongs to, and the local folder linked to that project. */
  projectId: string;
  project: string | null;
  projectName: string | null;
  url: string | null;
  state: string | null;
  stateLabel: string;
  target: string;
  createdAt: string | null;
  buildSeconds: number | null;
  branch: string | null;
  sha: string | null;
  commit: string | null;
  by: string | null;
  source: string | null;
  inspectorUrl: string | null;
  canRollBack: boolean | null;
}
export interface DeployDay {
  projectId: string;
  day: string;
  ready: number;
  failed: number;
  other: number;
}
export interface ProjectDomain {
  projectId: string;
  name: string;
  apex: string | null;
  verified: boolean | null;
  redirect: string | null;
  branch: string | null;
  addedAt: string | null;
}
export interface EnvName {
  projectId: string;
  key: string;
  production: boolean;
  preview: boolean;
  development: boolean;
  kind: string | null;
  branch: string | null;
  updatedAt: string | null;
}
export interface VercelDetail extends Off {
  id?: string;
  project?: VercelProject;
  deployments?: Deployment[];
  deploymentsCapped?: boolean;
  /** A later page of deployments failed, so the list ends early. */
  deploymentsBroken?: boolean;
  byDay?: DeployDay[];
  domains?: ProjectDomain[];
  env?: EnvName[];
  dashboard?: string | null;
  readAt?: string;
  cachedAt?: string;
  readWith?: string;
}

export interface SupabaseProject {
  ref: string;
  name: string | null;
  region: string | null;
  status: string | null;
  statusLabel: string;
  healthy: boolean;
  createdAt: string | null;
  postgres: string | null;
  org: string | null;
  viaVercel: boolean;
  apiUrl: string;
  dashboard: string;
  project: string | null;
  projectName: string | null;
  linkedDir: string | null;
  linkSource: string | null;
  localMigrations: number | null;
  suggested: Suggest;
}
export interface SupabaseLocal {
  dir: string;
  dirShown: string;
  project: string;
  projectName: string;
  localId: string | null;
  ref: string | null;
  migrations: number;
  source: string;
  suggested: Suggest;
}
export interface SupabaseList extends Off {
  projects: SupabaseProject[];
  local: SupabaseLocal[];
  readAt?: string;
  cachedAt?: string;
  readWith?: string;
}
/** The hosted project a sub-row belongs to, and the local folder linked to it. */
export interface OfSupabaseProject {
  projectRef: string;
  project: string | null;
  projectName: string | null;
}
export interface SupabaseBranch extends OfSupabaseProject {
  id: string;
  name: string | null;
  gitBranch: string | null;
  isDefault: boolean;
  persistent: boolean | null;
  status: string | null;
  health: string | null;
  ref: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}
export interface SupabaseFunction extends OfSupabaseProject {
  slug: string;
  name: string | null;
  status: string | null;
  version: number | null;
  verifyJwt: boolean | null;
  updatedAt: string | null;
  createdAt: string | null;
}
export interface Migration extends OfSupabaseProject {
  file: string;
  version: string | null;
  name: string;
  writtenAt: string | null;
  bytes: number;
  path: string;
}
export interface MigrationDay extends OfSupabaseProject {
  day: string;
  files: number;
}
export interface SupabaseDetail extends Off {
  ref?: string;
  /** False when the signed-in account does not list this ref (a branch of another project, another org). */
  found?: boolean;
  project?: SupabaseProject;
  branches?: SupabaseBranch[];
  branchesNote?: string | null;
  functions?: SupabaseFunction[];
  functionsNote?: string | null;
  migrations?: Migration[];
  migrationsByDay?: MigrationDay[];
  remoteMigrations?: { available: boolean; reason: string; fix: string };
  readAt?: string;
  cachedAt?: string;
  readWith?: string;
}

export interface KeyField {
  key: string;
  label: string;
  secret: boolean;
}
export interface Provider {
  id: string;
  name: string;
  usesKey: boolean;
  fields: KeyField[];
  state: string;
  stateLabel: string;
  ready: boolean;
  who: string | null;
  missing: string[];
  canEdit: boolean;
  whyNot: string | null;
  types: string[];
  docs: string;
  checkedWith: string;
  keptIn: string;
  domains: number | null;
  suggested: Suggest;
}
export interface ProviderList {
  providers: Provider[];
  checkedAt: string;
}
export interface DomainRow {
  domain: string;
  registrarId: string | null;
  registrar: string | null;
  dnsHostId: string | null;
  dnsHost: string | null;
  nameservers: string[];
  /** Where the name servers came from: a provider's API, or the dig command that asked the public DNS. */
  nameserversWith?: string | null;
  expires: string | null;
  daysLeft: number | null;
  autoRenew: boolean | null;
  renewSoon: boolean;
  status: string | null;
  state: string;
  sources: string[];
  zoneId: string | null;
  canReadRecords: boolean;
  canEdit: boolean;
  vercelProjects: { id: string; name: string }[];
  vercelProject: string | null;
  vercelProjectId: string | null;
  /** False when the list of Vercel projects could not be read, so "no project" is not known. */
  projectsRead?: boolean;
  project: string | null;
  projectName: string | null;
  /** The `.vercel/project.json` that ties the Vercel project to the local folder. */
  linkSource?: string | null;
  suggested: Suggest;
}
export interface DomainList {
  domains: DomainRow[];
  read: string[];
  notRead: { provider: string; name: string; reason: string; usesKey: boolean }[];
  errors: { provider: string; name: string; message: string }[];
  readAt?: string;
  cachedAt?: string;
}
export interface DnsRecord {
  /** The domain the record belongs to. */
  domain?: string;
  id: string;
  type: string;
  name: string;
  fqdn: string;
  value: string;
  ttl: number | null;
  priority: number | null;
  notes: string | null;
  editable: boolean;
}
export interface RecordList {
  domain: DomainRow;
  provider: { id: string; name: string; canEdit: boolean; whyNot: string | null; types: string[]; usesKey: boolean } | null;
  available: boolean;
  reason: string | null;
  fix: string | null;
  addKey: string | null;
  records: DnsRecord[];
  /** The request that listed the records at the DNS host, with every credential hidden. */
  recordsWith?: string | null;
  public: DnsRecord[];
  publicWith: string;
  /** The request that listed the registrar's domains, with every credential hidden. Missing when the registrar was not read. */
  registrarWith?: string | null;
  /** The command the Vercel projects came from. */
  projectsWith?: string;
  readAt: string;
}
