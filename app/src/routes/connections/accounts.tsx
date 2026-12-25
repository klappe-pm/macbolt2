import { useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, fmt, useCall,
  type Column, type FieldRow, type FlowEdge, type FlowNode, type Tone,
} from "@/components/bolt";
import { filled } from "../filled";
import { Anchor, ProjectLink, Source, StateWord, Suggested, stateTone, toAction, useFilters, useScrollToHash, withQuery } from "./shared";
import type { Account, AccountDetail, AccountList, AccountUser, DomainRow } from "./types";

const columns: Column<Account>[] = [
  { key: "name", header: "Account", value: (a) => a.name },
  { key: "suggested", header: "Suggested", plain: true, value: (a) => a.suggested?.label, cell: (a) => <Suggested action={a.suggested} /> },
  { key: "state", header: "State", value: (a) => a.stateLabel, cell: (a) => <StateWord state={a.state} label={a.stateLabel} /> },
  { key: "who", header: "Who", value: (a) => a.who },
  {
    key: "usedBy",
    header: "Used by",
    value: (a) => a.usedBy,
    cell: (a) => (a.usedByLabel ? <Go to={`/accounts/${fmt.enc(a.id)}#projects`}>{a.usedByLabel}</Go> : <span className="text-mute/60">–</span>),
  },
  { key: "kind", header: "Kind", value: (a) => a.kind },
  { key: "detail", header: "Detail", value: (a) => a.detail },
];

const optionalColumns = columns.filter((c) => !["who", "usedBy"].includes(c.key));

/** Tools and keys that are not set up and that nothing here is waiting for. */
const optional = (a: Account) => a.state === "not-installed" || a.state === "none" || (a.state === "no-key" && a.suggested?.tone !== "primary");
/** What needs you first, then the rest in the core's order. */
const urgency = (a: Account) => (a.state === "signed-out" ? 0 : a.state === "unknown" ? 1 : a.suggested?.tone === "primary" ? 2 : 3);

const STATE_WORDS: Record<string, string> = { "signed-out": "signed out", unknown: "did not answer in time" };

export function AccountsScreen() {
  const q = useCall<AccountList>("accounts.list");
  const { get } = useFilters();
  const state = get("state");
  const all = q.data?.accounts ?? [];
  const inUse = all.filter((a) => !optional(a)).sort((a, b) => urgency(a) - urgency(b));
  const rows = state ? inUse.filter((a) => a.state === state) : inUse;
  const rest = state ? [] : all.filter(optional);
  const count = (s: string) => inUse.filter((a) => a.state === s).length;
  // Each count is a link to the list it counts, with the filter in the address.
  const note = q.data ? (
    <span>
      {(["signed-out", "unknown"] as const)
        .filter((s) => count(s))
        .map((s) => (
          <span key={s}>
            {state === s ? `${count(s)} ${STATE_WORDS[s]}` : <Go to={withQuery("/accounts", { state: s })}>{`${count(s)} ${STATE_WORDS[s]}`}</Go>}
            {" · "}
          </span>
        ))}
      {state ? (
        <>
          <Go to="/accounts">Show all</Go>
          {" · "}
        </>
      ) : null}
      checked {fmt.ago(q.data.checkedAt)}
    </span>
  ) : undefined;
  return (
    <Page
      title="Accounts"
      sub="Every sign-in this Mac holds for your projects, and whether it still works."
      actions={[{ label: "Check again", kind: "change", cmd: "accounts.list", args: { refresh: true } }]}
    >
      <Section title={q.data ? (state ? `${rows.length} ${STATE_WORDS[state] ?? state}` : `${rows.length} accounts`) : "Accounts"} note={note}>
        {q.isLoading ? (
          <Loading what="Asking each tool whether it is signed in" />
        ) : q.error ? (
          <Problem error={q.error} retry={() => q.refetch()} />
        ) : (
          <DataTable id="accounts"
            rows={rows}
            columns={columns}
            rowKey={(a) => a.id}
            rowTo={(a) => `/accounts/${fmt.enc(a.id)}`}
            tone={(a) => stateTone(a.state)}
            empty={
              state
                ? { title: `No account is ${STATE_WORDS[state] ?? state}`, action: { label: "Show all accounts", kind: "nav", to: "/accounts" } }
                : { title: "No accounts were found", body: "MacBolt looks for the gh, vercel, supabase, claude and codex tools, git settings, SSH keys and stored DNS keys." }
            }
          />
        )}
      </Section>
      {rest.length ? (
        <Section title={`${rest.length} not set up`} note="Nothing here is waiting for these">
          <DataTable id="accounts.notSetUp" rows={rest} columns={filled(rest, optionalColumns)} rowKey={(a) => a.id} rowTo={(a) => `/accounts/${fmt.enc(a.id)}`} />
        </Section>
      ) : null}
    </Page>
  );
}

const home = (path: string) => path.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");

/** `how` may end in the file that shows the use ("Linked to shop in ~/projects/shop/.vercel/project.json"): that file opens in the editor. */
function howCell(u: AccountUser) {
  const m = u.how.match(/^(.*\bin )([~/]\S+)$/);
  if (!m) return <Mono>{u.how}</Mono>;
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1">
      <span>{m[1].trimEnd()}</span>
      <Source of={m[2]} project={u.project} />
    </span>
  );
}

const userColumns: Column<AccountUser>[] = [
  { key: "project", header: "Project", value: (u) => u.projectName, cell: (u) => <ProjectLink project={u.project} name={u.projectName} /> },
  { key: "how", header: "How it is used", value: (u) => u.how, cell: howCell },
  { key: "folder", header: "Folder", value: (u) => home(u.project), mono: true },
];

const overrideColumns: Column<AccountUser>[] = [
  { key: "project", header: "Project", value: (u) => u.projectName, cell: (u) => <ProjectLink project={u.project} name={u.projectName} /> },
  { key: "how", header: "Commits as", value: (u) => u.how.replace(/^Commits as /, "") },
  { key: "source", header: "Set in", value: (u) => u.source, cell: (u) => <Source of={u.source} project={u.project} /> },
];

const domainColumns: Column<DomainRow>[] = [
  { key: "domain", header: "Domain", value: (d) => d.domain },
  { key: "registrar", header: "Registrar", value: (d) => d.registrar },
  { key: "dns", header: "DNS at", value: (d) => d.dnsHost },
  { key: "renews", header: "Renews", value: (d) => d.expires, cell: (d) => (d.expires ? fmt.day(d.expires) : <span className="text-mute/60">–</span>) },
  {
    key: "vercel",
    header: "Vercel project",
    value: (d) => d.vercelProject,
    cell: (d) => (d.vercelProjectId ? <Go to={`/vercel/${fmt.enc(d.vercelProjectId)}`}>{d.vercelProject}</Go> : d.vercelProject),
  },
  { key: "project", header: "Local project", value: (d) => d.projectName, cell: (d) => <ProjectLink project={d.project} name={d.projectName} /> },
  { key: "state", header: "State", value: (d) => (d.expires ? d.state : "") },
];

function chainTone(state?: string): Tone | undefined {
  if (!state) return undefined;
  if (["signed-in", "key-stored", "set", "present"].includes(state)) return "go";
  if (state === "signed-out" || state === "unknown") return "warn";
  return undefined;
}

export function AccountScreen() {
  const id = fmt.dec(useParams().id);
  const navigate = useNavigate();
  const q = useCall<AccountDetail>("accounts.get", { id });
  const d = q.data;
  useScrollToHash(!!d);
  const flow = useMemo(() => {
    const steps = d?.chain ?? [];
    const nodes: FlowNode[] = steps.map((s, i) => ({ id: s.id, label: s.label, detail: s.detail, tone: chainTone(s.state), col: i, row: 0 }));
    const edges: FlowEdge[] = steps.slice(1).map((s, i) => ({ from: steps[i].id, to: s.id }));
    return { nodes, edges };
  }, [d]);
  const crumbs = [{ to: "/accounts", label: "Accounts" }];
  if (q.isLoading) {
    return (
      <Page title={id} crumbs={crumbs}>
        <Loading what="Checking this account" />
      </Page>
    );
  }
  if (q.error || !d) {
    return (
      <Page title={id} crumbs={crumbs}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }
  const a = d.account;
  const isDns = a.kind === "DNS provider";
  const providerId = id.startsWith("dns:") ? id.slice(4) : id === "vercel" ? "vercel" : null;
  // Where each box of the chain leads: the store and the tool to the sign-in facts, the last box to what uses it.
  const pick = (node: string) => {
    if (node === "users") {
      if (isDns && providerId) navigate(withQuery("/dns", { provider: providerId }));
      else navigate(`/accounts/${fmt.enc(id)}#projects`);
      return;
    }
    navigate(`/accounts/${fmt.enc(id)}#sign-in`);
  };
  const fields: FieldRow[] = [
    {
      field: "State",
      value: <StateWord state={a.state} label={a.stateLabel} />,
      source: <Mono>{a.checkedWith}</Mono>,
      action: a.suggested && !a.suggested.to?.startsWith("/accounts/") ? toAction(a.suggested) : undefined,
    },
    ...(a.who && !a.fields.some((f) => String(f.value) === a.who) ? [{ field: "Who", value: a.who, source: <Mono>{a.checkedWith}</Mono> }] : []),
    { field: "Kind", value: a.kind, source: <Mono>MacBolt's list of tools</Mono> },
    ...a.fields.map((f) => ({
      field: f.field,
      value: String(f.value),
      source: f.source ? <Source of={f.source} /> : undefined,
      action: f.action ? toAction(f.action) : undefined,
    })),
    { field: "Checked", value: fmt.ago(d.checkedAt), source: <Mono>{a.checkedWith}</Mono> },
  ];
  const sub = a.who ? (a.usedByLabel ? `${a.who}, used by ${a.usedByLabel}` : a.who) : a.usedByLabel ? `Used by ${a.usedByLabel}` : a.detail || undefined;
  return (
    <Page title={a.name} sub={sub} crumbs={crumbs} actions={[{ label: "Check again", kind: "change", cmd: "accounts.get", args: { id }, refresh: ["accounts"] }]}>
      <Anchor id="sign-in">
        <Section title="Sign-in">
          <FieldTable rows={fields} />
        </Section>
      </Anchor>
      <Section title="How it reaches your projects" note="Pick a box to go to it">
        <Flow nodes={flow.nodes} edges={flow.edges} height={150} onPick={pick} />
      </Section>
      <Anchor id="projects">
        {isDns ? (
          <Section
            title="Domains at this provider"
            note={d.domains.length && providerId ? <Go to={withQuery("/dns", { provider: providerId })}>{`${d.domains.length} from the last read`}</Go> : `${d.domains.length} from the last read`}
          >
            <DataTable id="account.domains"
              rows={d.domains}
              columns={filled(d.domains, domainColumns)}
              rowKey={(x) => x.domain}
              rowTo={(x) => `/dns/${fmt.enc(x.domain)}`}
              projectOf={(x) => x.project}
              empty={{
                title: "No domains read from this provider yet",
                body: "Domains show here once the Domains and DNS screen has read them.",
                action: { label: "Open Domains and DNS", kind: "nav", to: "/dns" },
              }}
            />
          </Section>
        ) : (
          <Section title="Projects that use it" note={a.usedByLabel ?? undefined}>
            {a.usedBy == null ? (
              a.kind === "Key" ? (
                <Empty title="MacBolt cannot tell which projects use this key" body="Nothing it reads ties one key to one repository: ~/.ssh/config and the SSH agent are not read." />
              ) : (
                <Empty title="MacBolt cannot tell which projects use this account" body="This tool leaves no file in a project that names the account." />
              )
            ) : (
              <DataTable id="account.projects"
                rows={d.projects}
                columns={userColumns}
                rowKey={(u) => u.project + u.how}
                rowTo={(u) => `/projects/${fmt.enc(u.project)}`}
                projectOf={(u) => u.project}
                empty={{ title: "No project on this Mac uses this account" }}
              />
            )}
          </Section>
        )}
      </Anchor>
      {d.overrides.length ? (
        <Section title="Projects with their own email" note={`${d.overrides.length} override the global setting`}>
          <DataTable id="account.overrides" rows={d.overrides} columns={overrideColumns} rowKey={(u) => u.project} rowTo={(u) => `/projects/${fmt.enc(u.project)}`} projectOf={(u) => u.project} />
        </Section>
      ) : null}
    </Page>
  );
}
