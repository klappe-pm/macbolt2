import { DataTable, Go, Mono, Page, useCall, fmt, type Column } from "@/components/bolt";
import { filled } from "../filled";
import { FileRef, Gate, Section, SuggestedCell, SYNC_ACTIONS, dash, useHashScroll, useTabs } from "./shared";
import type { Model, Models } from "./types";

const modelTo = (m: Model) => `/config/item/models/${fmt.enc(m.id)}`;
const agentTo = (name: string) => `/config/item/agents/${fmt.enc(name)}`;
const usd = (n: number | null) => (n == null ? dash : `$${n}`);

/**
 * The catalog's `last_verified`: a bare date is a day on this Mac's calendar (read as UTC midnight it would
 * show the day before west of UTC), a full time is shown as an age, anything else as written.
 */
const verified = (s: string) => (!s ? dash : /^\d{4}-\d{2}-\d{2}$/.test(s) ? fmt.day(s) : Number.isNaN(new Date(s).getTime()) ? s : fmt.ago(s));

const columns: Column<Model>[] = [
  { key: "name", header: "Model", value: (m) => m.name, cell: (m) => <Go to={modelTo(m)}>{m.name}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (m) => <SuggestedCell suggested={m.suggested} /> },
  { key: "provider", header: "Provider", value: (m) => m.provider },
  { key: "modelId", header: "Id", value: (m) => m.modelId, mono: true },
  { key: "status", header: "Status", value: (m) => m.status },
  { key: "contextWindow", header: "Context", value: (m) => m.contextWindow, cell: (m) => fmt.count(m.contextWindow) || dash, align: "right" },
  { key: "maxOutput", header: "Output", value: (m) => m.maxOutput, cell: (m) => fmt.count(m.maxOutput) || dash, align: "right" },
  { key: "inputPerMtok", header: "In $/M", value: (m) => m.inputPerMtok, cell: (m) => (m.free ? "Free" : usd(m.inputPerMtok)), align: "right" },
  { key: "outputPerMtok", header: "Out $/M", value: (m) => m.outputPerMtok, cell: (m) => (m.free ? "Free" : usd(m.outputPerMtok)), align: "right" },
  { key: "efforts", header: "Effort", value: (m) => m.efforts },
  {
    key: "usedByAgents",
    header: "Used by",
    value: (m) => (m.usedByAgents ?? []).length || null,
    align: "right",
    cell: (m) => {
      const agents = m.usedByAgents ?? [];
      if (!agents.length) return dash;
      if (agents.length === 1) return <Go to={agentTo(agents[0])}>{agents[0]}</Go>;
      return <Go to={modelTo(m)}>{agents.length} agents</Go>;
    },
  },
  { key: "aliases", header: "Aliases", value: (m) => (m.aliases ?? []).length || null, align: "right", cell: (m) => ((m.aliases ?? []).length ? <Go to="#aliases">{m.aliases.length}</Go> : dash), hideBlank: true },
  { key: "lastVerified", header: "Verified", value: (m) => m.lastVerified, cell: (m) => verified(m.lastVerified) },
  { key: "source", header: "Source", value: (m) => m.source, cell: (m) => <FileRef rel={m.sourceRel}><Mono>{m.source}</Mono></FileRef> },
];

/** The model catalog the runtimes and agents choose from. */
export function ModelsScreen() {
  const tabs = useTabs();
  const q = useCall<Models>("config.inventory", { kind: "models" });
  useHashScroll(q.data);
  return (
    <Page title="Configuration" sub="The models agents can run on, with their limits and prices, from the catalog in the source." tabs={tabs} actions={SYNC_ACTIONS}>
      <Gate q={q}>
        {(m) => (
          <>
            <Section title={`${m.options.length} models`} note={<FileRef rel="models/index.json">{m.source}</FileRef>}>
              <DataTable
                rows={m.options}
                columns={filled(m.options, columns)}
                rowKey={(r) => r.id}
                rowTo={modelTo}
                initialSort={{ key: "provider" }}
                id="config.models"
                empty={{ title: "No models in the catalog", body: "Add a provider file under models/ in the source and list it in models/index.json." }}
              />
            </Section>
            <Section title={`${m.aliases} aliases`} note="short names in models/index.json that stand for one or more models">
              <div id="aliases" />
              <DataTable id="config.modelAliases"
                rows={m.aliasList ?? []}
                columns={[
                  { key: "alias", header: "Alias", value: (a) => a.alias },
                  {
                    key: "models",
                    header: "Stands for",
                    value: (a) => a.models.length,
                    align: "right",
                    cell: (a) => {
                      const found = a.models.map((id) => m.options.find((o) => o.id === id)).filter((o): o is Model => !!o);
                      if (found.length === 1) return <Go to={modelTo(found[0])}>{found[0].name}</Go>;
                      if (!found.length) return <Mono>{a.models.join(", ") || "nothing in the catalog"}</Mono>;
                      return `${found.length} models`;
                    },
                  },
                ]}
                rowKey={(a) => a.alias}
                rowTo={(a) => {
                  const one = m.options.find((o) => a.models.length === 1 && o.id === a.models[0]);
                  return one ? modelTo(one) : undefined;
                }}
                searchable={false}
                empty={{ title: "No aliases", body: "Add an aliases table to models/index.json to name a model by a short word." }}
              />
            </Section>
          </>
        )}
      </Gate>
    </Page>
  );
}
