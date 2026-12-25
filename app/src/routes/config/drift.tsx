import { useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { DataTable, DiffView, Empty, FieldTable, Flow, Go, Mono, Page, Tag, useCall, fmt, type ActionDef, type Column, type FlowNode, type Tone } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { HistorySection } from "./editor";
import { Gate, Section, StateTag, SuggestedCell, rowTone, stateWord, varied } from "./shared";
import type { DriftDetail, DriftItem, DriftList, Resolution } from "./types";

const TIER_TONE: Record<string, Tone> = { warn: "warn", decide: "warn", block: "stop", ok: "go" };
const TIER_WORD: Record<string, string> = { warn: "Warn", decide: "Decide", block: "Block", ok: "Clear" };
const driftTo = (id: string) => `/drift/${fmt.enc(id)}`;

export function resolveAction(item: { id: string; name: string }, r: Resolution, primary = false): ActionDef {
  return {
    label: r.label,
    kind: "change",
    cmd: "drift.resolve",
    args: { id: item.id, how: r.how },
    tone: primary ? "primary" : r.destructive ? "stop" : "plain",
    refresh: ["drift", "config"],
  };
}

function suggestedFor(i: DriftItem) {
  const r = i.resolutions.find((x) => x.how === i.suggested.how);
  if (r) return <SuggestedCell suggested={i.suggested} extra={resolveAction(i, r, true)} />;
  return <SuggestedCell suggested={i.suggested} />;
}

const columns: Column<DriftItem>[] = [
  { key: "name", header: "Item", value: (i) => i.name, cell: (i) => <Go to={driftTo(i.id)}>{i.name}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: suggestedFor },
  { key: "kind", header: "Kind", value: (i) => i.kindLabel },
  { key: "scope", header: "Scope", value: (i) => i.scopeName },
  { key: "state", header: "State", value: (i) => stateWord(i.state), cell: (i) => <StateTag state={i.state} /> },
  { key: "since", header: "Since", value: (i) => i.since, cell: (i) => fmt.ago(i.since) },
  { key: "tier", header: "Tier", value: (i) => TIER_WORD[i.tier], cell: (i) => <Tag tone={TIER_TONE[i.tier]}>{TIER_WORD[i.tier]}</Tag> },
  { key: "differs", header: "Differs", value: (i) => i.differs },
  { key: "source", header: "Source", value: (i) => i.source ?? "", mono: true },
  { key: "loaded", header: "Loaded from", value: (i) => i.loaded ?? "", mono: true },
];

/** Every row here has drifted, so only the ones that stand out are tinted: due, blocking, edited here, or not in source. */
const itemTone = (i: DriftItem): Tone | undefined => (i.tier === "decide" || i.tier === "block" ? TIER_TONE[i.tier] : i.state === "missing" ? undefined : rowTone(i.state));

/** What needs a decision first; what the next sync simply delivers last. */
const ORDER = ["drifted", "unmanaged", "missing"];
const byNeed = (a: DriftItem, b: DriftItem) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.ageDays - a.ageDays;

/** One row per kind, with how many of it are in each state. */
function byKind(d: DriftList) {
  const out = new Map<string, { kind: string; kindLabel: string; total: number; drifted: number; missing: number; unmanaged: number }>();
  for (const s of d.summary) {
    const row = out.get(s.kind) ?? { kind: s.kind, kindLabel: s.kindLabel, total: 0, drifted: 0, missing: 0, unmanaged: 0 };
    row.total += s.count;
    if (s.state === "drifted" || s.state === "missing" || s.state === "unmanaged") row[s.state] += s.count;
    out.set(s.kind, row);
  }
  return [...out.values()].sort((a, b) => b.drifted - a.drifted || b.unmanaged - a.unmanaged || b.total - a.total);
}

const days = (n: number) => (n <= 0 ? "as soon as it is found" : `${n} ${n === 1 ? "day" : "days"} after it is found`);

/** `/drift`: everything a runtime loads that differs from its source. */
export function DriftScreen() {
  const q = useCall<DriftList>("drift.list");
  const [filter, setFilter] = useState<string | null>(null);
  const d = q.data;
  const rows = useMemo(() => (d?.items ?? []).filter((i) => !filter || `kind:${i.kind}` === filter || `scope:${i.scope}` === filter).sort(byNeed), [d, filter]);
  return (
    <Page
      title="Drift"
      sub="What your agents load that differs from its source. Compare, then keep one side."
      actions={[{ label: "Preview sync", kind: "nav", to: "/config/sync", tone: "primary" }, { label: "Configuration", kind: "nav", to: "/config" }]}
    >
      <Gate q={q}>
        {(data) =>
          data.items.length === 0 ? (
            <Empty title="Nothing has drifted" body="Every skill, rule, hook, server and instruction file on this Mac matches the source." action={{ label: "Open Configuration", kind: "nav", to: "/config" }} />
          ) : (
            <>
              <Section
                title={`${data.counts.drifted} drifted, ${data.counts.missing} missing, ${data.counts.unmanaged} unmanaged`}
                note={
                  <>
                    <span>overall</span>
                    <Tag tone={TIER_TONE[data.tier]}>{TIER_WORD[data.tier]}</Tag>
                    {filter ? (
                      <Button size="xs" variant="outline" onClick={() => setFilter(null)}>
                        Show all {data.items.length}
                      </Button>
                    ) : null}
                  </>
                }
              >
                <DataTable
                  rows={byKind(data)}
                  columns={[
                    { key: "kindLabel", header: "Kind", value: (s) => s.kindLabel },
                    { key: "drifted", header: "Drifted", value: (s) => s.drifted || null, align: "right" },
                    { key: "unmanaged", header: "Unmanaged", value: (s) => s.unmanaged || null, align: "right" },
                    { key: "missing", header: "Missing", value: (s) => s.missing || null, align: "right" },
                    { key: "total", header: "Items", value: (s) => s.total, align: "right" },
                  ]}
                  rowKey={(s) => s.kind}
                  onRowClick={(s) => setFilter(filter === `kind:${s.kind}` ? null : `kind:${s.kind}`)}
                  tone={(s) => (filter === `kind:${s.kind}` ? "act" : undefined)}
                  searchable={false}
                />
              </Section>
              <Section title={filter ? `${rows.length} of ${data.items.length} items` : `${data.items.length} items`} note="drifted first · click a kind above or a scope below to narrow it">
                <DataTable
                  rows={rows}
                  key={filter ?? "all"}
                  columns={varied(data.items, columns, ["tier", "since"])}
                  rowKey={(i) => i.id}
                  rowTo={(i) => driftTo(i.id)}
                  tone={itemTone}
                  projectOf={(i) => i.project}
                  empty={{ title: "Nothing matches this filter" }}
                />
              </Section>
              <Section title="By scope" note="click a scope to narrow the list">
                <DataTable
                  rows={data.byScope}
                  columns={[
                    { key: "scopeName", header: "Scope", value: (s) => s.scopeName },
                    { key: "total", header: "Items", value: (s) => s.total, align: "right" },
                    { key: "drifted", header: "Drifted", value: (s) => s.drifted || null, align: "right" },
                    { key: "missing", header: "Missing", value: (s) => s.missing || null, align: "right" },
                    { key: "unmanaged", header: "Unmanaged", value: (s) => s.unmanaged || null, align: "right" },
                  ]}
                  rowKey={(s) => s.scope}
                  onRowClick={(s) => setFilter(filter === `scope:${s.scope}` ? null : `scope:${s.scope}`)}
                  tone={(s) => (filter === `scope:${s.scope}` ? "act" : undefined)}
                  initialSort={{ key: "total", desc: true }}
                  searchable={false}
                />
              </Section>
              <Section title="Tiers" note={data.policySource}>
                <FieldTable
                  rows={data.policy.map((t) => ({
                    field: TIER_WORD[t.tier] ?? t.tier,
                    value: `${days(t.minAgeDays)}; the whole list once ${t.minItems} ${t.minItems === 1 ? "item is" : "items are"} that old`,
                  }))}
                />
              </Section>
            </>
          )
        }
      </Gate>
    </Page>
  );
}

/** What a way to settle it leaves behind, in the words the row ends with. */
function outcome(d: DriftDetail, how: string): { label: string; detail: string } {
  const loaded = d.loaded ?? d.scopeName;
  if (how === "take-source") return { label: d.state === "missing" ? "Loaded copy is added" : d.state === "unmanaged" ? "Loaded copy is removed" : "Loaded copy is replaced", detail: loaded };
  if (how === "keep-local") return { label: "Source is replaced", detail: d.sourceRel ?? "" };
  // Adopting something the source already holds only switches it on for this scope.
  return d.sourceRel ? { label: "Switched on in source", detail: `for ${d.scopeName}; no file is copied` } : { label: "Source gains it", detail: "later syncs deliver it" };
}

/** One left-to-right row per way that is open for this item. */
function waysToSettle(d: DriftDetail) {
  const nodes: FlowNode[] = [];
  const edges: { from: string; to: string }[] = [];
  d.resolutions.forEach((r, row) => {
    const fromSource = r.how === "take-source";
    const end = outcome(d, r.how);
    nodes.push(
      fromSource ? { id: `${row}a`, label: "Source", detail: d.sourceRel ?? "does not have it", col: 0, row } : { id: `${row}a`, label: "Loaded copy", detail: d.loaded ?? d.scopeName, col: 0, row },
      { id: `${row}b`, label: r.label, detail: r.explains, tone: fromSource ? "go" : "act", col: 1, row },
      { id: `${row}c`, label: end.label, detail: end.detail, tone: "warn", col: 2, row },
    );
    edges.push({ from: `${row}a`, to: `${row}b` }, { from: `${row}b`, to: `${row}c` });
  });
  return { nodes, edges, height: 50 + d.resolutions.length * 80 };
}

/** `/drift/:id`: one item, both sides, and the ways to settle it. */
export function DriftDetailScreen() {
  const id = fmt.dec(useParams().id);
  const q = useCall<DriftDetail>("drift.get", { id });
  const d = q.data;
  const actions: ActionDef[] = (d?.resolutions ?? []).map((r, i) => resolveAction(d!, r, i === 0));
  return (
    <Page title={d?.name ?? "Drift item"} sub={d?.detail || undefined} crumbs={[{ to: "/drift", label: "Drift" }]} actions={[...actions, ...(d?.optionTo ? [{ label: "Open in Configuration", kind: "nav" as const, to: d.optionTo }] : [])]}>
      <Gate q={q}>
        {(data) => (
          <>
            <Section title={data.kindLabel} note={<Tag tone={TIER_TONE[data.tier]}>{TIER_WORD[data.tier]}</Tag>}>
              <FieldTable
                rows={[
                  { field: "State", value: <StateTag state={data.state} /> },
                  { field: "Scope", value: data.scopeName, source: data.project ?? "this Mac" },
                  { field: "Differs", value: data.differs || "Not measured" },
                  { field: "Since", value: `${fmt.dateTime(data.since)} (${fmt.ago(data.since)})`, source: "first seen by MacBolt" },
                  { field: "Loaded from", value: data.loaded ? <Mono>{data.loaded}</Mono> : "Not loaded" },
                  { field: "Source", value: data.source ? <Mono>{data.source}</Mono> : "Not in source", source: data.sourceRel ?? undefined },
                  ...data.resolutions.map((r, i) => ({ field: r.label, value: r.explains, source: r.destructive ? "asks first" : "safe", action: resolveAction(data, r, i === 0) })),
                ]}
              />
              {data.resolutions.length === 0 ? <Empty title="Settle this one by hand" body="MacBolt has no safe automatic step for it. Edit the source file that declares it, or remove the loaded copy yourself." /> : null}
            </Section>
            {data.resolutions.length ? <Section title="Ways to settle it">
              <Flow {...waysToSettle(data)} />
            </Section> : null}
            <Section title="Loaded and source">
              {data.note ? <p className="border-b border-hair px-4 py-1 text-xs text-mute">{data.note}</p> : null}
              {data.left != null || data.right != null ? (
                <DiffView left={data.left ?? ""} right={data.right ?? ""} leftLabel={`Loaded: ${data.loaded ?? "nothing"}`} rightLabel={`Source: ${data.source ?? "nothing"}`} language={data.language} />
              ) : (
                <Empty title="No text to compare" body={data.note ?? data.detail} />
              )}
            </Section>
            {data.files.length ? (
              <Section title={`Files: ${data.files.length}`} note={`${data.files.filter((f) => f.state !== "in sync").length} differ`}>
                <DataTable
                  rows={data.files}
                  columns={[
                    { key: "path", header: "File", value: (f) => f.path, mono: true },
                    { key: "state", header: "State", value: (f) => stateWord(f.state), cell: (f) => <StateTag state={f.state} /> },
                    { key: "size", header: "Size", value: (f) => f.size, cell: (f) => fmt.bytes(f.size), align: "right" },
                  ]}
                  rowKey={(f) => f.path}
                  rowTo={() => data.optionTo ?? undefined}
                />
              </Section>
            ) : null}
            <HistorySection history={data.history} of={data.sourceRel ?? data.name} to={data.optionTo ?? undefined} />
          </>
        )}
      </Gate>
    </Page>
  );
}
