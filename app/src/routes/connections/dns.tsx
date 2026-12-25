import { useSearchParams } from "react-router-dom";
import { ActionButton, DataTable, Go, Loading, Mono, Page, Problem, Section, Status, fmt, useCall, type Column } from "@/components/bolt";
import { filled } from "../filled";
import { KeyDialog } from "./key-dialog";
import { ProjectLink, ReadNote, StateWord, Suggested, readAgain, yesNo } from "./shared";
import type { DomainList, DomainRow, Provider, ProviderList } from "./types";

const dash = <span className="text-mute/60">–</span>;

const domainColumns: Column<DomainRow>[] = [
  { key: "domain", header: "Domain", value: (d) => d.domain },
  { key: "suggested", header: "Suggested", plain: true, value: (d) => d.suggested.label, cell: (d) => <Suggested action={d.suggested} project={d.project} /> },
  { key: "registrar", header: "Registrar", value: (d) => d.registrar },
  { key: "dns", header: "DNS at", value: (d) => d.dnsHost },
  { key: "renews", header: "Renews", value: (d) => d.expires, cell: (d) => (d.expires ? fmt.day(d.expires) : dash) },
  {
    key: "days",
    header: "Days left",
    value: (d) => d.daysLeft,
    align: "right",
    cell: (d) => (d.daysLeft == null ? dash : d.renewSoon ? <Status tone="warn">{d.daysLeft}</Status> : d.daysLeft),
  },
  { key: "auto", header: "Auto-renew", value: (d) => (d.autoRenew == null ? "" : d.autoRenew ? "On" : "Off") },
  { key: "state", header: "State", value: (d) => (d.expires ? d.state : "") },
  {
    key: "vercel",
    header: "Vercel project",
    value: (d) => d.vercelProject,
    cell: (d) => (d.vercelProject && d.vercelProjectId ? <Go to={`/vercel/${fmt.enc(d.vercelProjectId)}`}>{d.vercelProject}</Go> : dash),
  },
  { key: "project", header: "Local project", value: (d) => d.projectName, cell: (d) => <ProjectLink project={d.project} name={d.projectName} /> },
  { key: "records", header: "Records", value: (d) => (d.canEdit ? "Read and change" : d.canReadRecords ? "Read only" : "") },
  { key: "status", header: "At Vercel", value: (d) => (d.sources.includes("vercel") && !d.registrar ? d.status : "") },
  { key: "sources", header: "Reported by", value: (d) => d.sources.join(", ") },
];

function providerColumns(): Column<Provider>[] {
  return [
    { key: "name", header: "Provider", value: (p) => p.name },
    { key: "suggested", header: "Suggested", plain: true, value: (p) => p.suggested.label, cell: (p) => <Suggested action={p.suggested} /> },
    { key: "state", header: "State", value: (p) => p.stateLabel, cell: (p) => <StateWord state={p.state} label={p.stateLabel} /> },
    { key: "who", header: "Who", value: (p) => p.who },
    { key: "domains", header: "Domains", value: (p) => p.domains, align: "right" },
    { key: "needs", header: "Key needs", value: (p) => (p.usesKey ? p.fields.map((f) => f.label).join(", ") : "The vercel CLI sign-in") },
    { key: "edit", header: "Records", value: (p) => (p.canEdit ? "Read and change" : "Read only") },
    {
      key: "remove",
      header: "",
      plain: true,
      cell: (p) =>
        p.usesKey && p.ready ? (
          <ActionButton action={{ label: "Remove key", kind: "change", cmd: "dns.removeKey", args: { provider: p.id }, tone: "stop", refresh: ["dns", "accounts"] }} />
        ) : null,
    },
  ];
}

export function DnsScreen() {
  const [search, setSearch] = useSearchParams();
  const domains = useCall<DomainList>("dns.domains");
  const providers = useCall<ProviderList>("dns.providers");
  const d = domains.data;
  const rows = d?.domains ?? [];
  const list = providers.data?.providers ?? [];
  const asking = list.find((p) => p.usesKey && p.id === search.get("key")) ?? null;
  const soon = rows.filter((r) => r.renewSoon).length;
  // One missing key covers every domain at that provider, so it is asked for once, not on each row.
  const keyless = (d?.notRead ?? [])
    .filter((n) => n.usesKey)
    .map((n) => ({ ...n, count: rows.filter((r) => r.dnsHostId === n.provider || r.registrarId === n.provider).length }))
    .filter((n) => n.count > 0);
  const noKeys = list.length > 0 && list.filter((p) => p.usesKey).every((p) => !p.ready);

  return (
    <Page
      title="Domains and DNS"
      sub="Every domain across your registrars: where it is registered, where its DNS lives, when it renews and which project it serves."
      actions={[readAgain("dns.domains")]}
    >
      <Section
        title={d ? `${rows.length} domains` : "Domains"}
        note={
          d ? (
            <span>
              {soon ? `${soon} renew within 30 days · ` : null}
              <ReadNote at={d.readAt} cachedAt={d.cachedAt} />
            </span>
          ) : undefined
        }
      >
        {domains.isLoading ? (
          <Loading what="Asking each provider for your domains" />
        ) : domains.error ? (
          <Problem error={domains.error} retry={() => domains.refetch()} />
        ) : (
          <>
            {(d?.errors ?? []).map((e) => (
              <Problem key={e.provider} title={`${e.name} could not be read`} error={e.message} retry={() => domains.refetch()} />
            ))}
            {keyless.map((n) => (
              <div key={n.provider} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hair bg-act-soft/60 px-4 py-1.5">
                <ActionButton action={{ label: `Add ${n.name} API key`, kind: "nav", to: `/dns?key=${n.provider}`, tone: "primary" }} />
                <span>
                  {n.count === 1 ? "1 domain has its DNS" : `${n.count} domains have their DNS`} at {n.name}. With a key, MacBolt can show when they renew and change their records.
                </span>
              </div>
            ))}
            <DataTable
              rows={rows}
              columns={filled(rows, domainColumns).filter((c) => c.key !== "sources" || rows.some((r) => r.sources.join() !== rows[0].sources.join()))}
              rowKey={(r) => r.domain}
              rowTo={(r) => `/dns/${fmt.enc(r.domain)}`}
              tone={(r) => (r.renewSoon ? "warn" : undefined)}
              projectOf={(r) => r.project}
              empty={{
                title: noKeys ? "No domains yet: no provider key is stored" : "No provider reported any domains",
                body: noKeys ? "Add an API key for the registrar that holds your domains. Each provider below has an Add API key button." : undefined,
              }}
            />
          </>
        )}
      </Section>
      <Section title="Providers" note={<>Keys are kept in the macOS Keychain, service <Mono>dev.macbolt.operator</Mono></>}>
        {providers.isLoading ? (
          <Loading what="Checking which keys are stored" />
        ) : providers.error ? (
          <Problem error={providers.error} retry={() => providers.refetch()} />
        ) : (
          <DataTable
            rows={list}
            columns={filled(list, providerColumns())}
            rowKey={(p) => p.id}
            rowTo={(p) => (p.usesKey ? `/dns?key=${p.id}` : "/accounts/vercel")}
            tone={(p) => (p.state === "signed-out" || p.state === "unknown" ? "warn" : undefined)}
            searchable={false}
          />
        )}
      </Section>
      <KeyDialog provider={asking} onClose={() => setSearch({}, { replace: true })} />
    </Page>
  );
}
