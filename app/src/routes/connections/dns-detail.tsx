import { useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Actions, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Status, fmt, useCall,
  type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode,
} from "@/components/bolt";
import { filled } from "../filled";
import { RecordDialog } from "./record-dialog";
import { Anchor, ProjectLink, ProviderLink, Source, providerAccountTo, useFilters, useScrollToHash } from "./shared";
import type { DnsRecord, RecordList } from "./types";

const crumbs = [{ to: "/dns", label: "Domains and DNS" }];
const dash = <span className="text-mute/60">–</span>;

const publicColumns: Column<DnsRecord>[] = [
  { key: "name", header: "Name", value: (r) => r.name, mono: true },
  { key: "type", header: "Type", value: (r) => r.type },
  { key: "value", header: "Value", value: (r) => r.value, mono: true },
  { key: "for", header: "For", value: (r) => purpose(r) },
  { key: "ttl", header: "TTL", value: (r) => r.ttl, align: "right" },
  { key: "priority", header: "Priority", value: (r) => r.priority, align: "right" },
];

/** What a record is for, told from well-known values. Blank when MacBolt cannot tell. */
export function purpose(r: DnsRecord): string {
  const v = r.value.toLowerCase();
  if (r.type === "NS") return "Name server";
  if (r.type === "MX") return "Mail";
  if (v.includes("vercel") || v === "76.76.21.21" || r.name.startsWith("_vercel")) return "Vercel";
  if (r.type === "TXT" && (v.includes("v=spf1") || v.includes("v=dkim1") || v.includes("v=dmarc1") || r.name.startsWith("_dmarc") || r.name.includes("_domainkey"))) return "Mail";
  if (r.type === "TXT" && v.includes("verif")) return "Ownership check";
  if (r.type === "CAA") return "Certificates";
  return "";
}

export function DomainScreen() {
  const domain = fmt.dec(useParams().domain).toLowerCase();
  const navigate = useNavigate();
  const { get, set } = useFilters();
  const q = useCall<RecordList>("dns.records", { domain });
  const d = q.data;
  const row = d?.domain;
  const provider = d?.provider ?? null;
  const canEdit = !!d?.available && !!provider?.canEdit;
  const opened = get("record");
  const editing: DnsRecord | "new" | null = !canEdit || !opened ? null : opened === "new" ? "new" : (d?.records.find((r) => r.id === opened) ?? null);
  const here = `/dns/${fmt.enc(domain)}`;
  useScrollToHash(!!row);

  const recordColumns = useMemo<Column<DnsRecord>[]>(
    () => [
      { key: "name", header: "Name", value: (r) => r.name, mono: true },
      {
        key: "suggested",
        header: "Suggested",
        plain: true,
        value: (r) => (r.editable && canEdit ? "Edit" : ""),
        cell: (r) =>
          canEdit ? (
            <Actions
              actions={[{ label: "Edit", kind: "nav", to: `${here}?record=${fmt.enc(r.id)}`, disabled: !r.editable, reason: `MacBolt does not change ${r.type} records` }]}
            />
          ) : (
            dash
          ),
      },
      { key: "type", header: "Type", value: (r) => r.type },
      { key: "value", header: "Value", value: (r) => r.value, mono: true },
      { key: "ttl", header: "TTL", value: (r) => r.ttl, align: "right", cell: (r) => (r.ttl === 1 ? "Auto" : (r.ttl ?? dash)) },
      { key: "priority", header: "Priority", value: (r) => r.priority, align: "right" },
      { key: "for", header: "For", value: (r) => purpose(r) },
      { key: "notes", header: "Notes", value: (r) => r.notes },
      {
        key: "delete",
        header: "",
        plain: true,
        cell: (r) =>
          canEdit ? (
            <Actions
              actions={[{ label: "Delete", kind: "change", cmd: "dns.deleteRecord", args: { domain, id: r.id }, tone: "stop", refresh: ["dns"], disabled: !r.editable, reason: `MacBolt does not delete ${r.type} records` }]}
            />
          ) : null,
      },
    ],
    [canEdit, domain, here],
  );

  const flow = useMemo(() => {
    if (!row) return { nodes: [] as FlowNode[], edges: [] as FlowEdge[] };
    const apex = (d?.public ?? []).find((r) => r.name === "@" && (r.type === "A" || r.type === "ALIAS" || r.type === "CNAME"));
    const nodes: FlowNode[] = [
      row.registrar
        ? { id: "registrar", label: row.registrar, detail: row.expires ? `renews ${fmt.day(row.expires)}` : "registrar", tone: row.renewSoon ? "warn" : undefined, col: 0, row: 0 }
        : { id: "registrar", label: "Registrar not read", detail: "add its API key to see renewal", tone: "warn", col: 0, row: 0 },
      { id: "dns", label: row.dnsHost ?? "DNS host unknown", detail: `${row.nameservers.length} name servers`, col: 1, row: 0 },
      apex ? { id: "answer", label: apex.value, detail: `${apex.type} record for ${domain}`, col: 2, row: 0 } : { id: "answer", label: "No address record", detail: `${domain} does not resolve`, tone: "warn", col: 2, row: 0 },
    ];
    const edges: FlowEdge[] = [
      { from: "registrar", to: "dns" },
      { from: "dns", to: "answer" },
    ];
    if (row.vercelProject) {
      nodes.push({ id: "vercel", label: row.vercelProject, detail: "served by this Vercel project", tone: "go", col: 3, row: 0 });
      edges.push({ from: "answer", to: "vercel" });
      if (row.projectName) {
        nodes.push({ id: "local", label: row.projectName, detail: "deployed from this folder", col: 4, row: 0 });
        edges.push({ from: "vercel", to: "local" });
      }
    }
    return { nodes, edges };
  }, [row, d, domain]);

  if (q.isLoading) {
    return (
      <Page title={domain} crumbs={crumbs}>
        <Loading what="Reading this domain's records" />
      </Page>
    );
  }
  if (q.error || !d || !row) {
    return (
      <Page title={domain} crumbs={crumbs}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }

  // Where each box of the chain leads: a provider to its account record, the Vercel project and the folder to theirs, the answer to the public records.
  const pick = (node: string) => {
    if (node === "registrar") navigate(row.registrarId ? providerAccountTo(row.registrarId) : "/dns");
    else if (node === "dns") navigate(row.dnsHostId ? providerAccountTo(row.dnsHostId) : `${here}#public`);
    else if (node === "answer") navigate(`${here}#public`);
    else if (node === "vercel" && row.vercelProjectId) navigate(`/vercel/${fmt.enc(row.vercelProjectId)}`);
    else if (node === "local" && row.project) navigate(`/projects/${fmt.enc(row.project)}`);
  };

  const addKey: ActionDef | undefined = d.addKey && provider?.usesKey ? { label: `Add ${provider.name} API key`, kind: "nav", to: `/dns?key=${d.addKey}`, tone: "primary" } : undefined;
  const registrarWith = d.registrarWith ? <Mono>{d.registrarWith}</Mono> : undefined;
  const nsWith = row.nameserversWith ? <Mono>{row.nameserversWith}</Mono> : undefined;
  const providersWith = <Mono>{d.projectsWith ?? "vercel api '/v9/projects?limit=100'"}</Mono>;
  const fields: FieldRow[] = [
    {
      field: "Registrar",
      value: row.registrar ? <ProviderLink id={row.registrarId} name={row.registrar} /> : "Not read, so the renewal date is not known either",
      source: row.registrar ? registrarWith : <span>none of the stored keys is for its registrar</span>,
      action: !row.registrar && addKey ? addKey : undefined,
    },
    ...(!row.registrar
      ? []
      : [
          {
            field: "Renews",
            value: row.expires ? (
              <span>
                {fmt.day(row.expires)} {row.daysLeft != null ? <Status tone={row.renewSoon ? "warn" : "none"}>{row.daysLeft < 0 ? "expired" : `in ${row.daysLeft} days`}</Status> : null}
              </span>
            ) : (
              "The registrar did not say"
            ),
            source: registrarWith,
          },
          { field: "Auto-renew", value: row.autoRenew == null ? "Unknown" : row.autoRenew ? "On" : "Off", source: registrarWith },
        ]),
    { field: "DNS at", value: row.dnsHostId ? <ProviderLink id={row.dnsHostId} name={row.dnsHost} /> : (row.dnsHost ?? "Unknown"), source: nsWith },
    { field: "Name servers", value: row.nameservers.length ? <Mono>{row.nameservers.join(", ")}</Mono> : "None reported", source: nsWith },
    ...(row.status ? [{ field: "Status", value: row.status, source: registrarWith ?? <span className="flex flex-wrap gap-x-2">{row.sources.map((s) => <ProviderLink key={s} id={s} />)}</span> }] : []),
    {
      field: "Vercel project",
      value: row.vercelProjects.length ? (
        <span className="flex flex-wrap gap-x-3">
          {row.vercelProjects.map((v) => (
            <Go key={v.id} to={`/vercel/${fmt.enc(v.id)}`}>
              {v.name}
            </Go>
          ))}
        </span>
      ) : row.projectsRead === false ? (
        "Not known: the Vercel projects were not read"
      ) : (
        "No Vercel project uses this domain"
      ),
      source: providersWith,
    },
    {
      field: "Local project",
      value: row.project ? <ProjectLink project={row.project} name={row.projectName} /> : row.projectsRead === false ? "Not known" : "None linked",
      source: row.linkSource ? <Source of={row.linkSource} project={row.project} /> : row.project ? <Mono>.vercel/project.json</Mono> : undefined,
    },
    {
      field: "Reported by",
      value: (
        <span className="flex flex-wrap gap-x-3">
          {row.sources.map((s) => (
            <ProviderLink key={s} id={s} />
          ))}
        </span>
      ),
      source: <Mono>dns.domains</Mono>,
    },
  ];
  const pageActions: ActionDef[] = [
    ...(canEdit ? [{ label: "Add record", kind: "nav", to: `${here}?record=new`, tone: "primary" } as ActionDef] : addKey ? [addKey] : []),
    { label: "Read again", kind: "change", cmd: "dns.domains", args: { refresh: true } },
  ];

  return (
    <Page
      title={row.domain}
      sub={`${row.registrar ? `Registered at ${row.registrar}` : "Registrar not read"}, DNS at ${row.dnsHost ?? "an unknown host"}.`}
      crumbs={crumbs}
      actions={pageActions}
    >
      <Section title="Domain" note={`Read ${fmt.ago(d.readAt)}`}>
        <FieldTable rows={fields} />
      </Section>
      <Section title="From registrar to project" note="Pick a box to go to it">
        <Flow nodes={flow.nodes} edges={flow.edges} height={160} onPick={pick} />
      </Section>
      <Anchor id="records">
        <Section
          title={provider ? `Records at ${provider.name}` : "Records"}
          note={
            d.available ? (
              <span>
                {`${d.records.length} records${canEdit ? " · changes are sent after you confirm" : provider?.whyNot ? " · read only" : ""}`}
                {d.recordsWith ? (
                  <>
                    {" · "}
                    <Mono>{d.recordsWith}</Mono>
                  </>
                ) : null}
              </span>
            ) : undefined
          }
        >
          {d.available ? (
            <>
              {provider && !provider.canEdit && provider.whyNot ? <div className="border-b border-hair px-4 py-1.5 text-xs text-mute">{provider.whyNot}</div> : null}
              <DataTable id="dns.records"
                rows={d.records}
                columns={filled(d.records, recordColumns)}
                rowKey={(r) => r.id}
                rowTo={canEdit ? (r) => (r.editable ? `${here}?record=${fmt.enc(r.id)}` : undefined) : undefined}
                initialSort={{ key: "name" }}
                empty={{
                  title: `${provider?.name ?? "The provider"} has no records for ${row.domain}`,
                  action: canEdit ? { label: "Add record", kind: "nav", to: `${here}?record=new`, tone: "primary" } : undefined,
                }}
              />
            </>
          ) : (
            <Empty title={d.reason ?? "The records could not be read"} body={d.fix ?? undefined} action={addKey} />
          )}
        </Section>
      </Anchor>
      <Anchor id="public">
        <Section title="What the public DNS answers now" note={<Mono>{d.publicWith}</Mono>}>
          <DataTable id="dns.public"
            rows={d.public}
            columns={filled(d.public, publicColumns)}
            rowKey={(r) => r.id}
            searchable={false}
            empty={{ title: `${row.domain} has no public records`, body: "The domain does not resolve, or this Mac is offline." }}
          />
        </Section>
      </Anchor>
      {provider && canEdit ? <RecordDialog domain={row.domain} provider={provider} record={editing} onClose={() => set({ record: null }, true)} /> : null}
    </Page>
  );
}
