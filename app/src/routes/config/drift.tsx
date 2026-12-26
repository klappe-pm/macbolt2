import { useMemo } from "react";
import { useParams } from "react-router-dom";
import { ActionButton, DataTable, DiffView, Empty, FieldTable, Flow, Go, Mono, Page, Tag, useCall, fmt, type ActionDef, type Column, type FlowNode, type Tone } from "@/components/bolt";
import { HistorySection } from "./editor";
import { CountFilter, FileRef, Gate, PathLink, ScopeName, Section, StateTag, SuggestedCell, hasFileRecord, openFile, rowTone, stateWord, useFilter, varied } from "./shared";
import type { DriftDetail, DriftItem, DriftList, Resolution, StratarcReport } from "./types";

const TIER_TONE: Record<string, Tone> = { warn: "warn", decide: "warn", block: "stop", ok: "go" };
const TIER_WORD: Record<string, string> = { warn: "Warn", decide: "Decide", block: "Block", ok: "Clear" };
const driftTo = (id: string) => `/drift/${fmt.enc(id)}`;

/**
 * One way to settle an item, as the action that runs it. Taking the source needs the sync engine; without
 * it the button says so instead of running a step that would do nothing.
 */
export function resolveAction(item: { id: string; name: string }, r: Resolution, primary = false, engineAvailable = true): ActionDef {
  const needsEngine = r.how === "take-source" && !engineAvailable;
  // A full sync the core already knows is refused would run a minute and then fail, so it is not offered.
  const refused = !needsEngine && r.how === "take-source" && !!r.refused;
  return {
    label: r.label,
    kind: "change",
    cmd: "drift.resolve",
    args: { id: item.id, how: r.how },
    tone: primary ? "primary" : r.destructive ? "stop" : "plain",
    refresh: ["drift", "config"],
    disabled: needsEngine || refused,
    reason: needsEngine ? "The stratarc sync engine is not installed on this Mac, so nothing can be copied from the source." : refused ? (r.refused ?? undefined) : undefined,
  };
}

function suggestedFor(i: DriftItem, engineAvailable: boolean) {
  const r = i.resolutions.find((x) => x.how === i.suggested.how);
  if (r) return <SuggestedCell suggested={i.suggested} extra={resolveAction(i, r, true, engineAvailable)} />;
  return <SuggestedCell suggested={i.suggested} />;
}

const columns = (engineAvailable: boolean): Column<DriftItem>[] => [
  { key: "name", header: "Item", value: (i) => i.name, cell: (i) => <Go to={driftTo(i.id)}>{i.name}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (i) => suggestedFor(i, engineAvailable) },
  { key: "kind", header: "Kind", value: (i) => i.kindLabel },
  { key: "scope", header: "Scope", value: (i) => i.scopeName, cell: (i) => <ScopeName name={i.scopeName} project={i.project} /> },
  { key: "state", header: "State", value: (i) => stateWord(i.state), cell: (i) => <StateTag state={i.state} /> },
  { key: "since", header: "Since", value: (i) => i.since, cell: (i) => fmt.ago(i.since) },
  { key: "tier", header: "Tier", value: (i) => TIER_WORD[i.tier], cell: (i) => <Tag tone={TIER_TONE[i.tier]}>{TIER_WORD[i.tier]}</Tag> },
  { key: "differs", header: "Differs", value: (i) => i.differs },
  { key: "rules", header: "Stratarc rule", value: (i) => i.rules?.join(", ") ?? "", cell: (i) => (i.rules?.length ? <Mono>{i.rules.join(", ")}</Mono> : null) },
  { key: "hint", header: "What to do", value: (i) => i.hint ?? "" },
  { key: "source", header: "Source", value: (i) => i.source ?? "", cell: (i) => (i.source ? <FileRef rel={i.sourceRel}><Mono>{i.source}</Mono></FileRef> : null) },
  { key: "loaded", header: "Loaded from", value: (i) => i.loaded ?? "", cell: (i) => (i.loaded ? <FileRef path={i.loaded} /> : null) },
];

/** Every row here has drifted, so only the ones that stand out are tinted: due, blocking, edited here, or not in source. */
const itemTone = (i: DriftItem): Tone | undefined => (i.tier === "decide" || i.tier === "block" ? TIER_TONE[i.tier] : i.state === "missing" || i.state === "finding" ? undefined : rowTone(i.state));

/** What needs a decision first; what the next sync simply delivers last. */
const ORDER = ["drifted", "unmanaged", "finding", "missing"];

const findings = (n: number) => `${n} ${n === 1 ? "finding" : "findings"}`;
const byNeed = (a: DriftItem, b: DriftItem) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.ageDays - a.ageDays;

/** One row per kind, with how many of it are in each state. */
function byKind(d: DriftList) {
  const out = new Map<string, { kind: string; kindLabel: string; total: number; drifted: number; missing: number; unmanaged: number; finding: number }>();
  for (const s of d.summary) {
    const row = out.get(s.kind) ?? { kind: s.kind, kindLabel: s.kindLabel, total: 0, drifted: 0, missing: 0, unmanaged: 0, finding: 0 };
    row.total += s.count;
    if (s.state === "drifted" || s.state === "missing" || s.state === "unmanaged" || s.state === "finding") row[s.state] += s.count;
    out.set(s.kind, row);
  }
  return [...out.values()].sort((a, b) => b.drifted - a.drifted || b.unmanaged - a.unmanaged || b.total - a.total);
}

type KindRow = ReturnType<typeof byKind>[number];
type ScopeRow = DriftList["byScope"][number];

/** The tiers file from before drift.json, for an answer that does not name one. */
const OLD_POLICY = "workbench/control-plane/drift-policy.json";

const days = (n: number) => (n <= 0 ? "as soon as it is found" : `${n} ${n === 1 ? "day" : "days"} after it is found`);

/** A count in a summary cell that narrows the list to those rows. */
function CountLink({ n, to }: { n: number; to: string }) {
  if (!n) return null;
  return <Go to={to}>{n}</Go>;
}

/**
 * What Stratarc did not answer, and the step that mends it. The list below it holds only MacBolt's own
 * items then, so this is said above any count.
 */
function StratarcNotice({ report }: { report: StratarcReport | undefined }) {
  if (!report || report.state === "ok") return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b border-hair bg-warn-soft/70 px-4 py-1.5">
      <span className="font-semibold">{report.reason}</span>
      <span className="text-xs text-mute">{report.fix}</span>
      {report.state === "old" || report.state === "missing" ? (
        <>
          <span className="flex-1" />
          <ActionButton action={{ label: "Open Settings", kind: "nav", to: "/settings" }} />
        </>
      ) : null}
    </div>
  );
}

/** How often the list is read again while a Stratarc check is running. */
const CHECKING_MS = 3000;

/** `/drift`: everything a runtime loads that differs from its source, and what the Stratarc rules found. The filters (`?kind=`, `?scope=`, `?state=`, `?tier=`) live in the address. */
export function DriftScreen() {
  const q = useCall<DriftList>("drift.list", {}, { refetchInterval: (query) => (query.state.data?.stratarc?.refreshing ? CHECKING_MS : false) });
  const [kind, setKind, kindTo] = useFilter("kind");
  const [scope, setScope, scopeTo] = useFilter("scope");
  const [state, setState] = useFilter("state");
  // A row of the Tiers table (config.driftPolicy) sends ?tier=warn, decide or block.
  const [tier] = useFilter("tier");
  const d = q.data;
  const rows = useMemo(
    () => (d?.items ?? []).filter((i) => (!kind || i.kind === kind) && (!scope || i.scope === scope) && (!state || i.state === state) && (!tier || i.tier === tier)).sort(byNeed),
    [d, kind, scope, state, tier],
  );
  const filtered = !!(kind || scope || state || tier);
  /** A link to the list narrowed by one kind and one state, keeping the scope. */
  const kindState = (k: string, s: string | null) => {
    const p = new URLSearchParams();
    p.set("kind", k);
    if (s) p.set("state", s);
    if (scope) p.set("scope", scope);
    return `/drift?${p.toString()}`;
  };
  const scopeState = (sc: string, s: string | null) => {
    const p = new URLSearchParams();
    p.set("scope", sc);
    if (s) p.set("state", s);
    if (kind) p.set("kind", kind);
    return `/drift?${p.toString()}`;
  };
  return (
    <Page
      title="Drift"
      sub="What your agents load that differs from its source, and what Stratarc's rules found."
      actions={[{ label: "Preview sync", kind: "nav", to: "/config/sync", tone: "primary" }, { label: "Configuration", kind: "nav", to: "/config" }]}
    >
      <Gate q={q}>
        {(data) =>
          data.items.length === 0 && data.stratarc && data.stratarc.state !== "ok" ? (
            <>
              <StratarcNotice report={data.stratarc} />
              <Empty title="Only part of the check was done" body="What MacBolt compares itself matches the source. Stratarc's rules were not checked, so there may be drift that is not shown." action={{ label: "Open Configuration", kind: "nav", to: "/config" }} />
            </>
          ) : data.items.length === 0 ? (
            <Empty title="Nothing has drifted" body="Every skill, rule, hook, server and instruction file on this Mac matches the source." action={{ label: "Open Configuration", kind: "nav", to: "/config" }} />
          ) : (
            <>
              <StratarcNotice report={data.stratarc} />
              <Section
                title={`${data.counts.drifted} drifted, ${data.counts.missing} missing, ${data.counts.unmanaged} unmanaged${data.counts.findings ? `, ${findings(data.counts.findings)}` : ""}`}
                note={
                  <>
                    <span className="inline-flex flex-wrap items-center gap-1">
                      <CountFilter n={data.counts.drifted} label="drifted" value="drifted" current={state} set={setState} />
                      <CountFilter n={data.counts.missing} label="missing" value="missing" current={state} set={setState} />
                      <CountFilter n={data.counts.unmanaged} label="unmanaged" value="unmanaged" current={state} set={setState} />
                      <CountFilter n={data.counts.findings ?? 0} label={data.counts.findings === 1 ? "finding" : "findings"} value="finding" current={state} set={setState} />
                    </span>
                    <span>overall</span>
                    <Tag tone={TIER_TONE[data.tier]}>{TIER_WORD[data.tier]}</Tag>
                    {!data.engineAvailable ? <Tag tone="warn">Sync engine not installed</Tag> : null}
                    {data.stratarc?.state === "ok" ? <span>{data.stratarc.refreshing ? "Stratarc is checking again" : `Stratarc checked ${fmt.ago(data.stratarc.checkedAt)}`}</span> : null}
                    {filtered ? <ActionButton action={{ label: `Show all ${data.items.length}`, kind: "nav", to: "/drift" }} /> : null}
                  </>
                }
              >
                <DataTable id="drift.kinds"
                  rows={byKind(data)}
                  columns={[
                    { key: "kindLabel", header: "Kind", value: (s) => s.kindLabel, cell: (s) => <Go to={kindTo(kind === s.kind ? null : s.kind)}>{s.kindLabel}</Go> },
                    { key: "drifted", header: "Drifted", value: (s) => s.drifted || null, align: "right", cell: (s) => <CountLink n={s.drifted} to={kindState(s.kind, "drifted")} /> },
                    { key: "unmanaged", header: "Unmanaged", value: (s) => s.unmanaged || null, align: "right", cell: (s) => <CountLink n={s.unmanaged} to={kindState(s.kind, "unmanaged")} /> },
                    { key: "missing", header: "Missing", value: (s) => s.missing || null, align: "right", cell: (s) => <CountLink n={s.missing} to={kindState(s.kind, "missing")} /> },
                    ...(data.counts.findings ? [{ key: "finding", header: "Findings", value: (s: KindRow) => s.finding || null, align: "right" as const, cell: (s: KindRow) => <CountLink n={s.finding} to={kindState(s.kind, "finding")} /> }] : []),
                    { key: "total", header: "Items", value: (s) => s.total, align: "right", cell: (s) => <CountLink n={s.total} to={kindState(s.kind, null)} /> },
                  ]}
                  rowKey={(s) => s.kind}
                  onRowClick={(s) => setKind(s.kind)}
                  tone={(s) => (kind === s.kind ? "act" : undefined)}
                  searchable={false}
                />
              </Section>
              <Section
                title={filtered ? `${rows.length} of ${data.items.length} items${tier ? ` at ${(TIER_WORD[tier] ?? tier).toLowerCase()}` : ""}` : `${data.items.length} items`}
                note="drifted first · a kind above or a scope below narrows it"
              >
                <DataTable
                  rows={rows}
                  key={`${kind}|${scope}|${state}|${tier}`}
                  columns={varied(data.items, columns(data.engineAvailable), ["tier", "since"]).filter((c) => (c.key !== "rules" && c.key !== "hint") || data.items.some((i) => i.rules?.length))}
                  rowKey={(i) => i.id}
                  rowTo={(i) => driftTo(i.id)}
                  tone={itemTone}
                  projectOf={(i) => i.project}
                  id="drift.items"
                  empty={{ title: "Nothing matches this filter", action: { label: "Show all", kind: "nav", to: "/drift" } }}
                />
              </Section>
              <Section title="By scope" note="a scope narrows the list; its name opens the project">
                <DataTable id="drift.scopes"
                  rows={data.byScope}
                  columns={[
                    { key: "scopeName", header: "Scope", value: (s) => s.scopeName, cell: (s) => <ScopeName name={s.scopeName} project={s.project} /> },
                    { key: "total", header: "Items", value: (s) => s.total, align: "right", cell: (s) => <CountLink n={s.total} to={scopeState(s.scope, null)} /> },
                    { key: "drifted", header: "Drifted", value: (s) => s.drifted || null, align: "right", cell: (s) => <CountLink n={s.drifted} to={scopeState(s.scope, "drifted")} /> },
                    { key: "missing", header: "Missing", value: (s) => s.missing || null, align: "right", cell: (s) => <CountLink n={s.missing} to={scopeState(s.scope, "missing")} /> },
                    { key: "unmanaged", header: "Unmanaged", value: (s) => s.unmanaged || null, align: "right", cell: (s) => <CountLink n={s.unmanaged} to={scopeState(s.scope, "unmanaged")} /> },
                    ...(data.counts.findings ? [{ key: "findings", header: "Findings", value: (s: ScopeRow) => s.findings || null, align: "right" as const, cell: (s: ScopeRow) => <CountLink n={s.findings ?? 0} to={scopeState(s.scope, "finding")} /> }] : []),
                  ]}
                  rowKey={(s) => s.scope}
                  onRowClick={(s) => setScope(s.scope)}
                  tone={(s) => (scope === s.scope ? "act" : undefined)}
                  initialSort={{ key: "total", desc: true }}
                  searchable={false}
                />
              </Section>
              <Section title="Tiers" note={<FileRef rel={data.policyRel ?? OLD_POLICY}>{data.policySource}</FileRef>}>
                <FieldTable
                  rows={data.policy.map((t) => ({
                    field: TIER_WORD[t.tier] ?? t.tier,
                    value: `${days(t.minAgeDays)}; the whole list once ${t.minItems} ${t.minItems === 1 ? "item is" : "items are"} that old`,
                    source: <FileRef rel={data.policyRel ?? OLD_POLICY}>{(data.policyRel ?? OLD_POLICY).split("/").pop()}</FileRef>,
                  }))}
                />
              </Section>
              {data.stratarc?.waived.length ? (
                <Section title={`Waived: ${data.stratarc.waived.length}`} note="excused in the source until the date shown; not counted above">
                  <DataTable id="drift.waived"
                    rows={data.stratarc.waived}
                    columns={[
                      { key: "path", header: "Item", value: (w) => w.path || w.message },
                      { key: "rule", header: "Stratarc rule", value: (w) => w.rule, mono: true },
                      { key: "project", header: "Project", value: (w) => w.project || "Source" },
                      { key: "message", header: "Found", value: (w) => w.message },
                      { key: "reason", header: "Reason", value: (w) => w.reason },
                      { key: "expires", header: "Until", value: (w) => w.expires },
                    ]}
                    rowKey={(w) => w.id}
                    searchable={false}
                  />
                </Section>
              ) : null}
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

/** The command a drift item's record is read with. */
const DRIFT_CMD = "drift.get";
const STRATARC_CMD = "stratarc drift --format json";

/** What Stratarc says about an item, in its own words. */
function stratarcFacts(d: DriftDetail) {
  if (!d.rules?.length) return [];
  return [
    { field: d.rules.length === 1 ? "Stratarc rule" : "Stratarc rules", value: <Mono>{d.rules.join(", ")}</Mono>, source: STRATARC_CMD },
    ...(d.meaning ? [{ field: "Rule means", value: d.meaning, source: STRATARC_CMD }] : []),
    ...(d.severity ? [{ field: "Severity", value: { error: "Error", warn: "Warning", info: "Note" }[d.severity], source: STRATARC_CMD }] : []),
    ...(d.hint ? [{ field: "What to do", value: d.hint, source: STRATARC_CMD }] : []),
  ];
}

/** `/drift/:id`: one item, both sides, and the ways to settle it. */
export function DriftDetailScreen() {
  const id = fmt.dec(useParams().id);
  const q = useCall<DriftDetail>("drift.get", { id });
  const d = q.data;
  if (d?.settled) {
    // Settled here or elsewhere: the core says so instead of failing, so the old record does not stay up.
    return (
      <Page title="Drift item" crumbs={[{ to: "/drift", label: "Drift" }]}>
        <Empty title={d.reason ?? "This item is no longer drifting"} body={d.fix} action={{ label: "Back to Drift", kind: "nav", to: "/drift", tone: "primary" }} />
      </Page>
    );
  }
  const engine = d?.engineAvailable ?? true;
  const finding = d?.state === "finding";
  const actions: ActionDef[] = (d?.resolutions ?? []).map((r, i) => resolveAction(d!, r, i === 0, engine));
  return (
    <Page title={d?.name ?? "Drift item"} sub={d?.detail || undefined} crumbs={[{ to: "/drift", label: "Drift" }]} actions={[...actions, ...(d?.optionTo ? [{ label: "Open in Configuration", kind: "nav" as const, to: d.optionTo }] : [])]}>
      <Gate q={q}>
        {(data) => (
          <>
            <Section title={data.kindLabel} note={<Tag tone={TIER_TONE[data.tier]}>{TIER_WORD[data.tier]}</Tag>}>
              <FieldTable
                rows={[
                  // The state compares the loaded copy with the source file, so the source file is where it comes from.
                  { field: "State", value: <StateTag state={data.state} />, source: data.source ?? DRIFT_CMD },
                  { field: "Scope", value: <ScopeName name={data.scopeName} project={data.project} />, source: DRIFT_CMD },
                  { field: finding ? "Found" : "Differs", value: data.differs || "Not measured", source: finding ? STRATARC_CMD : DRIFT_CMD },
                  ...stratarcFacts(data),
                  ...(finding && data.path ? [{ field: "Path", value: data.source || data.loaded ? <FileRef path={data.source ?? data.loaded} /> : <Mono>{data.path}</Mono>, source: STRATARC_CMD }] : []),
                  { field: "Since", value: `${fmt.dateTime(data.since)} (${fmt.ago(data.since)})`, source: data.firstSeenFile ?? DRIFT_CMD, action: data.firstSeenFile ? openFile(data.firstSeenFile, "Open record") : undefined },
                  // A finding is about one file, named above: nothing is loaded from a source.
                  ...(finding
                    ? []
                    : [
                        // A missing item names where its copy would be; there is no file to open until a sync delivers it.
                        { field: "Loaded from", value: data.loaded ? <Mono>{data.loaded}</Mono> : "Not loaded", action: data.loaded && data.state !== "missing" ? openFile(data.loaded) : undefined, source: DRIFT_CMD },
                        { field: "Source", value: data.source ? <PathLink rel={hasFileRecord(data.sourceRel) ? data.sourceRel : null}>{data.source}</PathLink> : "Not in source", source: DRIFT_CMD },
                      ]),
                  ...data.resolutions.map((r, i) => ({
                    field: r.label,
                    value: `${r.explains}${r.destructive ? " Asks first." : ""}`,
                    action: resolveAction(data, r, i === 0, engine),
                    source: DRIFT_CMD,
                  })),
                ]}
              />
              {data.resolutions.length === 0 && !finding ? <Empty title="Settle this one by hand" body="MacBolt has no safe automatic step for it. Edit the source file that declares it, or remove the loaded copy yourself." /> : null}
            </Section>
            {data.resolutions.length ? (
              <Section title="Ways to settle it" note={!engine ? <Tag tone="warn">Taking the source needs the sync engine, which is not installed</Tag> : undefined}>
                <Flow {...waysToSettle(data)} />
              </Section>
            ) : null}
            {finding ? null : (
              <Section title="Loaded and source">
                {data.note ? <p className="border-b border-hair px-4 py-1 text-xs text-mute">{data.note}</p> : null}
                {data.left != null || data.right != null ? (
                  <DiffView left={data.left ?? ""} right={data.right ?? ""} leftLabel={`Loaded: ${data.loaded ?? "nothing"}`} rightLabel={`Source: ${data.source ?? "nothing"}`} language={data.language} />
                ) : (
                  <Empty title="No text to compare" body={data.note ?? data.detail} />
                )}
              </Section>
            )}
            {data.files.length ? (
              <Section title={`Files: ${data.files.length}`} note={`${data.files.filter((f) => f.state !== "in sync").length} differ`}>
                <DataTable id="drift.item.files"
                  rows={data.files}
                  columns={[
                    { key: "path", header: "File", value: (f) => f.path, cell: (f) => (hasFileRecord(f.rel) ? <PathLink rel={f.rel}><Mono>{f.path}</Mono></PathLink> : f.loaded ? <FileRef path={f.loaded}><Mono>{f.path}</Mono></FileRef> : <Mono>{f.path}</Mono>) },
                    { key: "state", header: "State", value: (f) => stateWord(f.state), cell: (f) => <StateTag state={f.state} /> },
                    { key: "size", header: "Size", value: (f) => f.size, cell: (f) => fmt.bytes(f.size), align: "right" },
                  ]}
                  rowKey={(f) => f.path}
                  rowTo={(f) => (hasFileRecord(f.rel) ? `/config/item/file/${fmt.enc(f.rel!)}` : undefined)}
                  tone={(f) => rowTone(f.state)}
                />
              </Section>
            ) : null}
            {finding ? null : <HistorySection history={data.history} of={data.sourceRel ?? data.name} />}
          </>
        )}
      </Gate>
    </Page>
  );
}
