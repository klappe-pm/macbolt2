import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { AccountScreen, AccountsScreen } from "./accounts";
import { DnsScreen } from "./dns";
import { DomainScreen, purpose } from "./dns-detail";
import { routes } from "./index";
import { SupabaseProjectScreen, SupabaseScreen, migrationDays } from "./supabase";
import { VercelScreen } from "./vercel";
import { VercelProjectScreen, byHour, shortName } from "./vercel-detail";
import type {
  Account, AccountDetail, AccountList, Deployment, DnsRecord, DomainList, DomainRow, Provider, ProviderList, RecordList, Migration, SupabaseDetail, SupabaseList,
  SupabaseProject, VercelDetail, VercelList, VercelProject,
} from "./types";

// Every mock below has the exact shape the Rust core answers with (see crates/bolt-core/src/domains/connections).

const account = (over: Partial<Account>): Account => ({
  id: "github",
  name: "GitHub",
  kind: "Code host",
  state: "signed-in",
  stateLabel: "Signed in",
  who: "octo",
  detail: "scopes: gist, repo",
  checkedWith: "gh auth status --json hosts",
  usedBy: 2,
  usedByLabel: "2 projects",
  suggested: { label: "Open", kind: "nav", to: "/accounts/github", tone: "plain" },
  fields: [{ field: "Scopes", value: "gist, repo", source: "gh auth status --json hosts" }],
  ...over,
});

const accounts: AccountList = {
  checkedAt: "2026-12-24T10:00:00Z",
  accounts: [
    account({}),
    account({
      id: "supabase", name: "Supabase", kind: "Database", state: "signed-out", stateLabel: "Signed out", who: null, detail: null,
      checkedWith: "supabase whoami --output-format json", usedBy: 1, usedByLabel: "1 project",
      suggested: { label: "Sign in", kind: "launch", cmd: "accounts.signIn", args: { id: "supabase" }, tone: "primary" }, fields: [],
    }),
    account({
      id: "aws", name: "AWS", kind: "Cloud CLI", state: "not-installed", stateLabel: "Not installed", who: null, detail: null,
      checkedWith: "aws sts get-caller-identity --output json --no-cli-pager", usedBy: null, usedByLabel: null,
      suggested: { label: "Open install guide", kind: "launch", cmd: "accounts.openGuide", args: { id: "aws" }, tone: "plain" }, fields: [],
    }),
    account({
      id: "dns:porkbun", name: "Porkbun API key", kind: "DNS provider", state: "no-key", stateLabel: "No key", who: null, detail: "Needs: API key, Secret API key",
      checkedWith: "security find-generic-password -s dev.macbolt.operator -a dns.porkbun.apikey", usedBy: null, usedByLabel: null,
      suggested: { label: "Add API key", kind: "nav", to: "/dns?key=porkbun", tone: "primary" }, fields: [],
    }),
  ],
};

const vercelProject = (over: Partial<VercelProject>): VercelProject => ({
  id: "prj_shop1",
  name: "shop",
  framework: "nextjs",
  state: "READY",
  stateLabel: "Ready",
  site: "shop.example.com",
  deploymentId: "dpl_live",
  deploymentUrl: "shop-abc-acme-projects.vercel.app",
  deployedAt: "2026-12-24T09:00:00Z",
  branch: "main",
  commit: "Fix checkout",
  domains: ["shop.example.com"],
  domainCount: 1,
  aliases: ["shop.example.com", "shop.vercel.app"],
  project: "/p/shop",
  projectName: "shop",
  linkedDir: "~/p/shop/site",
  linkSource: "~/p/shop/site/.vercel/project.json",
  gitProvider: "github",
  gitRepo: "acme/shop",
  productionBranch: "main",
  rootDirectory: "site",
  nodeVersion: "24.x",
  envCount: 2,
  teamId: "team_1",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-12-24T09:00:00Z",
  suggested: { label: "Open site", kind: "launch", cmd: "vercel.open", args: { id: "prj_shop1" }, tone: "plain" },
  ...over,
});

const vercelList: VercelList = {
  available: true,
  user: "octo",
  team: "acme",
  projects: [
    vercelProject({}),
    vercelProject({
      id: "prj_ops2", name: "ops", state: "ERROR", stateLabel: "Failed", site: "ops-acme.vercel.app", domains: [], domainCount: 0, project: null, projectName: null,
      linkedDir: null, linkSource: null, suggested: { label: "See failed deploy", kind: "nav", to: "/vercel/prj_ops2", tone: "primary" },
    }),
  ],
  unlisted: [],
  more: false,
  readAt: "2026-12-24T10:00:00Z",
  readWith: "vercel api '/v9/projects?limit=100'",
};

const vercelDetail: VercelDetail = {
  available: true,
  project: vercelProject({}),
  deployments: [
    {
      id: "dpl_live", url: "shop-abc-acme-projects.vercel.app", state: "READY", stateLabel: "Ready", target: "production", createdAt: "2026-12-24T09:00:00Z", buildSeconds: 38,
      branch: "main", sha: "0123456", commit: "Fix checkout", by: "octo", source: "git", inspectorUrl: "https://vercel.com/acme/shop/live", canRollBack: false,
    },
    {
      id: "dpl_prev", url: "shop-def-acme-projects.vercel.app", state: "ERROR", stateLabel: "Failed", target: "preview", createdAt: "2026-12-23T09:00:00Z", buildSeconds: null,
      branch: "try-it", sha: "abcdef0", commit: "Try a thing", by: "octo", source: "git", inspectorUrl: "https://vercel.com/acme/shop/prev", canRollBack: false,
    },
  ],
  deploymentsCapped: false,
  byDay: [
    { day: "2026-12-23", ready: 0, failed: 1, other: 0 },
    { day: "2026-12-24", ready: 1, failed: 0, other: 0 },
  ],
  domains: [{ name: "shop.example.com", apex: "example.com", verified: true, redirect: null, branch: null, addedAt: "2026-06-01T00:00:00Z" }],
  env: [{ key: "SUPABASE_URL", production: true, preview: true, development: false, kind: "encrypted", branch: null, updatedAt: "2026-12-01T00:00:00Z" }],
  dashboard: "https://vercel.com/acme/shop",
  readAt: "2026-12-24T10:00:00Z",
  readWith: "vercel api '/v6/deployments?projectId=prj_shop1&limit=100'",
};

const supabaseProject: SupabaseProject = {
  ref: "abcdefghijklmnopqrst",
  name: "shop-db",
  region: "us-west-1",
  status: "ACTIVE_HEALTHY",
  statusLabel: "Healthy",
  healthy: true,
  createdAt: "2026-12-07T20:15:20.420346Z",
  postgres: "17.12.0.002",
  org: "vercel_icfg_x",
  viaVercel: true,
  apiUrl: "https://abcdefghijklmnopqrst.supabase.co",
  dashboard: "https://supabase.com/dashboard/project/abcdefghijklmnopqrst",
  project: "/p/shop",
  projectName: "shop",
  linkedDir: "~/p/shop/web",
  linkSource: "~/p/shop/web/.env.local",
  localMigrations: 1,
  suggested: { label: "See migrations", kind: "nav", to: "/supabase/abcdefghijklmnopqrst", tone: "plain" },
};

const supabaseList: SupabaseList = {
  available: true,
  projects: [supabaseProject],
  local: [
    {
      dir: "/p/jobs/web", dirShown: "~/p/jobs/web", project: "/p/jobs", projectName: "jobs", localId: "jobs-web", ref: null, migrations: 2, source: "~/p/jobs/web/supabase/config.toml",
      suggested: { label: "Link to a hosted project", kind: "launch", cmd: "supabase.link", args: { dir: "/p/jobs/web" }, tone: "plain", project: "/p/jobs" },
    },
  ],
  readAt: "2026-12-24T10:00:00Z",
  readWith: "supabase projects list --output json",
};

const supabaseDetail: SupabaseDetail = {
  available: true,
  project: supabaseProject,
  branches: [
    { id: "b1", name: "main", gitBranch: "main", isDefault: true, persistent: false, status: "FUNCTIONS_DEPLOYED", health: "Healthy", ref: "abcdefghijklmnopqrst", createdAt: "2026-12-21T20:58:34+00:00", updatedAt: "2026-12-21T20:58:34+00:00" },
  ],
  branchesNote: null,
  functions: [],
  functionsNote: null,
  migrations: [{ file: "20260101120000_init.sql", version: "20260101120000", name: "init", writtenAt: "2026-01-01T12:00:00Z", bytes: 120, path: "~/p/shop/web/supabase/migrations/20260101120000_init.sql" }],
  migrationsByDay: [{ day: "2026-01-01", files: 1 }],
  remoteMigrations: { available: false, reason: "Reading the hosted migration history needs a database login, which MacBolt does not make. This list is the files on this Mac.", fix: "supabase migration list --remote=abcdefghijklmnopqrst" },
  readAt: "2026-12-24T10:00:00Z",
  readWith: "supabase branches list --remote=abcdefghijklmnopqrst --output json",
};

const provider = (over: Partial<Provider>): Provider => ({
  id: "porkbun",
  name: "Porkbun",
  usesKey: true,
  fields: [
    { key: "apikey", label: "API key", secret: true },
    { key: "secretapikey", label: "Secret API key", secret: true },
  ],
  state: "no-key",
  stateLabel: "No key",
  ready: false,
  who: null,
  missing: ["API key", "Secret API key"],
  canEdit: true,
  whyNot: null,
  types: ["A", "AAAA", "ALIAS", "CAA", "CNAME", "MX", "NS", "TXT"],
  docs: "https://porkbun.com/account/api",
  checkedWith: "security find-generic-password -s dev.macbolt.operator -a dns.porkbun.apikey",
  keptIn: "macOS Keychain, service dev.macbolt.operator",
  domains: null,
  suggested: { label: "Add API key", kind: "nav", to: "/dns?key=porkbun", tone: "primary" },
  ...over,
});

const providers: ProviderList = {
  checkedAt: "2026-12-24T10:00:00Z",
  providers: [
    provider({}),
    provider({
      id: "vercel", name: "Vercel", usesKey: false, fields: [], state: "signed-in", stateLabel: "Signed in", ready: true, who: "octo", missing: [],
      checkedWith: "vercel whoami --json", keptIn: "The vercel CLI's own sign-in", domains: 1, suggested: { label: "See projects", kind: "nav", to: "/vercel", tone: "plain" },
    }),
  ],
};

const domainRow = (over: Partial<DomainRow>): DomainRow => ({
  domain: "example.dev",
  registrarId: null,
  registrar: null,
  dnsHostId: "porkbun",
  dnsHost: "Porkbun",
  nameservers: ["maceio.ns.porkbun.com", "salvador.ns.porkbun.com"],
  expires: null,
  daysLeft: null,
  autoRenew: null,
  renewSoon: false,
  status: "Verified",
  state: "Renewal unknown",
  sources: ["vercel"],
  zoneId: null,
  canReadRecords: false,
  canEdit: false,
  vercelProjects: [{ id: "prj_shop1", name: "shop" }],
  vercelProject: "shop",
  vercelProjectId: "prj_shop1",
  project: "/p/shop",
  projectName: "shop",
  suggested: { label: "See records", kind: "nav", to: "/dns/example.dev", tone: "plain" },
  ...over,
});

const domainList: DomainList = {
  domains: [
    domainRow({}),
    domainRow({
      domain: "soon.com", registrarId: "porkbun", registrar: "Porkbun", expires: "2027-01-13T10:00:00Z", daysLeft: 19, autoRenew: false, renewSoon: true, state: "Renews soon",
      sources: ["porkbun"], canReadRecords: true, canEdit: true, vercelProjects: [], vercelProject: null, vercelProjectId: null, project: null, projectName: null,
      suggested: { label: "See renewal", kind: "nav", to: "/dns/soon.com", tone: "primary" },
    }),
  ],
  read: ["vercel"],
  notRead: [{ provider: "porkbun", name: "Porkbun", reason: "No Porkbun API key is stored", usesKey: true }],
  errors: [],
  readAt: "2026-12-24T10:00:00Z",
};

const record = (over: Partial<DnsRecord>): DnsRecord => ({ id: "101", type: "A", name: "@", fqdn: "soon.com", value: "76.76.21.21", ttl: 600, priority: null, notes: null, editable: true, ...over });

const recordsNoKey: RecordList = {
  domain: domainRow({}),
  provider: { id: "porkbun", name: "Porkbun", canEdit: true, whyNot: null, types: ["A", "CNAME", "MX", "TXT"], usesKey: true },
  available: false,
  reason: "DNS for example.dev is hosted at Porkbun, and no Porkbun API key is stored.",
  fix: "Add a Porkbun API key to read and change these records.",
  addKey: "porkbun",
  records: [],
  public: [record({ id: "A|example.dev|76.76.21.21", fqdn: "example.dev", ttl: 30, editable: false })],
  publicWith: "dig +noall +answer +time=2 +tries=1 example.dev A",
  readAt: "2026-12-24T10:00:00Z",
};

const recordsWithKey: RecordList = {
  domain: domainList.domains[1],
  provider: { id: "porkbun", name: "Porkbun", canEdit: true, whyNot: null, types: ["A", "CNAME", "MX", "TXT"], usesKey: true },
  available: true,
  reason: null,
  fix: null,
  addKey: null,
  records: [record({}), record({ id: "102", type: "MX", name: "@", value: "fwd1.porkbun.com", priority: 10 }), record({ id: "103", type: "SOA", value: "x", editable: false })],
  public: [],
  publicWith: "dig +noall +answer +time=2 +tries=1 soon.com A",
  readAt: "2026-12-24T10:00:00Z",
};

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("routes", () => {
  it("uses the sidebar paths and gives every list a detail route", () => {
    expect(routes.map((r) => r.path)).toEqual(["/accounts", "/accounts/:id", "/vercel", "/vercel/:id", "/supabase", "/supabase/:id", "/dns", "/dns/:domain"]);
  });
});

describe("accounts", () => {
  it("lists every account with its state and who, with what is not set up kept apart", async () => {
    renderScreen(<AccountsScreen />, { mock: { "accounts.list": accounts } });
    expect(await screen.findByText("GitHub")).toBeInTheDocument();
    expect(screen.getByText(/^\d accounts in use$/)).toBeInTheDocument();
    expect(screen.getByText(/not set up$/)).toBeInTheDocument();
    expect(screen.getByText("octo")).toBeInTheDocument();
    expect(screen.getByText("Signed out")).toBeInTheDocument();
    expect(screen.getByText("Not installed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add API key" })).toBeInTheDocument();
  });

  it("signs in through the launch guard: nothing runs until a context is picked", async () => {
    const { calls } = renderScreen(<AccountsScreen />, {
      mock: { "accounts.list": accounts, "projects.list": { projects: [{ id: "/p/shop", name: "shop", path: "~/p/shop" }] }, "accounts.signIn": { done: true, ok: true, message: "ok" } },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Which context should this run in?")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "accounts.signIn")).toBe(false);
    await userEvent.click(await screen.findByRole("option", { name: /shop/ }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "accounts.signIn")).toBe(true));
    expect(calls.find((c) => c.cmd === "accounts.signIn")!.args.id).toBe("supabase");
  });

  it("opens an account's detail from its row", async () => {
    renderScreen(<AccountsScreen />, { mock: { "accounts.list": accounts }, path: "/accounts", route: "/accounts" });
    await userEvent.click(await screen.findByText("GitHub"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("says so when nothing was found", async () => {
    renderScreen(<AccountsScreen />, { mock: { "accounts.list": { accounts: [], checkedAt: "2026-12-24T10:00:00Z" } } });
    expect(await screen.findByText("No accounts were found")).toBeInTheDocument();
  });

  it("shows a detail with sources and the projects that use the account", async () => {
    const detail: AccountDetail = {
      account: accounts.accounts[0],
      projects: [{ project: "/p/shop", projectName: "shop", how: "https://github.com/acme/shop.git" }],
      overrides: [],
      domains: [],
      chain: [
        { id: "tool", label: "gh CLI", detail: "installed" },
        { id: "account", label: "octo", detail: "Signed in", state: "signed-in" },
        { id: "users", label: "2 projects", detail: "on this Mac" },
      ],
      checkedAt: "2026-12-24T10:00:00Z",
    };
    const { calls } = renderScreen(<AccountScreen />, { mock: { "accounts.get": detail }, path: "/accounts/github", route: "/accounts/:id" });
    expect(await screen.findByRole("heading", { name: "GitHub" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "accounts.get")!.args).toEqual({ id: "github" });
    expect(screen.getByText("Scopes")).toBeInTheDocument();
    expect(screen.getByText("https://github.com/acme/shop.git")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "shop" })).toHaveAttribute("href", "/projects/%2Fp%2Fshop");
    expect(screen.getByRole("link", { name: "Accounts" })).toHaveAttribute("href", "/accounts");
  });
});

describe("vercel", () => {
  it("lists projects with production state and the local project each deploys from", async () => {
    renderScreen(<VercelScreen />, { mock: { "vercel.projects": vercelList } });
    expect(await screen.findByText("2 projects")).toBeInTheDocument();
    expect(screen.getAllByText("shop.example.com").length).toBeGreaterThan(0);
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "shop" })).toHaveAttribute("href", "/projects/%2Fp%2Fshop");
    expect(screen.getByRole("button", { name: "Open site" })).toBeInTheDocument();
  });

  it("leads from a failed project to its detail", async () => {
    renderScreen(<VercelScreen />, { mock: { "vercel.projects": vercelList }, path: "/vercel", route: "/vercel" });
    await userEvent.click(await screen.findByRole("button", { name: "See failed deploy" }));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("is honest when the CLI is signed out, and offers the sign-in", async () => {
    const off: VercelList = {
      available: false, reason: "The Vercel CLI is not signed in.", fix: "vercel login", projects: [], unlisted: [],
      signIn: { label: "Sign in to Vercel", kind: "launch", cmd: "accounts.signIn", args: { id: "vercel" }, tone: "primary" },
    };
    renderScreen(<VercelScreen />, { mock: { "vercel.projects": off } });
    expect(await screen.findByText("The Vercel CLI is not signed in.")).toBeInTheDocument();
    expect(screen.getByText("vercel login")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in to Vercel" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows an empty team as empty", async () => {
    renderScreen(<VercelScreen />, { mock: { "vercel.projects": { ...vercelList, projects: [] } } });
    expect(await screen.findByText("This Vercel team has no projects")).toBeInTheDocument();
  });

  it("shows a project's deployments, domains and env var names, and confirms a redeploy with the exact command", async () => {
    const preview = { effect: "Builds it again.", command: "vercel redeploy shop-abc-acme-projects.vercel.app --no-wait --non-interactive --scope team_1", cwd: null, destructive: true };
    const { calls } = renderScreen(<VercelProjectScreen />, {
      mock: { "vercel.get": vercelDetail, "vercel.redeploy": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Redeploy of shop started" } : { preview }) },
      path: "/vercel/prj_shop1",
      route: "/vercel/:id",
    });
    expect(await screen.findByRole("heading", { name: "shop" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "vercel.get")!.args).toEqual({ id: "prj_shop1" });
    expect(screen.getByText(/^Deploys by day, last \d+ days$/)).toBeInTheDocument();
    expect(screen.getByText("SUPABASE_URL")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "shop.example.com" })).toHaveAttribute("href", "/dns/example.com");
    expect(screen.getByText("Try a thing")).toBeInTheDocument();
    const liveRow = screen.getByText("Production, live").closest("tr")!;
    await userEvent.click(within(liveRow).getByRole("button", { name: "Redeploy" }));
    expect(await screen.findByText(preview.command)).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "vercel.redeploy" && c.args.confirm).length).toBe(0);
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Redeploy" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "vercel.redeploy" && c.args.confirm).length).toBe(1));
    expect(calls.find((c) => c.cmd === "vercel.redeploy")!.args).toMatchObject({ id: "prj_shop1", deployment: "dpl_live" });
    expect(within(liveRow).getByRole("button", { name: "Promote" })).toBeDisabled();
  });
});

describe("supabase", () => {
  it("lists hosted projects and local folders that are not linked", async () => {
    renderScreen(<SupabaseScreen />, { mock: { "supabase.projects": supabaseList } });
    expect(await screen.findByText("shop-db")).toBeInTheDocument();
    expect(screen.getByText("Healthy")).toBeInTheDocument();
    expect(screen.getByText("abcdefghijklmnopqrst")).toBeInTheDocument();
    expect(screen.getByText("~/p/jobs/web")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Link to a hosted project" })).toBeInTheDocument();
  });

  it("leads from a row's suggestion to the detail", async () => {
    renderScreen(<SupabaseScreen />, { mock: { "supabase.projects": supabaseList }, path: "/supabase", route: "/supabase" });
    await userEvent.click(await screen.findByRole("button", { name: "See migrations" }));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("is honest when signed out and when there are no projects", async () => {
    const off: SupabaseList = {
      available: false, reason: "The Supabase CLI is not signed in.", fix: "supabase login", projects: [], local: [],
      signIn: { label: "Sign in to Supabase", kind: "launch", cmd: "accounts.signIn", args: { id: "supabase" }, tone: "primary" },
    };
    const first = renderScreen(<SupabaseScreen />, { mock: { "supabase.projects": off } });
    expect(await screen.findByText("The Supabase CLI is not signed in.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in to Supabase" })).toBeInTheDocument();
    first.unmount();
    renderScreen(<SupabaseScreen />, { mock: { "supabase.projects": { ...supabaseList, projects: [], local: [] } } });
    expect(await screen.findByText("This Supabase account has no projects")).toBeInTheDocument();
  });

  it("shows a project's branches and local migrations, and says keys are never read", async () => {
    const { calls } = renderScreen(<SupabaseProjectScreen />, { mock: { "supabase.get": supabaseDetail }, path: "/supabase/abcdefghijklmnopqrst", route: "/supabase/:id" });
    expect(await screen.findByRole("heading", { name: "shop-db" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "supabase.get")!.args).toEqual({ ref: "abcdefghijklmnopqrst" });
    expect(screen.getByText("https://abcdefghijklmnopqrst.supabase.co")).toBeInTheDocument();
    expect(screen.getByText(/never asks Supabase for API keys/)).toBeInTheDocument();
    expect(screen.getByText("init")).toBeInTheDocument();
    expect(screen.getByText("None deployed")).toBeInTheDocument();
    expect(screen.getByText(/needs a database login/)).toBeInTheDocument();
  });
});

describe("domains and dns", () => {
  it("lists domains across providers and marks the ones that renew soon", async () => {
    renderScreen(<DnsScreen />, { mock: { "dns.domains": domainList, "dns.providers": providers }, path: "/dns", route: "/dns" });
    expect(await screen.findByText("example.dev")).toBeInTheDocument();
    expect(screen.getByText("2 domains")).toBeInTheDocument();
    expect(screen.getByText("Renews soon")).toBeInTheDocument();
    expect(screen.getByText("19")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "shop" }).map((l) => l.getAttribute("href"))).toEqual(["/vercel/prj_shop1", "/projects/%2Fp%2Fshop"]);
    expect(screen.getByText(/at Porkbun\. With a key, MacBolt can show when they renew/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add Porkbun API key" })).toBeInTheDocument();
  });

  it("with no keys and no domains, shows the providers with an Add API key button each", async () => {
    const none: DomainList = { domains: [], read: [], notRead: domainList.notRead, errors: [], readAt: "2026-12-24T10:00:00Z" };
    const onlyKeys: ProviderList = { ...providers, providers: [provider({}), provider({ id: "godaddy", name: "GoDaddy", fields: [{ key: "token", label: "Personal access token", secret: true }], suggested: { label: "Add API key", kind: "nav", to: "/dns?key=godaddy", tone: "primary" } })] };
    renderScreen(<DnsScreen />, { mock: { "dns.domains": none, "dns.providers": onlyKeys }, path: "/dns", route: "/dns" });
    expect(await screen.findByText("No domains yet: no provider key is stored")).toBeInTheDocument();
    expect(await screen.findByText("GoDaddy")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Add API key" }).length).toBe(2);
  });

  it("stores a key from the dialog without the secret ever entering a read", async () => {
    const preview = { effect: "Stores the Porkbun key in the macOS Keychain.", command: "security add-generic-password -U -s dev.macbolt.operator -a dns.porkbun.apikey -w ••••••", cwd: null, destructive: false };
    const { calls } = renderScreen(<DnsScreen />, {
      mock: {
        "dns.domains": domainList,
        "dns.providers": providers,
        "dns.setKey": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Porkbun key stored in the Keychain" } : { preview }),
      },
      path: "/dns",
      route: "/dns",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Add API key" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Add a Porkbun API key")).toBeInTheDocument();
    const key = within(dialog).getByLabelText("API key");
    const secret = within(dialog).getByLabelText("Secret API key");
    expect(key).toHaveAttribute("type", "password");
    expect(secret).toHaveAttribute("type", "password");
    expect(within(dialog).getByRole("button", { name: "Store key" })).toBeDisabled();
    await userEvent.type(key, "pk1_abc");
    await userEvent.type(secret, "sk1_xyz");
    await userEvent.click(within(dialog).getByRole("button", { name: "Store key" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "dns.setKey" && c.args.confirm).length).toBe(1));
    expect(calls.find((c) => c.cmd === "dns.setKey" && c.args.confirm)!.args).toMatchObject({ provider: "porkbun", fields: { apikey: "pk1_abc", secretapikey: "sk1_xyz" } });
    expect(calls.filter((c) => c.cmd !== "dns.setKey").some((c) => JSON.stringify(c.args).includes("sk1_xyz"))).toBe(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("opens a domain's detail from its row", async () => {
    renderScreen(<DnsScreen />, { mock: { "dns.domains": domainList, "dns.providers": providers }, path: "/dns", route: "/dns" });
    await userEvent.click(await screen.findByText("soon.com"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("shows a provider that failed as a problem, beside what the others returned", async () => {
    const broken: DomainList = { ...domainList, errors: [{ provider: "godaddy", name: "GoDaddy", message: "Unauthorized" }] };
    renderScreen(<DnsScreen />, { mock: { "dns.domains": broken, "dns.providers": providers }, path: "/dns", route: "/dns" });
    expect(await screen.findByText("GoDaddy could not be read")).toBeInTheDocument();
    expect(screen.getByText("Unauthorized")).toBeInTheDocument();
    expect(screen.getByText("example.dev")).toBeInTheDocument();
  });

  it("without a key, a domain shows why its records are missing and what the public DNS answers", async () => {
    const { calls } = renderScreen(<DomainScreen />, { mock: { "dns.records": recordsNoKey }, path: "/dns/example.dev", route: "/dns/:domain" });
    expect(await screen.findByText("DNS for example.dev is hosted at Porkbun, and no Porkbun API key is stored.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "example.dev" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "dns.records")!.args).toEqual({ domain: "example.dev" });
    expect(screen.getAllByRole("button", { name: "Add Porkbun API key" }).length).toBeGreaterThan(0);
    expect(screen.getAllByText("76.76.21.21").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Add record" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "shop" })[0]).toHaveAttribute("href", "/vercel/prj_shop1");
  });

  it("with a key, lists records and confirms a delete with the request it will send", async () => {
    const preview = { effect: "Deletes the MX record @ → fwd1.porkbun.com from soon.com at Porkbun.", command: "POST https://api.porkbun.com/api/json/v3/dns/delete/soon.com/102\nX-API-Key: ••••••\nX-Secret-API-Key: ••••••", cwd: null, destructive: true };
    const { calls } = renderScreen(<DomainScreen />, {
      mock: { "dns.records": recordsWithKey, "dns.deleteRecord": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Saved at Porkbun" } : { preview }) },
      path: "/dns/soon.com",
      route: "/dns/:domain",
    });
    expect(await screen.findByText("Records at Porkbun")).toBeInTheDocument();
    expect(screen.getByText("fwd1.porkbun.com")).toBeInTheDocument();
    expect(screen.getByText("in 19 days")).toBeInTheDocument();
    const mx = screen.getByText("fwd1.porkbun.com").closest("tr")!;
    await userEvent.click(within(mx).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText(/POST https:\/\/api\.porkbun\.com\/api\/json\/v3\/dns\/delete\/soon\.com\/102/)).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "dns.deleteRecord" && c.args.confirm).length).toBe(0);
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "dns.deleteRecord" && c.args.confirm).length).toBe(1));
    expect(calls.find((c) => c.cmd === "dns.deleteRecord")!.args).toMatchObject({ domain: "soon.com", id: "102" });
    const soa = screen.getByText("SOA").closest("tr")!;
    expect(within(soa).getByRole("button", { name: "Delete" })).toBeDisabled();
  });

  it("adds a record through the dialog and sends exactly what was typed", async () => {
    const preview = { effect: "Adds the A record www → 1.2.3.4 to soon.com at Porkbun.", command: "POST https://api.porkbun.com/api/json/v3/dns/create/soon.com", cwd: null, destructive: true };
    const { calls } = renderScreen(<DomainScreen />, {
      mock: { "dns.records": recordsWithKey, "dns.saveRecord": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Saved at Porkbun" } : { preview }) },
      path: "/dns/soon.com",
      route: "/dns/:domain",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Add record" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.clear(within(dialog).getByLabelText("Name"));
    await userEvent.type(within(dialog).getByLabelText("Name"), "www");
    await userEvent.type(within(dialog).getByLabelText("Value"), "1.2.3.4");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add record" }));
    expect(await screen.findByText("POST https://api.porkbun.com/api/json/v3/dns/create/soon.com")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "dns.saveRecord" && c.args.confirm).length).toBe(0);
    const confirm = screen.getAllByRole("dialog").at(-1)!;
    await userEvent.click(within(confirm).getByRole("button", { name: "Add record" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "dns.saveRecord" && c.args.confirm).length).toBe(1));
    expect(calls.find((c) => c.cmd === "dns.saveRecord" && c.args.confirm)!.args).toMatchObject({ domain: "soon.com", type: "A", name: "www", value: "1.2.3.4", ttl: null, priority: null });
  });

  it("does not claim a domain has no project when Vercel was not read", async () => {
    const row = { ...domainList.domains[0], vercelProjects: [], vercelProject: null, vercelProjectId: null, project: null, projectName: null, projectsRead: false };
    const records: RecordList = { domain: row, provider: null, available: false, reason: "Not read", fix: null, addKey: null, records: [], public: [], publicWith: "dig", readAt: "2026-12-24T10:00:00Z" };
    renderScreen(<DomainScreen />, { mock: { "dns.records": records }, path: `/dns/${row.domain}`, route: "/dns/:domain" });
    expect(await screen.findByText("Not known: the Vercel projects were not read")).toBeInTheDocument();
    expect(screen.queryByText("No Vercel project uses this domain")).not.toBeInTheDocument();
  });

  it("names what well-known records are for", () => {
    expect(purpose(record({ type: "CNAME", name: "www", value: "cname.vercel-dns.com" }))).toBe("Vercel");
    expect(purpose(record({ type: "TXT", value: '"v=spf1 include:_spf.porkbun.com ~all"' }))).toBe("Mail");
    expect(purpose(record({ type: "A", value: "203.0.113.4" }))).toBe("");
  });
});

describe("what the charts and names are made from", () => {
  const deploy = (createdAt: string, state: string) => ({ createdAt, state }) as Deployment;

  it("counts deploys per hour and keeps the quiet hours", () => {
    const rows = byHour([deploy("2026-12-24T12:10:00Z", "READY"), deploy("2026-12-24T10:50:00Z", "ERROR"), deploy("2026-12-24T10:05:00Z", "CANCELED")]);
    expect(rows.map((r) => [r.ready, r.failed, r.other])).toEqual([[0, 1, 1], [0, 0, 0], [1, 0, 0]]);
    expect(byHour([])).toEqual([]);
  });

  it("shortens a deployment's address to the part that differs", () => {
    expect(shortName("shop-n664gtu6t-acme-projects.vercel.app", "shop", "dpl_1")).toBe("n664gtu6t");
    expect(shortName("other.vercel.app", "shop", "dpl_1")).toBe("other");
    expect(shortName(null, "shop", "dpl_1")).toBe("dpl_1");
  });

  it("keeps the days without a migration, and has none for undated files", () => {
    const m = (writtenAt: string | null) => ({ writtenAt }) as Migration;
    expect(migrationDays([m("2026-12-09T12:00:00"), m("2026-12-07T12:00:00"), m(null)]).map((d) => d.files)).toEqual([1, 0, 1]);
    expect(migrationDays([m(null)])).toEqual([]);
  });
});
