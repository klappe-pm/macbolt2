import { fmt } from "@/components/bolt";
import { rowsAt, type Dataset, type Field } from "@/lib/datasets";
import { deployTone } from "./vercel";
import { providerAccountTo, stateTone } from "./shared";
import type {
  Account, AccountUser, Deployment, DeployDay, DnsRecord, DomainRow, EnvName, Migration, MigrationDay, ProjectDomain, Provider, SupabaseBranch,
  SupabaseFunction, SupabaseLocal, SupabaseProject, VercelProject, VercelUnlisted,
} from "./types";

/**
 * The data the connections domain collects, as datasets a panel or a view can show.
 *
 * The list commands (`accounts.list`, `vercel.projects`, `supabase.projects`, `dns.providers`, `dns.domains`)
 * work on their own and are the registered `datasets`. The rest are the sub-tables of one record
 * (`accounts.get {id}`, `vercel.get {id}`, `supabase.get {ref}`, `dns.records {domain}`): they need the
 * record's id in their arguments, which the `Dataset` type cannot carry yet, so a panel built from `cmd`
 * and `args` alone would fail with "missing argument". They are kept as `recordDatasets`, described and
 * tested, until the type can say what they need. Every sub-row carries its parent's id (`projectId`,
 * `projectRef`, `domain`), so a row on its own still leads to its record. Field names are the JSON the
 * core sends (see `types.ts`).
 */

const domain = "connections";

/** A dataset over a typed row, as the registry's untyped list wants it. */
const def = <T>(d: Dataset<T>): Dataset => d as unknown as Dataset;

const projectFields: Field[] = [
  { key: "projectName", label: "Local project", kind: "text", groupable: true },
  { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
];

export const accounts = def<Account>({
  id: "connections.accounts",
  domain,
  title: "Accounts",
  about: "A sign-in this Mac holds: a tool's account, the git identity, an SSH key or a stored DNS provider key, and whether it still works.",
  cmd: "accounts.list",
  rows: rowsAt("accounts"),
  rowKey: (a) => a.id,
  fields: [
    { key: "name", label: "Account", kind: "text" },
    { key: "suggested.label", label: "Suggested", kind: "text", secondary: true },
    { key: "stateLabel", label: "State", kind: "enum", groupable: true },
    { key: "state", label: "State code", kind: "enum", groupable: true, mono: true, secondary: true },
    { key: "who", label: "Who", kind: "text" },
    { key: "usedBy", label: "Used by", kind: "number", numeric: true },
    { key: "kind", label: "Kind", kind: "enum", groupable: true },
    { key: "detail", label: "Detail", kind: "text", secondary: true },
    { key: "checkedWith", label: "Checked with", kind: "text", mono: true, secondary: true },
    { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "name",
  tone: (a) => stateTone(a.state),
  detailTo: (a) => `/accounts/${fmt.enc(a.id)}`,
  listTo: "/accounts",
  slow: true,
});

export const accountProjects = def<AccountUser>({
  id: "connections.accountProjects",
  domain,
  title: "Projects that use an account",
  about: "A project on this Mac that uses one account, and the file or remote that shows it does. Needs the account's id.",
  cmd: "accounts.get",
  rows: rowsAt("projects"),
  rowKey: (u) => `${u.project}:${u.how}`,
  fields: [...projectFields, { key: "how", label: "How it is used", kind: "text", mono: true }],
  nameField: "projectName",
  projectField: "project",
  detailTo: (u) => `/projects/${fmt.enc(u.project)}`,
  listTo: "/accounts",
});

export const gitOverrides = def<AccountUser>({
  id: "connections.gitOverrides",
  domain,
  title: "Projects with their own git email",
  about: "A project whose own .git/config sets a different commit email from the global git identity.",
  cmd: "accounts.get",
  args: { id: "git" },
  rows: rowsAt("overrides"),
  rowKey: (u) => u.project,
  fields: [...projectFields, { key: "how", label: "Commits as", kind: "text" }, { key: "source", label: "Set in", kind: "path", mono: true }],
  nameField: "projectName",
  projectField: "project",
  detailTo: (u) => `/projects/${fmt.enc(u.project)}`,
  listTo: `/accounts/git`,
});

export const vercelProjects = def<VercelProject>({
  id: "connections.vercelProjects",
  domain,
  title: "Vercel projects",
  about: "A project on Vercel: the state of its production deployment, its site, and the local folder it deploys from.",
  cmd: "vercel.projects",
  rows: rowsAt("projects"),
  rowKey: (p) => p.id,
  fields: [
    { key: "name", label: "Project", kind: "text" },
    { key: "suggested.label", label: "Suggested", kind: "text", secondary: true },
    { key: "stateLabel", label: "State", kind: "enum", groupable: true },
    { key: "state", label: "State code", kind: "enum", groupable: true, mono: true, secondary: true },
    { key: "deployedAt", label: "Deployed", kind: "date" },
    { key: "site", label: "Production", kind: "url", mono: true },
    ...projectFields,
    { key: "domainCount", label: "Own domains", kind: "number", numeric: true },
    { key: "branch", label: "Branch", kind: "text", mono: true },
    { key: "commit", label: "Last commit", kind: "text" },
    { key: "framework", label: "Framework", kind: "text", groupable: true },
    { key: "nodeVersion", label: "Node", kind: "text", secondary: true },
    { key: "gitProvider", label: "Git provider", kind: "enum", groupable: true, secondary: true },
    { key: "gitRepo", label: "Repository", kind: "text", mono: true, secondary: true },
    { key: "productionBranch", label: "Production branch", kind: "text", mono: true, secondary: true },
    { key: "rootDirectory", label: "Root folder", kind: "path", mono: true, secondary: true },
    { key: "envCount", label: "Env vars", kind: "number", numeric: true, secondary: true },
    { key: "linkedDir", label: "Linked folder", kind: "path", mono: true, secondary: true },
    { key: "linkSource", label: "Link file", kind: "path", mono: true, secondary: true },
    { key: "createdAt", label: "Created", kind: "date", secondary: true },
    { key: "id", label: "Project id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "name",
  projectField: "project",
  dateField: "deployedAt",
  tone: (p) => (p.state ? (deployTone(p.state) === "none" ? undefined : deployTone(p.state)) : undefined),
  detailTo: (p) => `/vercel/${fmt.enc(p.id)}`,
  listTo: "/vercel",
  slow: true,
});

export const vercelUnlisted = def<VercelUnlisted>({
  id: "connections.vercelUnlisted",
  domain,
  title: "Vercel link files with no listed project",
  about: "A folder whose .vercel/project.json names a Vercel project the signed-in account did not list: another team, or a deleted project.",
  cmd: "vercel.projects",
  rows: rowsAt("unlisted"),
  rowKey: (u) => u.linkedDir,
  fields: [
    { key: "name", label: "Vercel project", kind: "text" },
    ...projectFields,
    { key: "linkedDir", label: "Linked folder", kind: "path", mono: true },
    { key: "linkSource", label: "Link file", kind: "path", mono: true },
    { key: "id", label: "Project id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "name",
  projectField: "project",
  tone: () => "warn",
  detailTo: (u) => `/projects/${fmt.enc(u.project)}`,
  listTo: "/vercel",
  slow: true,
});

const ofVercel: Field[] = [{ key: "projectId", label: "Vercel project id", kind: "id", mono: true, secondary: true }];

export const vercelDeployments = def<Deployment>({
  id: "connections.vercelDeployments",
  domain,
  title: "Vercel deployments",
  about: "One deployment of a Vercel project: its state, target, branch, commit and build time. Needs the project's id; the newest 300.",
  cmd: "vercel.get",
  rows: rowsAt("deployments"),
  rowKey: (d) => d.id,
  fields: [
    { key: "url", label: "Deployment", kind: "url", mono: true },
    { key: "stateLabel", label: "State", kind: "enum", groupable: true },
    { key: "state", label: "State code", kind: "enum", groupable: true, mono: true, secondary: true },
    { key: "target", label: "For", kind: "enum", groupable: true },
    { key: "createdAt", label: "Created", kind: "date" },
    { key: "buildSeconds", label: "Took", kind: "duration", numeric: true },
    { key: "branch", label: "Branch", kind: "text", mono: true, groupable: true },
    { key: "commit", label: "Commit", kind: "text" },
    { key: "sha", label: "SHA", kind: "text", mono: true, secondary: true },
    { key: "by", label: "By", kind: "text", groupable: true },
    { key: "source", label: "From", kind: "enum", groupable: true, secondary: true },
    { key: "canRollBack", label: "Can roll back", kind: "boolean", secondary: true },
    ...projectFields,
    ...ofVercel,
    { key: "id", label: "Deployment id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "url",
  projectField: "project",
  dateField: "createdAt",
  tone: (d) => (deployTone(d.state) === "none" ? undefined : deployTone(d.state)),
  detailTo: (d) => `/vercel/${fmt.enc(d.projectId)}/${fmt.enc(d.id)}`,
  listTo: "/vercel",
  slow: true,
});

export const vercelDeploysByDay = def<DeployDay>({
  id: "connections.vercelDeploysByDay",
  domain,
  title: "Vercel deploys by day",
  about: "Deployments of one Vercel project on one day in the last 30, split into ready, failed and other. Needs the project's id.",
  cmd: "vercel.get",
  rows: rowsAt("byDay"),
  rowKey: (d) => d.day,
  fields: [
    { key: "day", label: "Day", kind: "date" },
    { key: "ready", label: "Ready", kind: "number", numeric: true },
    { key: "failed", label: "Failed", kind: "number", numeric: true },
    { key: "other", label: "Cancelled or building", kind: "number", numeric: true },
    ...ofVercel,
  ],
  nameField: "day",
  dateField: "day",
  tone: (d) => (d.failed > 0 ? "stop" : undefined),
  detailTo: (d) => `/vercel/${fmt.enc(d.projectId)}?day=${d.day}`,
  listTo: "/vercel",
  slow: true,
});

export const vercelDomains = def<ProjectDomain>({
  id: "connections.vercelDomains",
  domain,
  title: "Domains on a Vercel project",
  about: "A domain served by one Vercel project, with whether it is verified and where it redirects. Needs the project's id.",
  cmd: "vercel.get",
  rows: rowsAt("domains"),
  rowKey: (d) => d.name,
  fields: [
    { key: "name", label: "Domain", kind: "text" },
    { key: "apex", label: "Apex", kind: "text", groupable: true },
    { key: "verified", label: "Verified", kind: "boolean", groupable: true },
    { key: "redirect", label: "Redirects to", kind: "text", mono: true },
    { key: "branch", label: "Branch", kind: "text", mono: true },
    { key: "addedAt", label: "Added", kind: "date" },
    ...ofVercel,
  ],
  nameField: "name",
  dateField: "addedAt",
  tone: (d) => (d.verified === false ? "warn" : undefined),
  detailTo: (d) => (d.apex && d.apex !== "vercel.app" ? `/dns/${fmt.enc(d.apex)}` : `/vercel/${fmt.enc(d.projectId)}#domains`),
  listTo: "/vercel",
  slow: true,
});

export const vercelEnv = def<EnvName>({
  id: "connections.vercelEnv",
  domain,
  title: "Vercel environment variable names",
  about: "The name of one environment variable on a Vercel project and where it applies. Names only: MacBolt never reads the values. Needs the project's id.",
  cmd: "vercel.get",
  rows: rowsAt("env"),
  rowKey: (e) => `${e.key}:${e.production}${e.preview}${e.development}:${e.branch ?? ""}`,
  fields: [
    { key: "key", label: "Name", kind: "text", mono: true },
    { key: "production", label: "Production", kind: "boolean", groupable: true },
    { key: "preview", label: "Preview", kind: "boolean", groupable: true },
    { key: "development", label: "Development", kind: "boolean", groupable: true },
    { key: "kind", label: "Kind", kind: "enum", groupable: true },
    { key: "branch", label: "Branch", kind: "text", mono: true },
    { key: "updatedAt", label: "Changed", kind: "date" },
    ...ofVercel,
  ],
  nameField: "key",
  dateField: "updatedAt",
  detailTo: (e) => `/vercel/${fmt.enc(e.projectId)}#env`,
  listTo: "/vercel",
  slow: true,
});

export const supabaseProjects = def<SupabaseProject>({
  id: "connections.supabaseProjects",
  domain,
  title: "Supabase projects",
  about: "A hosted Supabase project: its health, region and Postgres version, and the local folder that names it.",
  cmd: "supabase.projects",
  rows: rowsAt("projects"),
  rowKey: (p) => p.ref,
  fields: [
    { key: "name", label: "Project", kind: "text" },
    { key: "suggested.label", label: "Suggested", kind: "text", secondary: true },
    { key: "statusLabel", label: "State", kind: "enum", groupable: true },
    { key: "healthy", label: "Healthy", kind: "boolean", groupable: true, secondary: true },
    { key: "ref", label: "Ref", kind: "id", mono: true },
    { key: "region", label: "Region", kind: "text", groupable: true },
    ...projectFields,
    { key: "localMigrations", label: "Migrations", kind: "number", numeric: true },
    { key: "postgres", label: "Postgres", kind: "text", mono: true, groupable: true },
    { key: "createdAt", label: "Created", kind: "date" },
    { key: "viaVercel", label: "Billed through Vercel", kind: "boolean", groupable: true, secondary: true },
    { key: "org", label: "Organisation", kind: "text", mono: true, secondary: true },
    { key: "apiUrl", label: "API address", kind: "url", mono: true, secondary: true },
    { key: "linkedDir", label: "Found in", kind: "path", mono: true, secondary: true },
    { key: "linkSource", label: "Named in", kind: "path", mono: true, secondary: true },
  ],
  nameField: "name",
  projectField: "project",
  dateField: "createdAt",
  tone: (p) => (p.healthy ? undefined : "warn"),
  detailTo: (p) => `/supabase/${fmt.enc(p.ref)}`,
  listTo: "/supabase",
  slow: true,
});

export const supabaseLocal = def<SupabaseLocal>({
  id: "connections.supabaseLocal",
  domain,
  title: "Local Supabase folders with no hosted project",
  about: "A supabase/ folder on this Mac that is not linked to any hosted project the account lists, with its migration count.",
  cmd: "supabase.projects",
  rows: rowsAt("local"),
  rowKey: (l) => l.dir,
  fields: [
    { key: "dirShown", label: "Folder", kind: "path", mono: true },
    { key: "suggested.label", label: "Suggested", kind: "text", secondary: true },
    ...projectFields,
    { key: "localId", label: "Local name", kind: "text" },
    { key: "migrations", label: "Migrations", kind: "number", numeric: true },
    { key: "source", label: "Config file", kind: "path", mono: true },
    { key: "ref", label: "Ref", kind: "id", mono: true, secondary: true },
    { key: "dir", label: "Folder path", kind: "path", mono: true, secondary: true },
  ],
  nameField: "dirShown",
  projectField: "project",
  detailTo: (l) => `/projects/${fmt.enc(l.project)}`,
  listTo: "/supabase",
  slow: true,
});

const ofSupabase: Field[] = [...projectFields, { key: "projectRef", label: "Project ref", kind: "id", mono: true, secondary: true }];

export const supabaseBranches = def<SupabaseBranch>({
  id: "connections.supabaseBranches",
  domain,
  title: "Supabase branches",
  about: "A database branch of one Supabase project, with its git branch and health. Needs the project's ref.",
  cmd: "supabase.get",
  rows: rowsAt("branches"),
  rowKey: (b) => b.id,
  fields: [
    { key: "name", label: "Branch", kind: "text" },
    { key: "isDefault", label: "Main", kind: "boolean", groupable: true },
    { key: "gitBranch", label: "Git branch", kind: "text", mono: true },
    { key: "health", label: "State", kind: "enum", groupable: true },
    { key: "status", label: "Last step", kind: "enum", groupable: true, mono: true, secondary: true },
    { key: "persistent", label: "Kept", kind: "boolean", secondary: true },
    { key: "ref", label: "Branch ref", kind: "id", mono: true },
    { key: "updatedAt", label: "Changed", kind: "date" },
    { key: "createdAt", label: "Created", kind: "date", secondary: true },
    ...ofSupabase,
  ],
  nameField: "name",
  projectField: "project",
  dateField: "updatedAt",
  tone: (b) => (b.health && b.health !== "Healthy" ? "warn" : undefined),
  detailTo: (b) => `/supabase/${fmt.enc(b.projectRef)}#branches`,
  listTo: "/supabase",
  slow: true,
});

export const supabaseFunctions = def<SupabaseFunction>({
  id: "connections.supabaseFunctions",
  domain,
  title: "Supabase edge functions",
  about: "An edge function deployed on one Supabase project, its version and whether it needs a sign-in. Needs the project's ref.",
  cmd: "supabase.get",
  rows: rowsAt("functions"),
  rowKey: (f) => f.slug,
  fields: [
    { key: "slug", label: "Function", kind: "id", mono: true },
    { key: "status", label: "State", kind: "enum", groupable: true },
    { key: "version", label: "Version", kind: "number", numeric: true },
    { key: "verifyJwt", label: "Needs sign-in", kind: "boolean", groupable: true },
    { key: "updatedAt", label: "Changed", kind: "date" },
    { key: "createdAt", label: "Created", kind: "date", secondary: true },
    ...ofSupabase,
  ],
  nameField: "slug",
  projectField: "project",
  dateField: "updatedAt",
  detailTo: (f) => `/supabase/${fmt.enc(f.projectRef)}#functions`,
  listTo: "/supabase",
  slow: true,
});

export const supabaseMigrations = def<Migration>({
  id: "connections.supabaseMigrations",
  domain,
  title: "Supabase migration files",
  about: "A migration file on this Mac for one Supabase project, with when it was written and its size. Needs the project's ref.",
  cmd: "supabase.get",
  rows: rowsAt("migrations"),
  rowKey: (m) => m.path,
  fields: [
    { key: "name", label: "Migration", kind: "text" },
    { key: "writtenAt", label: "Written", kind: "date" },
    { key: "version", label: "Version", kind: "text", mono: true },
    { key: "bytes", label: "Size", kind: "bytes", numeric: true },
    { key: "path", label: "File", kind: "path", mono: true },
    { key: "file", label: "File name", kind: "text", mono: true, secondary: true },
    ...ofSupabase,
  ],
  nameField: "name",
  projectField: "project",
  dateField: "writtenAt",
  detailTo: (m) => `/supabase/${fmt.enc(m.projectRef)}?file=${fmt.enc(m.file)}`,
  listTo: "/supabase",
  slow: true,
});

export const supabaseMigrationsByDay = def<MigrationDay>({
  id: "connections.supabaseMigrationsByDay",
  domain,
  title: "Supabase migrations written by day",
  about: "How many migration files of one Supabase project were written on one day. Needs the project's ref.",
  cmd: "supabase.get",
  rows: rowsAt("migrationsByDay"),
  rowKey: (d) => d.day,
  fields: [
    { key: "day", label: "Day", kind: "date" },
    { key: "files", label: "Files", kind: "number", numeric: true },
    ...ofSupabase,
  ],
  nameField: "day",
  projectField: "project",
  dateField: "day",
  detailTo: (d) => `/supabase/${fmt.enc(d.projectRef)}?day=${d.day}`,
  listTo: "/supabase",
  slow: true,
});

export const dnsProviders = def<Provider>({
  id: "connections.dnsProviders",
  domain,
  title: "DNS providers",
  about: "A registrar or DNS host MacBolt can read: whether its key is stored or its CLI signed in, and how many domains the last read placed there.",
  cmd: "dns.providers",
  rows: rowsAt("providers"),
  rowKey: (p) => p.id,
  fields: [
    { key: "name", label: "Provider", kind: "text" },
    { key: "suggested.label", label: "Suggested", kind: "text", secondary: true },
    { key: "stateLabel", label: "State", kind: "enum", groupable: true },
    { key: "state", label: "State code", kind: "enum", groupable: true, mono: true, secondary: true },
    { key: "ready", label: "Ready", kind: "boolean", groupable: true, secondary: true },
    { key: "who", label: "Who", kind: "text" },
    { key: "domains", label: "Domains", kind: "number", numeric: true },
    { key: "canEdit", label: "Can change records", kind: "boolean", groupable: true },
    { key: "usesKey", label: "Uses a key", kind: "boolean", groupable: true, secondary: true },
    { key: "keptIn", label: "Kept in", kind: "text", secondary: true },
    { key: "checkedWith", label: "Checked with", kind: "text", mono: true, secondary: true },
    { key: "docs", label: "Key guide", kind: "url", mono: true, secondary: true },
    { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "name",
  tone: (p) => stateTone(p.state),
  detailTo: (p) => providerAccountTo(p.id),
  listTo: "/dns",
});

export const domains = def<DomainRow>({
  id: "connections.domains",
  domain,
  title: "Domains",
  about: "A domain across your registrars: where it is registered, where its DNS lives, when it renews, and the Vercel and local project it serves.",
  cmd: "dns.domains",
  rows: rowsAt("domains"),
  rowKey: (d) => d.domain,
  fields: [
    { key: "domain", label: "Domain", kind: "text" },
    { key: "suggested.label", label: "Suggested", kind: "text", secondary: true },
    { key: "registrar", label: "Registrar", kind: "text", groupable: true },
    { key: "dnsHost", label: "DNS at", kind: "text", groupable: true },
    { key: "expires", label: "Renews", kind: "date" },
    { key: "daysLeft", label: "Days left", kind: "number", numeric: true },
    { key: "autoRenew", label: "Auto-renew", kind: "boolean", groupable: true },
    { key: "state", label: "State", kind: "enum", groupable: true },
    { key: "renewSoon", label: "Renews within 30 days", kind: "boolean", groupable: true, secondary: true },
    { key: "vercelProject", label: "Vercel project", kind: "text", groupable: true },
    ...projectFields,
    { key: "canReadRecords", label: "Records readable", kind: "boolean", secondary: true },
    { key: "canEdit", label: "Records editable", kind: "boolean", secondary: true },
    { key: "status", label: "Provider status", kind: "text", secondary: true },
    { key: "sources", label: "Reported by", kind: "array", secondary: true },
    { key: "nameservers", label: "Name servers", kind: "array", mono: true, secondary: true },
    { key: "registrarId", label: "Registrar id", kind: "id", mono: true, secondary: true },
    { key: "dnsHostId", label: "DNS host id", kind: "id", mono: true, secondary: true },
    { key: "vercelProjectId", label: "Vercel project id", kind: "id", mono: true, secondary: true },
  ],
  nameField: "domain",
  projectField: "project",
  dateField: "expires",
  tone: (d) => (d.renewSoon ? "warn" : undefined),
  detailTo: (d) => `/dns/${fmt.enc(d.domain)}`,
  listTo: "/dns",
  slow: true,
});

const recordFields: Field[] = [
  { key: "name", label: "Name", kind: "text", mono: true },
  { key: "type", label: "Type", kind: "enum", groupable: true },
  { key: "value", label: "Value", kind: "text", mono: true },
  { key: "ttl", label: "TTL", kind: "number", numeric: true },
  { key: "priority", label: "Priority", kind: "number", numeric: true },
  { key: "fqdn", label: "Full name", kind: "text", mono: true, secondary: true },
  { key: "domain", label: "Domain", kind: "text", groupable: true, secondary: true },
  { key: "id", label: "Id", kind: "id", mono: true, secondary: true },
];

export const dnsRecords = def<DnsRecord>({
  id: "connections.dnsRecords",
  domain,
  title: "DNS records at the host",
  about: "One record of a domain as its DNS host holds it. Needs the domain.",
  cmd: "dns.records",
  rows: rowsAt("records"),
  rowKey: (r) => r.id,
  fields: [...recordFields, { key: "notes", label: "Notes", kind: "text", secondary: true }, { key: "editable", label: "Editable", kind: "boolean", secondary: true }],
  nameField: "name",
  detailTo: (r) => (r.domain ? `/dns/${fmt.enc(r.domain)}?record=${fmt.enc(r.id)}` : undefined),
  listTo: "/dns",
});

export const dnsPublic = def<DnsRecord>({
  id: "connections.dnsPublic",
  domain,
  title: "What the public DNS answers",
  about: "One answer the public DNS gives for a domain right now (dig), which may differ from what the host holds. Needs the domain.",
  cmd: "dns.records",
  rows: rowsAt("public"),
  rowKey: (r) => r.id,
  fields: recordFields,
  nameField: "name",
  detailTo: (r) => (r.domain ? `/dns/${fmt.enc(r.domain)}#public` : undefined),
  listTo: "/dns",
});

/** The datasets whose command runs with no arguments: what the registry lists for panels and views. */
export const datasets: Dataset[] = [accounts, gitOverrides, vercelProjects, vercelUnlisted, supabaseProjects, supabaseLocal, dnsProviders, domains];

/** The sub-tables of one record. Each needs the record's id (`accounts.get {id}`, `vercel.get {id}`, `supabase.get {ref}`, `dns.records {domain}`). */
export const recordDatasets: Dataset[] = [
  accountProjects,
  vercelDeployments, vercelDeploysByDay, vercelDomains, vercelEnv,
  supabaseBranches, supabaseFunctions, supabaseMigrations, supabaseMigrationsByDay,
  dnsRecords, dnsPublic,
];
