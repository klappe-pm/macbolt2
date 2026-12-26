import { useRef, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import {
  ActionButton, Bars, CodeEditor, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Source, Split, Status, Tag, fmt, useCall, useRunAction,
  type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode, type TabDef,
} from "@/components/bolt";
import { Chips, FilterBar } from "@/routes/planning/shared";
import { filled } from "../filled";
import { when } from "../when";
import { DayCommits } from "./releases";
import {
  allowAction,
  disallowAction,
  AdoptedTag, CheckState, Ruled, Swatch, adoptAction, checkAction, openDesignAction, openFileAction, partTo, projectTo, releaseTo, suggestedAction, syncAction, upgradeAction,
} from "./shared";
import type { ComponentToken, DesignFile, Finding, PartUsage, ProjectDetail, Reference, Vendored } from "./types";

type View = "summary" | "tokens" | "components" | "lint";

const dash = <span className="text-mute/60">–</span>;

function useProject() {
  const id = fmt.dec(useParams().id);
  return { id, q: useCall<ProjectDetail>("ds.get", { id }) };
}

/** Sets or clears one filter in the address, keeping the others. */
function useParam() {
  const [params, setParams] = useSearchParams();
  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value == null || value === "") next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };
  return { params, set };
}

function tabs(p: ProjectDetail): TabDef[] {
  const base = projectTo(p.project);
  return [
    { to: base, label: "Summary" },
    { to: `${base}/tokens`, label: "Tokens", count: p.design ? p.design.colors.length + p.design.roles.length + p.design.typography.length : undefined },
    { to: `${base}/components`, label: "Components", count: p.design?.components.length },
    { to: `${base}/lint`, label: "Lint", count: p.lintResult?.count },
  ];
}

/** Forgets the five-minute cache, so the next read runs ds check and ds lint again. The same command the overview uses. */
const readAgain: ActionDef = { label: "Read again", kind: "change", cmd: "ds.refresh" };

/** Why Upgrade is off when there is nothing to upgrade to: on the latest, or the latest is not known. */
export function noUpgradeReason(p: Pick<ProjectDetail, "version" | "behind" | "latest">): string {
  if (!p.version) return "The version in use is not known, so there is nothing to compare.";
  if (p.behind === 0) return `Already on ${p.version}, the latest release.`;
  return p.latest
    ? `It is not known how ${p.version} compares with ${p.latest}.`
    : "The latest release is not known: the design system checkout or its releases were not found.";
}

/** Why ds cannot run here, or null when it can: not installed, or installed but refused (see what ds check said). */
export function dsBlocked(p: Pick<ProjectDetail, "tool" | "checkResult">): string | null {
  if (!p.tool) return "ds is not installed in this project. Install its packages first.";
  if (p.checkResult && !p.checkResult.available) return [p.checkResult.reason ?? "ds cannot run in this project", p.checkResult.fix].filter(Boolean).join(". ");
  return null;
}

function pageActions(p: ProjectDetail): ActionDef[] {
  const upgrade: ActionDef = p.upgradeTo
    ? upgradeAction(p, p.upgradeTo, true)
    : {
        ...upgradeAction(p, p.latest ?? "latest", false),
        label: "Upgrade",
        disabled: true,
        reason: noUpgradeReason(p),
      };
  const blocked = dsBlocked(p);
  const sync = !blocked ? syncAction(p, p.check === "stale") : { ...syncAction(p), disabled: true, reason: blocked };
  const check = !blocked ? checkAction(p) : { ...checkAction(p), disabled: true, reason: blocked };
  const open = p.designFile ? openDesignAction(p) : { ...openDesignAction(p), disabled: true, reason: "This project has no DESIGN.md." };
  return [...(p.checkResult?.needsOk ? [allowAction(p)] : []), sync, check, upgrade, open, ...(p.dsAllowed ? [disallowAction(p)] : [])];
}

/** Shell for all four views of one project: loads it, shows the honest state, then the view. */
function ProjectPage({ view, children }: { view: View; children: (p: ProjectDetail) => ReactNode }) {
  const { id, q } = useProject();
  const crumbs = [{ to: "/components", label: "Design system" }];
  if (q.isLoading) {
    return (
      <Page title="Design system" crumbs={crumbs}>
        <Loading what="Reading this project's design files, then running ds check and ds lint in it. This can take up to a minute" />
      </Page>
    );
  }
  if (q.error || !q.data) {
    return (
      <Page title="Design system" crumbs={crumbs}>
        <Problem title="This project could not be read" error={q.error ?? `Nothing came back for ${id}`} retry={() => q.refetch()} />
      </Page>
    );
  }
  const p = q.data;
  if (!p.available) {
    return (
      <Page title={p.id ?? id} crumbs={crumbs}>
        <Empty title={p.reason ?? `${id} is not one of your projects`} body={p.fix} action={{ label: "All projects", kind: "nav", to: "/components" }} />
      </Page>
    );
  }
  if (!p.adopted) return <NotAdopted p={p} />;
  const sub = (
    <>
      {`${p.design?.name ?? p.projectName} on ${p.version ?? "an unknown version"}${p.behind ? `, ${p.behind} behind ${p.latest}` : ""}. Tokens come from ${p.designFile ?? "DESIGN.md"}.`}
      {p.readAt ? <span className="text-mute">{` Read ${fmt.ago(p.readAt)}${p.cached ? ", remembered for five minutes" : ""}.`}</span> : null}
    </>
  );
  return (
    <Page title={p.projectName} sub={sub} crumbs={crumbs} tabs={tabs(p)} actions={[...pageActions(p), readAgain]}>
      {view === "tokens" && !p.design ? (
        <MissingTokens p={p} />
      ) : (
        children(p)
      )}
    </Page>
  );
}

/** Tokens come from design/spec.json; lint and part usage do not, so only what reads the spec says this. */
function MissingTokens({ p }: { p: ProjectDetail }) {
  return (
    <Empty
      title="The generated tokens are missing"
      body={`${p.files?.find((f) => f.kind === "spec")?.file ?? "design/spec.json"} does not exist yet. Sync writes it from DESIGN.md.`}
      action={!dsBlocked(p) ? syncAction(p, true) : undefined}
    />
  );
}

/** What the DESIGN.md row says before adoption: only "partial" has token frontmatter; any other DESIGN.md is notes. */
export const designFileState = (p: Pick<ProjectDetail, "state" | "designFile">) =>
  p.state === "partial" ? "Has design tokens, no ds.config.json" : p.designFile ? "Has notes, no design tokens" : "None";

function NotAdopted({ p }: { p: ProjectDetail }) {
  const rows: FieldRow[] = [
    { field: "Uses the design system", value: <AdoptedTag state={p.state} />, source: "ds.get" },
    { field: "Project folder", value: <Mono>{p.path}</Mono>, source: "ds.get", action: { label: "Open project", kind: "nav", to: `/projects/${fmt.enc(p.project)}` } },
    { field: "DESIGN.md", value: designFileState(p), source: p.designFile ?? undefined },
    { field: "Latest release", value: p.latest ? <Go to={releaseTo(p.latest)}>{p.latest}</Go> : dash, source: p.system ? `${p.system.path}/releases` : undefined },
  ];
  return (
    <Page
      title={p.projectName}
      sub={p.isSystem ? "This is the design system itself. Its releases are what other projects vendor." : "This project does not use the design system yet."}
      crumbs={[{ to: "/components", label: "Design system" }]}
      actions={[{ label: "Open project", kind: "nav", to: `/projects/${fmt.enc(p.project)}` }, ...(p.dsAllowed ? [disallowAction(p)] : [])]}
    >
      <Section title="State">
        <FieldTable rows={rows} />
      </Section>
      <Section title={p.isSystem ? "Releases" : "Adopt it"} note={p.adopt && !p.isSystem ? <Mono>{p.adopt.cwd}</Mono> : undefined}>
        {p.isSystem ? (
          <Empty title="Projects adopt a release of this checkout" body="See every version, what changed in it and which projects are on it." action={{ label: "Releases", kind: "nav", to: "/components/releases", tone: "primary" }} />
        ) : p.adopt ? (
          <div className="space-y-2 p-4">
            <p className="max-w-[80ch] text-mute">
              This runs in the project folder. It copies the release into vendor/, installs it and writes a starter DESIGN.md, ds.config.json and the generated files.
              Nothing that exists is overwritten; package.json and the lockfile change.
            </p>
            <pre aria-label="The adoption command" className="overflow-x-auto rounded-md border border-hair bg-tint p-2 font-mono text-xs whitespace-pre-wrap select-all">{p.adopt.command}</pre>
            <ActionButton action={adoptAction(p)} size="sm" />
          </div>
        ) : (
          <Empty title="No release file to adopt from" body="The design system checkout has no file in its releases folder." action={{ label: "Releases", kind: "nav", to: "/components/releases" }} />
        )}
      </Section>
    </Page>
  );
}

// ---------------------------------------------------------------------------------------------
// Summary

function summaryFields(p: ProjectDetail): FieldRow[] {
  const ref = p.references.find((r) => r.version) ?? p.references[0];
  const spec = p.files?.find((f) => f.kind === "spec");
  const suggested = suggestedAction(p);
  const here = projectTo(p.project);
  // A path in the source column opens in the editor: FieldTable gives string sources to the shared Source.
  const src = (path: string | null | undefined) => path ?? undefined;
  const inSystem = (tail: string) => (p.system ? `${p.system.path}/${tail}` : undefined);
  const rows: FieldRow[] = [
    {
      // "open" means nothing is wrong: no button, since Open DESIGN.md already sits on the Design source row.
      field: "Suggested",
      value: !p.suggested || p.suggested.kind === "open" ? "Nothing to do" : p.suggested.label,
      source: "ds.get",
      action: suggested && p.suggested?.kind !== "open" && !(suggested.kind === "nav" && suggested.to === here) ? suggested : undefined,
    },
    {
      field: "Version in use",
      value: p.version ? <Go to={releaseTo(p.version)}>{p.version}</Go> : "Not known",
      source: ref ? src(ref.file) : "no reference in package.json",
      action: p.upgradeTo ? upgradeAction(p, p.upgradeTo) : undefined,
    },
    { field: "Latest release", value: p.latest ? <Go to={releaseTo(p.latest)}>{p.latest}</Go> : dash, source: inSystem("releases") },
    {
      field: "Behind",
      value: p.behind == null ? "Not known" : p.behind === 0 ? "Up to date" : <Go to={`/components/releases?after=${fmt.enc(p.version ?? "")}`}>{`${p.behind} ${p.behind === 1 ? "release" : "releases"}`}</Go>,
      source: inSystem("CHANGELOG.md"),
    },
    { field: "Installed", value: p.installed ?? "Not installed", source: p.tool ? src(p.tool) : "node_modules/.bin/ds is missing" },
    { field: "Preset", value: p.preset ?? dash, source: src(p.designFile) },
    {
      field: "Design source",
      value: p.designFile ? `Changed ${fmt.ago(p.designModified)}` : "Missing",
      source: src(p.designFile),
      action: p.designFile ? openDesignAction(p) : undefined,
    },
    { field: "Generated files", value: <CheckState row={p} />, source: p.checkResult?.command ?? p.checkResult?.reason, action: !dsBlocked(p) ? (p.check === "stale" ? syncAction(p, true) : checkAction(p)) : undefined },
    { field: "Last sync", value: when(p.lastSync) || "Never", source: src(spec?.path) },
    {
      field: "Lint findings",
      value: p.lint == null ? "Not checked" : p.lint ? <Go to={`${here}/lint`}>{p.lint}</Go> : "0",
      source: p.lintResult?.command ?? p.lintResult?.reason,
      action: p.lint ? { label: "Review lint", kind: "nav", to: `${here}/lint` } : undefined,
    },
    { field: "Hardcoded colours", value: p.lintColors == null ? dash : p.lintColors ? <Go to={`${here}/lint?kind=color`}>{p.lintColors}</Go> : "0", source: p.lintResult?.command },
    { field: "Hardcoded copy", value: p.lintCopy == null ? dash : p.lintCopy ? <Go to={`${here}/lint?kind=copy`}>{p.lintCopy}</Go> : "0", source: p.lintResult?.command },
    { field: "Parts used", value: p.parts ? <Go to={`${here}/components`}>{p.parts}</Go> : (p.parts ?? dash), source: `source scan of ${p.dsRoot}`, action: { label: "Components", kind: "nav", to: `${here}/components` } },
    { field: "Config", value: p.configFile ? "ds.config.json" : "Defaults (no ds.config.json)", source: src(p.configFile) },
    { field: "Runs in", value: <Mono>{p.dsRoot}</Mono>, source: "ds.get", action: { label: "Open project", kind: "nav", to: `/projects/${fmt.enc(p.project)}` } },
  ];
  if (p.otherRoots.length) rows.push({ field: "Other design folders", value: p.otherRoots.join(", "), source: "ds.config.json in each" });
  return rows;
}

function syncFlow(p: ProjectDetail): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const files = p.files ?? [];
  const source = files.find((f) => f.kind === "source");
  const outputs = files.filter((f) => f.kind !== "source" && f.kind !== "config");
  const nodes: FlowNode[] = [
    { id: "source", label: source?.file ?? "DESIGN.md", detail: source?.modified ? `Changed ${fmt.ago(source.modified)}` : "Missing", col: 0, row: 1, tone: source?.exists ? "none" : "stop" },
    { id: "sync", label: "ds sync", detail: p.tool ? `Version ${p.installed ?? p.version ?? "unknown"}` : "Not installed", col: 1, row: 1, tone: p.tool ? "act" : "warn" },
    ...outputs.map<FlowNode>((f, i) => ({
      id: f.kind,
      label: f.file,
      detail: !f.exists ? "Not written yet" : f.stale ? "Stale" : `${f.label}, ${fmt.ago(f.modified)}`,
      col: 2,
      row: i,
      tone: !f.exists || f.stale ? "warn" : p.check === "current" ? "go" : "none",
    })),
  ];
  const edges: FlowEdge[] = [{ from: "source", to: "sync" }, ...outputs.map((f) => ({ from: "sync", to: f.kind }))];
  return { nodes, edges };
}

/** DESIGN.md → ds sync → the generated files. A file node opens that file; the sync node scrolls to what ds check said. */
function SyncFlow({ p, checkRef }: { p: ProjectDetail; checkRef: React.RefObject<HTMLDivElement | null> }) {
  const run = useRunAction();
  const flow = syncFlow(p);
  const files = p.files ?? [];
  const pick = (id: string) => {
    if (id === "sync") {
      checkRef.current?.scrollIntoView({ block: "start" });
      return;
    }
    const file = files.find((f) => f.kind === id);
    if (file?.exists) void run(openFileAction(p, file.path));
  };
  return <Flow nodes={flow.nodes} edges={flow.edges} height={Math.max(200, flow.nodes.filter((n) => n.col === 2).length * 84)} onPick={pick} />;
}

const fileColumns = (p: ProjectDetail): Column<DesignFile>[] => [
  { key: "file", header: "File", value: (f) => f.file, mono: true },
  {
    key: "open",
    header: "Suggested",
    plain: true,
    cell: (f) => (f.exists ? <ActionButton action={openFileAction(p, f.path)} /> : !dsBlocked(p) ? <ActionButton action={syncAction(p, true)} /> : dash),
  },
  { key: "label", header: "Holds", value: (f) => f.label },
  {
    key: "state",
    header: "State",
    value: (f) => (!f.exists ? "Missing" : f.stale ? "Stale" : "Present"),
    cell: (f) => (!f.exists ? <Status tone="warn">Missing</Status> : f.stale ? <Status tone="warn">Stale</Status> : <Status tone="go">Present</Status>),
  },
  { key: "modified", header: "Changed", value: (f) => f.modified, cell: (f) => (f.modified ? fmt.dateTime(f.modified) : dash) },
  { key: "size", header: "Size", value: (f) => f.size, cell: (f) => (f.size != null ? fmt.bytes(f.size) : dash), align: "right" },
];

const referenceColumns = (p: ProjectDetail): Column<Reference>[] => [
  { key: "file", header: "package.json", value: (r) => r.file, mono: true },
  { key: "open", header: "Suggested", plain: true, cell: (r) => <ActionButton action={openFileAction(p, r.file)} /> },
  { key: "section", header: "Section", value: (r) => r.section },
  { key: "spec", header: "Written as", value: (r) => r.spec, mono: true },
  { key: "version", header: "Version", value: (r) => r.version, cell: (r) => (r.version ? <Go to={releaseTo(r.version)}>{r.version}</Go> : dash), mono: true },
];

const vendorColumns: Column<Vendored>[] = [
  { key: "version", header: "Version", value: (v) => v.version, cell: (v) => <Go to={releaseTo(v.version)}>{v.version}</Go> },
  { key: "inUse", header: "In use", value: (v) => (v.inUse ? "Yes" : "No"), cell: (v) => (v.inUse ? <Tag tone="go">In use</Tag> : <span className="text-mute">Left over</span>) },
  { key: "modified", header: "Copied", value: (v) => v.modified, cell: (v) => (v.modified ? fmt.day(v.modified) : dash) },
  { key: "size", header: "Size", value: (v) => v.size, cell: (v) => (v.size != null ? fmt.bytes(v.size) : dash), align: "right" },
];

function Summary({ p }: { p: ProjectDetail }) {
  const { params, set } = useParam();
  const day = params.get("day");
  const checkRef = useRef<HTMLDivElement>(null);
  const check = p.checkResult;
  const messages = [...(check?.errors ?? []).map((e) => `error: ${e}`), ...(check?.warnings ?? []).map((w) => `warning: ${w}`)];
  const diff = p.diff?.available && p.diff.output ? p.diff.output : null;
  return (
    <Split
      main={
        <>
          <Section title="State">
            <FieldTable rows={summaryFields(p)} />
          </Section>
          <Section title="From DESIGN.md to generated files" note={check?.command ? <Mono>{check.command}</Mono> : check?.reason}>
            <SyncFlow p={p} checkRef={checkRef} />
            <DataTable id="ds.project.files"
              rows={p.files ?? []}
              columns={fileColumns(p)}
              rowKey={(f) => f.kind}
              searchable={false}
              tone={(f) => (f.stale || !f.exists ? "warn" : undefined)}
              empty={{ title: "No design files", body: "Sync writes them from DESIGN.md." }}
            />
          </Section>
          <div ref={checkRef} />
          {messages.length || diff || (check && !check.available) ? (
            <Section title="What ds check said" note={diff && p.diff?.command ? <Mono>{p.diff.command}</Mono> : undefined}>
              {check && !check.available ? (
                <Empty title={check.reason ?? "ds check could not run"} body={check.fix} action={check.needsOk ? allowAction(p) : undefined} />
              ) : (
                <>
                  {messages.length ? <pre className="overflow-x-auto border-b border-hair p-4 font-mono text-xs whitespace-pre-wrap">{messages.join("\n")}</pre> : null}
                  {diff ? (
                    <>
                      <p className="px-4 pt-3 pb-1 text-mute">
                        What Sync would change in {(check?.stale ?? []).join(", ") || "the generated files"}. Nothing is written until you confirm it.
                      </p>
                      <CodeEditor value={diff} language="text" readOnly height={`${Math.min(420, Math.max(96, diff.split("\n").length * 18 + 24))}px`} />
                    </>
                  ) : null}
                </>
              )}
            </Section>
          ) : null}
          <Section title="References" note={p.references.length ? `${p.references.length} ${p.references.length === 1 ? "package.json names" : "package.json files name"} the design system` : undefined}>
            <DataTable id="ds.project.references"
              rows={p.references}
              columns={filled(p.references, referenceColumns(p))}
              rowKey={(r) => `${r.file}:${r.section}`}
              searchable={false}
              empty={{ title: "No package.json references the design system", body: "The project runs ds from a vendored release file instead." }}
            />
          </Section>
        </>
      }
      side={
        <>
          {day ? (
            <DayCommits day={day} id={p.project} clearTo={projectTo(p.project)} />
          ) : (
            <Section title="Design changes by day" note="commits to its design files, last 90 days">
              {p.history?.length ? (
                <Bars data={p.history} series={[{ key: "commits", label: "Commits" }]} height={180} onPick={(row) => set("day", String(row.day))} />
              ) : (
                <Empty title="No commits in the last 90 days" body="DESIGN.md and its generated files have no commits in this project in that time." />
              )}
            </Section>
          )}
          <Section title="Vendored releases" note={`${p.vendor.length} in the project`}>
            <DataTable id="ds.project.vendor"
              rows={p.vendor}
              columns={filled(p.vendor, vendorColumns)}
              rowKey={(v) => v.path}
              rowTo={(v) => releaseTo(v.version)}
              searchable={false}
              empty={{ title: "No vendored release", body: "This project does not keep a release file in a vendor folder." }}
            />
          </Section>
        </>
      }
    />
  );
}

export function ProjectSummary() {
  return <ProjectPage view="summary">{(p) => <Summary p={p} />}</ProjectPage>;
}

// ---------------------------------------------------------------------------------------------
// Tokens

/** The largest a type sample is drawn: one row of the table, however big the token. The true size is in its own column. */
const MAX_SAMPLE_PX = 40;
const PAGE_PX = 13;

/** A CSS length capped for the sample. Rem and em count from the 13px page; other units are left alone. */
export function cappedSize(size: string | null): string | undefined {
  if (!size) return undefined;
  const m = /^(\d*\.?\d+)(px|rem|em)$/.exec(size.trim());
  if (!m) return size;
  const n = Number(m[1]);
  const px = m[2] === "px" ? n : n * PAGE_PX;
  return px > MAX_SAMPLE_PX ? `${MAX_SAMPLE_PX}px` : size;
}

function sample(t: { fontFamily: string | null; fontSize: string | null; fontWeight: string | null; lineHeight: string | null; letterSpacing: string | null }) {
  return {
    fontFamily: t.fontFamily ?? undefined,
    fontSize: cappedSize(t.fontSize),
    fontWeight: t.fontWeight ?? undefined,
    lineHeight: t.lineHeight ?? undefined,
    letterSpacing: t.letterSpacing ?? undefined,
  };
}

/** "hsl(217.2 91.2198% 59.8039%)" with its long decimals rounded for reading. The exact value is in the title. */
export const shortValue = (v: string) => v.replace(/\d+\.\d{2,}/g, (n) => String(Math.round(Number(n) * 10) / 10));

/** The first family in a CSS stack, without its quotes or its var() wrapper. */
export const firstFont = (stack: string) => (/^var\([^,)]+,\s*([^,)]+)/.exec(stack)?.[1] ?? stack.split(",")[0]).replace(/["']/g, "").trim();

const Value = ({ text }: { text: string }) => (
  <span title={text}>
    <Mono>{shortValue(text)}</Mono>
  </span>
);

export function ProjectTokens() {
  return (
    <ProjectPage view="tokens">
      {(p) => {
        const d = p.design!;
        const spec = p.files?.find((f) => f.kind === "spec")?.path;
        const specSource = spec ? <Source value={spec} className="font-mono text-xs break-all" /> : undefined;
        return (
          <>
            <Section title="Roles" note={specSource ?? `${d.roles.length} roles, light and dark`}>
              {d.roles.length ? (
                <Ruled
                  dropBlank
                  label="Roles"
                  head={["Light", "Dark", "Role", "Light value", "Dark value", "From"]}
                  rows={d.roles.map((r) => ({
                    key: r.role,
                    cells: [
                      <Swatch value={r.light} name={`${r.role} light`} />,
                      <Swatch value={r.dark} name={`${r.role} dark`} />,
                      <span className="font-semibold">{r.role}</span>,
                      r.light ? <Value text={r.light} /> : null,
                      r.dark ? <Value text={r.dark} /> : null,
                      r.from,
                    ],
                  }))}
                />
              ) : (
                <Empty title="No roles" body="DESIGN.md has no roles section. Roles are the palette every part draws from." action={openDesignAction(p)} />
              )}
            </Section>
            <Section title="Colours" note={specSource}>
              {d.colors.length ? (
                <Ruled
                  dropBlank
                  label="Colours"
                  head={["Swatch", "Name", "Value", "Role"]}
                  rows={d.colors.map((c) => ({
                    key: c.name,
                    cells: [<Swatch value={c.value} name={c.name} />, <span className="font-semibold">{c.name}</span>, <Value text={c.value} />, c.role],
                  }))}
                />
              ) : (
                <Empty title="No named colours" body="This project sets its roles directly, or takes them from its preset." />
              )}
            </Section>
            <Section title="Type scale" note={`${d.typography.length} styles; samples are drawn at most ${MAX_SAMPLE_PX}px tall`}>
              {d.typography.length ? (
                <Ruled
                  dropBlank
                  label="Type scale"
                  head={["Style", "Sample", "Size", "Weight", "Line", "Spacing", "Family"]}
                  rows={d.typography.map((t) => ({
                    key: t.name,
                    cells: [
                      <span className="font-semibold">{t.name}</span>,
                      <span aria-hidden style={sample(t)}>{d.name ?? p.projectName} 0123</span>,
                      t.fontSize ? <Mono>{t.fontSize}</Mono> : null,
                      t.fontWeight ? <Mono>{t.fontWeight}</Mono> : null,
                      t.lineHeight ? <Mono>{t.lineHeight}</Mono> : null,
                      t.letterSpacing ? <Mono>{t.letterSpacing}</Mono> : null,
                      t.fontFamily ? <span title={t.fontFamily}><Mono>{firstFont(t.fontFamily)}</Mono></span> : null,
                    ],
                  }))}
                />
              ) : (
                <Empty title="No type styles" body="DESIGN.md has no typography section." action={openDesignAction(p)} />
              )}
            </Section>
            <Split
              main={
                <Section title="Spacing" note={d.spacingUnit ? `Unit ${d.spacingUnit}` : undefined}>
                  {d.spacing.length ? (
                    <Ruled
                      label="Spacing"
                      head={["Name", "Value", "Width"]}
                      rows={d.spacing.map((s) => ({
                        key: s.name,
                        // Ink, not a working colour: the bar is a measure, not a state.
                        cells: [<span className="font-semibold">{s.name}</span>, <Mono>{s.value}</Mono>, <span aria-hidden className="inline-block h-2.5 bg-rule align-middle" style={{ width: s.value }} />],
                      }))}
                    />
                  ) : (
                    <Empty title="No spacing tokens" body={d.spacingUnit ? `Only the unit is set: ${d.spacingUnit}.` : "DESIGN.md has no spacing section."} />
                  )}
                </Section>
              }
              side={
                <Section title="Radius">
                  {d.rounded.length ? (
                    <Ruled
                      label="Radius"
                      head={["Name", "Value", "Corner"]}
                      rows={d.rounded.map((r) => ({
                        key: r.name,
                        cells: [<span className="font-semibold">{r.name}</span>, <Mono>{r.value}</Mono>, <span aria-hidden className="inline-block h-5 w-10 border border-rule bg-tint align-middle" style={{ borderRadius: r.value }} />],
                      }))}
                    />
                  ) : (
                    <Empty title="No radius tokens" body="DESIGN.md has no rounded section." />
                  )}
                </Section>
              }
            />
          </>
        );
      }}
    </ProjectPage>
  );
}

// ---------------------------------------------------------------------------------------------
// Components and parts

const componentColumns: Column<ComponentToken>[] = [
  { key: "name", header: "Component", value: (c) => c.name },
  { key: "part", header: "Part", value: (c) => c.part, cell: (c) => (c.part ? <Go to={partTo(c.part)}>{c.part}</Go> : dash) },
  { key: "material", header: "Renders", value: (c) => c.material },
  { key: "variant", header: "Variant", value: (c) => c.variant },
  { key: "state", header: "State", value: (c) => c.state },
  { key: "base", header: "Base", value: (c) => c.base },
  { key: "global", header: "Everywhere", value: (c) => (c.global ? "Yes" : ""), cell: (c) => (c.global ? <Tag tone="act">Global</Tag> : dash) },
  { key: "modifier", header: "Modifier", value: (c) => (c.modifier ? "Yes" : "") },
  { key: "label", header: "Label", value: (c) => c.label },
  { key: "properties", header: "Styles", value: (c) => c.properties, align: "right" },
];

const usageColumns: Column<PartUsage>[] = [
  { key: "name", header: "Part", value: (u) => u.name, cell: (u) => (u.part ? <Go to={partTo(u.part)}>{u.name}</Go> : u.name) },
  { key: "kind", header: "Shared", value: (u) => (u.part ? "Yes" : "No"), cell: (u) => (u.part ? <Tag tone="go">Shared part</Tag> : <span className="text-mute">Material UI only</span>) },
  { key: "declared", header: "In DESIGN.md", value: (u) => u.declared || "", align: "right" },
  { key: "named", header: "By name", value: (u) => u.named || "", align: "right" },
  { key: "mui", header: "As a tag", value: (u) => u.mui || "", align: "right" },
  { key: "imports", header: "Imported", value: (u) => u.imports || "", align: "right" },
];

/** Whether the project's own source uses any part, or DESIGN.md only styles them. */
const inSource = (rows: PartUsage[]) => rows.some((u) => u.named || u.mui || u.imports);

export function ProjectComponents() {
  return (
    <ProjectPage view="components">
      {(p) => (
        <>
          <Section title="Parts used" note={
              inSource(p.partsUsed ?? [])
                ? `How often each is styled in DESIGN.md and used in ${p.filesScanned} source files under ${p.dsRoot}`
                : `Styled in DESIGN.md. None is used in the ${p.filesScanned} source files read under ${p.dsRoot}`
            }>
            <DataTable id="ds.project.partsUsed"
              rows={p.partsUsed ?? []}
              columns={filled(p.partsUsed ?? [], usageColumns)}
              rowKey={(u) => u.name}
              rowTo={(u) => (u.part ? partTo(u.part) : undefined)}
              initialSort={{ key: "declared", desc: true }}
              searchable={false}
              empty={{ title: "No parts in use", body: "DESIGN.md declares no components, and the source uses no part by name.", action: openDesignAction(p) }}
            />
          </Section>
          <Section title="Components" note={p.designFile ? <Source value={p.designFile} className="font-mono text-xs break-all" /> : p.design ? `${p.design.components.length} declared in DESIGN.md` : undefined}>
            {p.design ? (
              <DataTable id="ds.project.components"
                rows={p.design.components}
                columns={filled(p.design.components, componentColumns)}
                rowKey={(c) => c.name}
                rowTo={(c) => (c.part ? partTo(c.part) : undefined)}
                empty={{ title: "No components", body: "DESIGN.md has no components section, so parts take their look from the preset alone.", action: openDesignAction(p) }}
              />
            ) : (
              <MissingTokens p={p} />
            )}
          </Section>
        </>
      )}
    </ProjectPage>
  );
}

// ---------------------------------------------------------------------------------------------
// Lint

/** A file's name, with its folder when the name alone ("page.tsx") could be any of them. Cut to fit the axis. */
export function fileLabel(path: string): string {
  const [folder, name] = path.split("/").slice(-2);
  if (!name) return folder;
  const label = /^(page|index|layout|route|view|main|mod)\./.test(name) ? `${folder}/${name}` : name;
  return label.length > 22 ? `…${label.slice(-21)}` : label;
}

function lintColumns(p: ProjectDetail): Column<Finding>[] {
  return [
    { key: "file", header: "File", value: (f) => f.file, mono: true },
    { key: "open", header: "Suggested", plain: true, cell: (f) => <ActionButton action={openFileAction(p, f.file, f.line)} /> },
    { key: "line", header: "Line", value: (f) => f.line, align: "right" },
    { key: "kind", header: "Kind", value: (f) => (f.kind === "color" ? "Colour" : "Copy"), cell: (f) => <Tag tone={f.kind === "color" ? "warn" : "none"}>{f.kind === "color" ? "Colour" : "Copy"}</Tag> },
    { key: "text", header: "Found", value: (f) => f.text, mono: true },
  ];
}

type Kind = "all" | "color" | "copy";
const asKind = (v: string | null): Kind => (v === "color" || v === "copy" ? v : "all");
const MOST = 12;

function Lint({ p }: { p: ProjectDetail }) {
  const { params, set } = useParam();
  const kind = asKind(params.get("kind"));
  const file = params.get("file");
  const lint = p.lintResult;
  const all = lint?.findings ?? [];
  const findings = all.filter((f) => (kind === "all" || f.kind === kind) && (!file || f.file === file));
  const files = Object.entries(
    all.reduce<Record<string, { color: number; copy: number }>>((acc, f) => {
      const row = (acc[f.file] ??= { color: 0, copy: 0 });
      if (f.kind === "color") row.color += 1;
      else row.copy += 1;
      return acc;
    }, {}),
  )
    .map(([file, n]) => ({ file, ...n, total: n.color + n.copy }))
    .sort((a, b) => b.total - a.total);
  const byFile = files.slice(0, MOST);
  const count = (k: Kind) => all.filter((f) => (k === "all" || f.kind === k) && (!file || f.file === file)).length;
  return (
    <>
      {byFile.length > 1 ? (
        <Section title="Files with the most findings" note={files.length > MOST ? `${MOST} of ${files.length} files; pick a bar to see one file's findings` : "pick a bar to see one file's findings"}>
          <Bars
            data={byFile}
            xKey="file"
            series={[
              { key: "color", label: "Hardcoded colours" },
              { key: "copy", label: "Hardcoded copy" },
            ]}
            horizontal
            height={Math.max(120, byFile.length * 24 + 40)}
            formatX={fileLabel}
            onPick={(row) => set("file", String(row.file))}
          />
        </Section>
      ) : null}
      <Section title={file ? `Lint findings in ${file}` : "Lint findings"} note={lint?.command ? <Mono>{lint.command}</Mono> : undefined} actions={file ? [{ label: "All files", kind: "nav", to: `${projectTo(p.project)}/lint${kind === "all" ? "" : `?kind=${kind}`}` }] : undefined}>
        {lint && !lint.available ? (
          <Empty title={lint.reason ?? "ds lint could not run"} body={lint.fix} action={lint.needsOk ? allowAction(p) : undefined} />
        ) : (
          <>
            {all.length ? (
              <FilterBar>
                <Chips
                  label="Kind"
                  value={kind}
                  onChange={(v) => set("kind", v === "all" ? null : v)}
                  options={[
                    { value: "all", label: "All", count: count("all") },
                    { value: "color", label: "Colours", count: count("color") },
                    { value: "copy", label: "Copy", count: count("copy") },
                  ]}
                />
              </FilterBar>
            ) : null}
            <DataTable
              id="ds.lint"
              rows={findings}
              columns={lintColumns(p)}
              rowKey={(f) => f.id}
              empty={
                all.length
                  ? { title: "No findings of this kind here", action: { label: "All findings", kind: "nav", to: `${projectTo(p.project)}/lint` } }
                  : { title: "No findings", body: "ds lint found no hardcoded colours or copy in this project's source." }
              }
            />
          </>
        )}
      </Section>
    </>
  );
}

export function ProjectLint() {
  return <ProjectPage view="lint">{(p) => <Lint p={p} />}</ProjectPage>;
}
