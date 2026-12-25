import { DataTable, Go, Mono, Page, useCall, fmt, type Column } from "@/components/bolt";
import { filled } from "../filled";
import { Gate, Section, SuggestedCell, SYNC_ACTIONS, useTabs } from "./shared";
import type { Model, Models } from "./types";

const modelTo = (m: Model) => `/config/item/models/${fmt.enc(m.id)}`;
const dash = <span className="text-mute/60">–</span>;
const usd = (n: number | null) => (n == null ? "" : `$${n}`);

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
  { key: "usedBy", header: "Used by", value: (m) => m.usedBy },
  { key: "lastVerified", header: "Verified", value: (m) => m.lastVerified },
  { key: "source", header: "Source", value: (m) => m.source, cell: (m) => <Mono>{m.source}</Mono> },
];

/** The model catalog the runtimes and agents choose from. */
export function ModelsScreen() {
  const tabs = useTabs();
  const q = useCall<Models>("config.inventory", { kind: "models" });
  return (
    <Page title="Configuration" sub="The models agents can run on, with their limits and prices, from the catalog in the source." tabs={tabs} actions={SYNC_ACTIONS}>
      <Gate q={q}>
        {(m) => (
          <Section title={`${m.options.length} models`} note={`${m.aliases} aliases · ${m.source}`}>
            <DataTable
              rows={m.options}
              columns={filled(m.options, columns)}
              rowKey={(r) => r.id}
              rowTo={modelTo}
              initialSort={{ key: "provider" }}
              empty={{ title: "No models in the catalog", body: "Add a provider file under models/ in the source and list it in models/index.json." }}
            />
          </Section>
        )}
      </Gate>
    </Page>
  );
}
