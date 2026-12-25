import { useParams, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { CodeEditor, DataTable, DiffView, Empty, FieldTable, Go, Mono, Page, Status, Tag, useCall, fmt, type ActionDef, type Column, type Tone } from "@/components/bolt";
import { FileRef, Gate, Section, dash, show, useFilter, useTabs } from "./shared";
import { EffectiveSection, RuleManage, RulesToolbar } from "./rules-manager";
import type {
  ParityClass,
  ParityDifference,
  ParityReport,
  RuleClass,
  RuleParityItem,
  RuleSourceRef,
  StoreDiff,
  StoreItem,
  StoreItems,
  StoreRevision,
  StoreRow,
  StoreStatus,
  StoreUnmapped,
} from "./store-types";

/** The plain words for each kind table of the store. A table not named here shows its own name. */
export const STORE_KINDS: Record<string, string> = {
  options: "Options",
  deliveries: "Deliveries",
  scopes: "Scopes",
  runtimes: "Runtimes",
  runtime_settings: "Runtime settings",
  engine_settings: "Engine settings",
  permission_entries: "Permission entries",
  permission_settings: "Permission settings",
  hooks: "Hooks",
  hook_registrations: "Hook registrations",
  components: "Components",
  credentials: "Credentials",
  models: "Models",
  model_aliases: "Model aliases",
  bundles: "Bundles",
  bundle_files: "Bundle files",
  texts: "Texts",
  policies: "Policies",
  project_files: "Project files",
  documents: "Documents",
  rules: "Rules",
};

export const kindLabel = (kind: string) => STORE_KINDS[kind] ?? kind.replace(/_/g, " ");

const CLASS_WORD: Record<ParityClass, string> = {
  same: "Same",
  format: "Format only",
  changed: "Changed",
  missing: "Missing from store",
  extra: "Not in tree",
  withheld: "Withheld",
  "text-moved": "Text moved",
};
const CLASS_TONE: Record<ParityClass, Tone> = { same: "go", format: "none", changed: "warn", missing: "warn", extra: "warn", withheld: "none", "text-moved": "warn" };
/** Classes that keep a check from being clean. */
const COUNTS: ParityClass[] = ["changed", "missing", "extra", "text-moved"];

export const classWord = (c: string) => CLASS_WORD[c as ParityClass] ?? c;
export const classTone = (c: string): Tone | undefined => (CLASS_TONE[c as ParityClass] === "warn" ? "warn" : undefined);

/** A project's id in the matrix is its scope; Global is everything else. */
const scopeWord = (scope: string) => (scope === "global" ? "Global" : scope);

export const STORE_NOTE = "The source tree still delivers. This store is imported and checked; switching delivery to it is a separate step.";

const IMPORT: ActionDef = { label: "Import from the source tree", kind: "change", cmd: "configstore.import", args: {}, tone: "primary", refresh: ["configstore"] };
const PARITY: ActionDef = { label: "Check parity", kind: "change", cmd: "configstore.parity", args: {}, refresh: ["configstore"] };

const RULE_WORD: Record<RuleClass, string> = {
  same: "Same",
  merged: "Merged",
  changed: "Changed in the tree",
  "store-only": "New in rules",
  "tree-only": "Only in the tree",
  withheld: "Withheld",
};
const RULE_TONE: Record<RuleClass, Tone> = { same: "go", merged: "none", changed: "warn", "store-only": "none", "tree-only": "warn", withheld: "none" };
export const ruleWord = (c: string) => RULE_WORD[c as RuleClass] ?? c;

/** Where the rules were found, in words. */
const VIA_WORD: Record<string, string> = {
  setting: "the Shared components setting",
  checkout: "the shared-components checkout",
  worktree: "the unmerged sc-rules worktree",
  env: "BOLT_RULES_SOURCE",
};

const ruleOwnerAction = (owner: string | undefined): ActionDef =>
  owner === "tree"
    ? { label: "Use shared-components/rules", kind: "change", cmd: "configstore.ruleTextOwner", args: { owner: "rules" }, refresh: ["configstore"] }
    : { label: "Use the tree's rule files", kind: "change", cmd: "configstore.ruleTextOwner", args: { owner: "tree" }, refresh: ["configstore"] };

export const storeItemTo = (kind: string, id: number | string) => `/config/store/${fmt.enc(kind)}/${fmt.enc(String(id))}`;
export const ruleDiffTo = (run: string, id: string) => `/config/store/diff?${new URLSearchParams({ run, mode: "rules", path: id }).toString()}`;
export const storeDiffTo = (run: string, d: Pick<ParityDifference, "mode" | "path">) =>
  `/config/store/diff?${new URLSearchParams({ run, mode: d.mode, path: d.path }).toString()}`;

/** A store row's file: a link or an opener for the tree's files, the bare path for the shared instructions. */
function SourceCell({ source }: { source: { origin: string; path: string } | null | undefined }) {
  if (!source) return dash;
  if (source.origin === "tree") return <FileRef rel={source.path}><Mono>{source.path}</Mono></FileRef>;
  return <Mono>{`${source.origin}: ${source.path}`}</Mono>;
}

const differenceColumns = (run: string): Column<ParityDifference>[] => [
  { key: "path", header: "Path", value: (d) => d.path, cell: (d) => <Go to={storeDiffTo(run, d)}><Mono>{d.path}</Mono></Go> },
  { key: "class", header: "Difference", value: (d) => classWord(d.class), cell: (d) => <Tag tone={CLASS_TONE[d.class]}>{classWord(d.class)}</Tag> },
  { key: "runtime", header: "Runtime", value: (d) => d.runtime ?? "all" },
  { key: "scope", header: "Project", value: (d) => scopeWord(d.scope) },
  { key: "kind", header: "Kind", value: (d) => d.kind },
  { key: "mode", header: "Rendered from", value: (d) => (d.mode === "rows" ? "Rows" : "Stored file") },
  { key: "pointer", header: "At", value: (d) => d.pointer ?? "", mono: true, hideBlank: true },
  { key: "detail", header: "Why", value: (d) => d.detail },
];

const itemColumns = (kind: string, rows: StoreRow[]): Column<StoreRow>[] => {
  const shared = new Set(["id", "scope", "key", "source", "source_id", "pointer", "sha256", "ord", "imported_at", "updated_at", "deleted_at"]);
  const own = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !shared.has(k));
  return [
    { key: "key", header: "Key", value: (r) => r.key, cell: (r) => <Go to={storeItemTo(kind, r.id)}><Mono>{r.key}</Mono></Go> },
    { key: "scope", header: "Project", value: (r) => scopeWord(r.scope) },
    ...own.map((k): Column<StoreRow> => ({ key: k, header: k.replace(/_/g, " "), value: (r) => show(r[k]), hideBlank: true })),
    { key: "source", header: "Source", value: (r) => r.source?.path ?? "", cell: (r) => <SourceCell source={r.source} /> },
    { key: "updated", header: "Changed", value: (r) => r.updated_at ?? r.imported_at ?? "", cell: (r) => fmt.ago(r.updated_at ?? r.imported_at) },
  ];
};

const unmappedColumns: Column<StoreUnmapped>[] = [
  { key: "location", header: "Where", value: (u) => u.location, mono: true },
  { key: "count", header: "Files", value: (u) => u.count, align: "right" },
  { key: "reason", header: "Why not", value: (u) => u.reason },
];

const revisionColumns: Column<StoreRevision>[] = [
  { key: "at", header: "When", value: (r) => r.at, cell: (r) => fmt.dateTime(r.at) },
  { key: "op", header: "Change", value: (r) => r.op },
  { key: "actor", header: "By", value: (r) => r.actor },
  { key: "importId", header: "Import", value: (r) => r.importId ?? "" },
  { key: "reason", header: "Why", value: (r) => r.reason ?? "", hideBlank: true },
];

function totalsLine(totals: Record<string, Partial<Record<ParityClass, number>>> | undefined) {
  if (!totals) return null;
  return (["frame", "rows"] as const)
    .filter((m) => totals[m])
    .map((m) => {
      const t = totals[m];
      const off = COUNTS.reduce((n, c) => n + (t[c] ?? 0), 0);
      return `${m === "frame" ? "Stored files" : "From rows"}: ${t.same ?? 0} same, ${off} differ, ${t.withheld ?? 0} withheld`;
    })
    .join(" · ");
}

/** The kind chips over the items table: one per kind that holds rows, pressed for the one shown. */
function KindChips({ counts, current, set }: { counts: Record<string, number>; current: string; set: (k: string) => void }) {
  const kinds = Object.entries(counts).filter(([, n]) => n > 0).sort(([a], [b]) => kindLabel(a).localeCompare(kindLabel(b)));
  return (
    <div className="flex flex-wrap gap-1 border-b border-hair px-4 py-1.5" role="group" aria-label="Kind">
      {kinds.map(([k, n]) => (
        <Button key={k} size="xs" variant={k === current ? "secondary" : "ghost"} aria-pressed={k === current} className="h-5 px-1.5 font-normal" onClick={() => set(k)}>
          {kindLabel(k)} <span className="ml-1 opacity-70">{fmt.count(n)}</span>
        </Button>
      ))}
    </div>
  );
}

function ItemsSection({ counts }: { counts: Record<string, number> }) {
  const [kindParam, setKind] = useFilter("kind");
  const first = Object.entries(counts).filter(([, n]) => n > 0).map(([k]) => k).sort((a, b) => kindLabel(a).localeCompare(kindLabel(b)))[0];
  const kind = kindParam && kindParam in counts ? kindParam : (first ?? "options");
  const q = useCall<StoreItems>("configstore.items", { kind });
  const rows = q.data?.items ?? [];
  return (
    <Section title={`Items: ${kindLabel(kind)}`} note={q.data?.total != null ? `${fmt.count(q.data.total)} rows${q.data.total > rows.length ? `, first ${fmt.count(rows.length)} shown` : ""}` : undefined}>
      <KindChips counts={counts} current={kind} set={(k) => k !== kind && setKind(k)} />
      <Gate q={q} what="Reading the store">
        {() => (
          <DataTable
            rows={rows}
            columns={itemColumns(kind, rows)}
            rowKey={(r) => String(r.id)}
            rowTo={(r) => storeItemTo(kind, r.id)}
            id="config.store.items"
            empty={{ title: `No ${kindLabel(kind).toLowerCase()} in the store` }}
          />
        )}
      </Gate>
    </Section>
  );
}

/** Which projects a rule reaches, from its tier and its lists. */
function appliesTo(r: StoreRow): string {
  const list = (v: unknown) => {
    if (typeof v !== "string") return [];
    try {
      const a = JSON.parse(v);
      return Array.isArray(a) ? a.map(String) : [];
    } catch {
      return [];
    }
  };
  const projects = list(r.projects_json);
  const out = list(r.opted_out_json);
  if (projects.length) return `Only ${projects.join(", ")}`;
  if (out.length) return `Every project but ${out.join(", ")}`;
  return r.tier === "project" ? "No project named" : "Every project";
}

const ruleColumns = (run: string | null, parity: Map<string, RuleParityItem>): Column<StoreRow>[] => [
  { key: "key", header: "Rule", value: (r) => r.key, cell: (r) => <Go to={storeItemTo("rules", r.id)}><Mono>{r.key}</Mono></Go> },
  { key: "title", header: "Title", value: (r) => show(r.title) },
  { key: "area", header: "Area", value: (r) => show(r.area) },
  { key: "tier", header: "Tier", value: (r) => show(r.tier) },
  { key: "applies", header: "Applies to", value: (r) => appliesTo(r) },
  { key: "source", header: "Source", value: (r) => `${show(r.path)}#${show(r.anchor)}`, mono: true },
  {
    key: "parity",
    header: "Against the tree",
    value: (r) => ruleWord(parity.get(r.key)?.class ?? ""),
    cell: (r) => {
      const p = parity.get(r.key);
      if (!p) return dash;
      const tag = <Tag tone={RULE_TONE[p.class]}>{ruleWord(p.class)}</Tag>;
      return run && p.class !== "store-only" ? <Go to={ruleDiffTo(run, r.key)}>{tag}</Go> : tag;
    },
  },
  { key: "updated", header: "Changed", value: (r) => r.updated_at ?? r.imported_at ?? "", cell: (r) => fmt.ago(r.updated_at ?? r.imported_at) },
];

const treeOnlyColumns: Column<RuleParityItem>[] = [
  { key: "path", header: "Tree file", value: (i) => i.treePath, cell: (i) => <FileRef rel={i.treePath}><Mono>{i.treePath}</Mono></FileRef> },
  { key: "detail", header: "Why", value: (i) => i.detail },
];

/** The store's rules, grouped by area: a chip per area, each rule with its tier, its source and the last check. */
function RulesSection({ ready }: { ready: boolean }) {
  const [areaParam, setArea] = useFilter("area");
  const q = useCall<StoreItems>("configstore.items", { kind: "rules" }, { enabled: ready });
  const p = useCall<ParityReport>("configstore.parityLast", {}, { enabled: ready });
  if (!ready) return null;
  const rows = q.data?.items ?? [];
  const areas = [...new Set(rows.map((r) => show(r.area)))].sort();
  const area = areaParam && areas.includes(areaParam) ? areaParam : null;
  const shown = area ? rows.filter((r) => show(r.area) === area) : rows;
  const rp = p.data?.rules;
  const parity = new Map((rp?.items ?? []).filter((i) => i.class !== "tree-only").map((i) => [i.id, i]));
  const treeOnly = (rp?.items ?? []).filter((i) => i.class === "tree-only");
  const totals = rp?.available
    ? (Object.entries(rp.totals) as [RuleClass, number][])
        .filter(([, n]) => n > 0)
        .map(([c, n]) => `${n} ${ruleWord(c).toLowerCase()}`)
        .join(", ")
    : "";
  const note = rows.length ? `${fmt.count(rows.length)} rules in ${fmt.count(areas.length)} areas${totals ? ` · against the tree: ${totals}` : ""}` : undefined;
  return (
    <Section title="Rules" note={note}>
      {areas.length ? (
        <div className="flex flex-wrap gap-1 border-b border-hair px-4 py-1.5" role="group" aria-label="Area">
          <Button size="xs" variant={area ? "ghost" : "secondary"} aria-pressed={!area} className="h-5 px-1.5 font-normal" onClick={() => area && setArea(null)}>
            All <span className="ml-1 opacity-70">{fmt.count(rows.length)}</span>
          </Button>
          {areas.map((a) => (
            <Button key={a} size="xs" variant={a === area ? "secondary" : "ghost"} aria-pressed={a === area} className="h-5 px-1.5 font-normal" onClick={() => a !== area && setArea(a)}>
              {a} <span className="ml-1 opacity-70">{fmt.count(rows.filter((r) => show(r.area) === a).length)}</span>
            </Button>
          ))}
        </div>
      ) : null}
      <RulesToolbar rows={rows} />
      <Gate q={q} what="Reading the rules">
        {() => (
          <DataTable
            rows={shown}
            columns={ruleColumns(p.data?.run ?? null, parity)}
            rowKey={(r) => String(r.id)}
            rowTo={(r) => storeItemTo("rules", r.id)}
            tone={(r) => (parity.get(r.key)?.class === "changed" ? "warn" : undefined)}
            id="config.store.rules"
            empty={{ title: "No rules in the store", body: "Import reads shared-components/rules when it is on this Mac." }}
          />
        )}
      </Gate>
      {treeOnly.length ? (
        <>
          <p className="border-y border-hair px-4 py-1 text-xs text-mute">Rule files in the tree that no rule names</p>
          <DataTable rows={treeOnly} columns={treeOnlyColumns} rowKey={(i) => i.treePath} id="config.store.rules.treeOnly" />
        </>
      ) : null}
    </Section>
  );
}

function ParitySection({ ready }: { ready: boolean }) {
  const q = useCall<ParityReport>("configstore.parityLast", {}, { enabled: ready });
  const p = q.data;
  if (!ready) return null;
  const run = p?.run ?? null;
  const note = p?.at ? (
    <span>
      checked {fmt.ago(p.at)} · {p.clean ? <Status tone="go">clean</Status> : <Status tone="warn">differs</Status>}
      {p.treeMoved?.moved ? " · the tree moved since the import" : ""}
    </span>
  ) : undefined;
  return (
    <Section title={run ? `Parity: ${p!.differences.length} differences` : "Parity"} note={note}>
      <Gate q={q} what="Reading the last check">
        {(r) =>
          !r.run ? (
            <Empty title="Parity has not been checked" body={r.note ?? "Check parity renders the store into its own folder and compares each file with the tree. The tree is not changed."} action={PARITY} />
          ) : (
            <>
              <p className="border-b border-hair px-4 py-1 text-xs text-mute">{totalsLine(r.totals)}</p>
              <DataTable
                rows={r.differences}
                columns={differenceColumns(r.run)}
                rowKey={(d) => `${d.mode}|${d.path}|${d.pointer ?? ""}`}
                rowTo={(d) => storeDiffTo(r.run!, d)}
                tone={(d) => classTone(d.class)}
                id="config.store.parity"
                empty={{ title: "Every file matches", body: "Apart from files kept as a hash only, the store renders the tree as it is." }}
              />
            </>
          )
        }
      </Gate>
    </Section>
  );
}

function statusRows(s: StoreStatus, setKind: (k: string) => void) {
  const counts = s.counts ?? {};
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const tree = s.tree;
  return [
    { field: "Store", value: s.exists ? `Schema ${s.schemaVersion ?? "?"}` : "Not made yet", source: s.path },
    {
      field: "Source tree",
      value: tree ? (
        <span>
          {tree.branch ?? "detached"} at <Mono>{tree.head?.slice(0, 7) ?? "?"}</Mono>
          {tree.dirty ? `, ${tree.dirty} uncommitted` : ""}
        </span>
      ) : (
        "Not found on this Mac"
      ),
      source: tree?.path,
    },
    {
      field: "Last import",
      value: s.lastImport ? (
        <span>
          {fmt.ago(s.lastImport.at)} from <Mono>{s.lastImport.sourceHead?.slice(0, 7) ?? "?"}</Mono>
          {s.lastImport.dirty ? `, ${s.lastImport.dirty} uncommitted` : ""}
          {s.treeMoved ? <> · <Status tone="warn">the tree moved since</Status></> : null}
        </span>
      ) : (
        "Never"
      ),
      action: s.treeMoved ? IMPORT : undefined,
    },
    {
      field: "Rows by kind",
      value: total ? (
        <span className="font-normal">
          {fmt.count(total)} rows:{" "}
          {Object.entries(counts)
            .filter(([, n]) => n > 0)
            .map(([k, n], i) => (
              <span key={k}>
                {i ? ", " : ""}
                <button type="button" className="underline decoration-mute/60 underline-offset-2 hover:text-act" onClick={() => setKind(k)}>
                  {kindLabel(k)} {fmt.count(n)}
                </button>
              </span>
            ))}
        </span>
      ) : (
        "None"
      ),
    },
    {
      field: "Rule text",
      value: s.ruleTextOwner === "tree" ? "The source tree's rule files; the store keeps their hash" : "shared-components/rules, kept in the store with its revisions",
      action: s.exists ? ruleOwnerAction(s.ruleTextOwner) : undefined,
    },
    {
      field: "Rules source",
      value: s.rules?.available ? (
        <span>
          Found through {VIA_WORD[s.rules.via ?? ""] ?? s.rules.via}
          {s.rules.inStore != null ? `; ${fmt.count(s.rules.inStore)} rules in ${fmt.count(s.rules.areas ?? 0)} areas in the store` : ""}
          {s.rules.viaNote ? <> · <Status tone="warn">{s.rules.viaNote}</Status></> : null}
        </span>
      ) : (
        <span>
          {s.rules?.reason ?? "Not found"} {s.rules?.fix ?? ""}
          {s.rules?.inStore ? ` The store keeps the ${fmt.count(s.rules.inStore)} rules it imported last.` : ""}
        </span>
      ),
      source: s.rules?.path ?? undefined,
    },
    { field: "Credentials", value: `${s.flaggedCredentials ?? 0} flagged, ${s.withheld ?? 0} files kept as a hash only` },
  ];
}

/** `/config/store`: MacBolt's own copy of the configuration, imported from the tree and checked against it. */
export function StoreScreen() {
  const tabs = useTabs();
  const q = useCall<StoreStatus>("configstore.status");
  const [, setKind] = useFilter("kind");
  const s = q.data;
  const actions: ActionDef[] = [
    { ...IMPORT, disabled: s ? !s.tree : undefined, reason: s && !s.tree ? "The source tree is not on this Mac." : undefined },
    { ...PARITY, disabled: s ? !s.exists || !s.tree : undefined, reason: s && !s.exists ? "Import first: there is nothing to check yet." : undefined },
  ];
  return (
    <Page title="Configuration" sub="MacBolt's own store of the agent configuration, imported from the source tree and checked against it." tabs={tabs} actions={actions}>
      <p className="border-b border-hair px-4 py-1.5 text-xs text-mute" role="note">
        {STORE_NOTE}
      </p>
      <Gate q={q}>
        {(st) => (
          <>
            <Section title="Status">
              <FieldTable rows={statusRows(st, (k) => setKind(k))} />
            </Section>
            {!st.exists ? (
              <Empty title="Nothing has been imported yet" body="Import reads the source tree and writes MacBolt's store. The tree is not changed." action={actions[0]} />
            ) : (
              <>
                <ParitySection ready={!!st.exists} />
                <RulesSection ready={!!st.exists && (st.counts?.rules ?? 0) > 0} />
                {(st.counts?.rules ?? 0) > 0 ? <EffectiveSection /> : null}
                <ItemsSection counts={st.counts ?? {}} />
                {st.unmapped?.length ? (
                  <Section title={`Not imported: ${st.unmapped.reduce((n, u) => n + u.count, 0)} files`} note="tracked files the store does not map">
                    <DataTable rows={st.unmapped} columns={unmappedColumns} rowKey={(u) => u.location} id="config.store.unmapped" />
                  </Section>
                ) : null}
              </>
            )}
          </>
        )}
      </Gate>
    </Page>
  );
}

const CRUMBS = [
  { to: "/config", label: "Configuration" },
  { to: "/config/store", label: "Store" },
];

/** `/config/store/:kind/:id`: one row of the store, its file, and every change an import made to it. */
export function StoreItemScreen() {
  const { kind = "", id = "" } = useParams();
  const q = useCall<StoreItem>("configstore.item", { kind, id: Number(id) });
  const it = q.data?.item;
  return (
    <Page title={it ? `${kindLabel(kind)}: ${it.key}` : kindLabel(kind)} crumbs={[...CRUMBS, { to: `/config/store?kind=${encodeURIComponent(kind)}`, label: kindLabel(kind) }]}>
      <p className="border-b border-hair px-4 py-1.5 text-xs text-mute" role="note">
        {STORE_NOTE}
      </p>
      <Gate q={q}>
        {(d) => {
          const fields = Object.entries(d.item).filter(([k]) => !["id", "source_id", "deleted_at"].includes(k));
          return (
            <>
              <Section title="Fields">
                <FieldTable rows={fields.map(([k, v]) => ({ key: k, field: k.replace(/_/g, " "), value: k.endsWith("_at") && typeof v === "string" ? fmt.dateTime(v) : show(v) || "Not set" }))} />
              </Section>
              <Section title="Provenance">
                {d.source ? (
                  <FieldTable
                    rows={[
                      { field: "File", value: d.source.path, source: d.source.origin === "tree" ? <FileRef rel={d.source.path} /> : `${d.source.origin}: ${d.source.path}` },
                      { field: "Comes from", value: d.source.origin === "tree" ? "The source tree" : d.source.origin === "instructions" ? "The shared instructions" : d.source.origin },
                      { field: "Place in the file", value: typeof d.item.pointer === "string" && d.item.pointer ? <Mono>{d.item.pointer}</Mono> : "The whole file" },
                      { field: "File kind", value: `${d.source.kind}, ${d.source.format}` },
                      { field: "File hash", value: <Mono>{d.source.sha256.slice(0, 16)}</Mono> },
                      { field: "Kept as", value: d.source.withheld ? "A hash only: it holds what looks like a credential" : "Its content" },
                    ]}
                  />
                ) : (
                  <Empty title="No file" body="This row was made by the import, not read from one file." />
                )}
              </Section>
              {d.rule ? (
                <>
                  <Section title="Rule text" note={d.source ? `${d.source.path}#${show(d.item.anchor)}` : undefined}>
                    {d.rule.body != null ? (
                      <CodeEditor value={d.rule.body} language="markdown" readOnly label="Rule text" height="320px" />
                    ) : (
                      <Empty title="No text kept" body="The section looks like it holds a credential, or its anchor is not a heading of the area file." />
                    )}
                  </Section>
                  <Section title={`Came from: ${d.rule.sources.length} files`} note="the copies the merge read, as rules.json records them">
                    <DataTable rows={d.rule.sources} columns={ruleSourceColumns} rowKey={(s) => `${s.repo}|${s.path}`} id="config.store.rule.sources" empty={{ title: "A new rule", body: "No older copy was merged into it." }} />
                  </Section>
                  <RuleManage item={d} />
                </>
              ) : null}
              {d.value !== null && d.value !== undefined ? (
                <Section title="Value as imported">
                  <CodeEditor value={JSON.stringify(d.value, null, 2)} language="json" readOnly label="Value as imported" height="240px" />
                </Section>
              ) : null}
              <Section title={`Revisions: ${d.revisions.length}`}>
                <DataTable rows={d.revisions} columns={revisionColumns} rowKey={(r) => String(r.id)} id="config.store.revisions" empty={{ title: "No revisions" }} />
              </Section>
            </>
          );
        }}
      </Gate>
    </Page>
  );
}

const TREE_WORD: Record<string, string> = { same: "The tree's file is the one merged", changed: "The tree's file changed since the merge", missing: "The tree's file is gone" };

const ruleSourceColumns: Column<RuleSourceRef>[] = [
  { key: "repo", header: "Repository", value: (s) => s.repo },
  { key: "path", header: "File", value: (s) => s.path, mono: true },
  { key: "sha256", header: "Hash merged", value: (s) => s.sha256?.slice(0, 16) ?? "", mono: true },
  { key: "tree", header: "Now", value: (s) => (s.tree ? TREE_WORD[s.tree] : ""), hideBlank: true },
];

/** `/config/store/diff?run=&mode=&path=`: one difference of a parity check, the tree beside the store's render. */
export function StoreDiffScreen() {
  const [params] = useSearchParams();
  const run = params.get("run") ?? "";
  const mode = params.get("mode") ?? "frame";
  const path = params.get("path") ?? "";
  const q = useCall<StoreDiff>("configstore.diff", { run, mode, path }, { enabled: !!run && !!path });
  return (
    <Page
      title={path || "Difference"}
      sub={mode === "rules" ? "The store's rule text beside the tree's rule file" : mode === "rows" ? "Rendered from the store's rows" : "Rendered from the store's copy of the file"}
      crumbs={CRUMBS}
    >
      {!run || !path ? (
        <Empty title="No difference chosen" body="Open one from the parity table." action={{ label: "Open the store", kind: "nav", to: "/config/store" }} />
      ) : (
        <Gate q={q}>
          {(d) => (
            <Section title="Tree and store" note={d.note ?? undefined}>
              {d.tree != null || d.store != null ? (
                <DiffView
                  left={d.tree ?? ""}
                  right={d.store ?? ""}
                  leftLabel={`Tree: ${d.treePath ?? d.path}`}
                  rightLabel={d.mode === "rules" ? "Store: shared-components/rules" : `Store render (${d.mode === "rows" ? "rows" : "stored file"})`}
                  language={d.language}
                />
              ) : (
                <Empty title="Nothing to show" body={d.note ?? "Neither side could be read."} />
              )}
            </Section>
          )}
        </Gate>
      )}
    </Page>
  );
}
