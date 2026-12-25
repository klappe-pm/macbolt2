import type { ReactNode } from "react";
import { useParams } from "react-router-dom";
import {
  ActionButton, Bars, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Split, Status, Tag, fmt, useCall,
  type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode, type TabDef,
} from "@/components/bolt";
import { filled } from "../filled";
import { when } from "../when";
import {
  AdoptedTag, CheckState, Ruled, Swatch, checkAction, openDesignAction, partTo, projectTo, releaseTo, suggestedAction, syncAction, upgradeAction,
} from "./shared";
import type { ComponentToken, DesignFile, Finding, PartUsage, ProjectDetail, Vendored } from "./types";

type View = "summary" | "tokens" | "components" | "lint";

const dash = <span className="text-mute/60">–</span>;

function useProject() {
  const id = fmt.dec(useParams().id);
  return { id, q: useCall<ProjectDetail>("ds.get", { id }) };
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

function pageActions(p: ProjectDetail): ActionDef[] {
  const upgrade: ActionDef = p.upgradeTo
    ? upgradeAction(p, p.upgradeTo, true)
    : {
        ...upgradeAction(p, p.latest ?? "latest", false),
        label: "Upgrade",
        disabled: true,
        reason: p.version ? `Already on ${p.version}, the latest release.` : "The version in use is not known, so there is nothing to compare.",
      };
  const sync = p.tool ? syncAction(p, p.check === "stale") : { ...syncAction(p), disabled: true, reason: "ds is not installed in this project. Install its packages first." };
  const check = p.tool ? checkAction(p) : { ...checkAction(p), disabled: true, reason: "ds is not installed in this project. Install its packages first." };
  const open = p.designFile ? openDesignAction(p) : { ...openDesignAction(p), disabled: true, reason: "This project has no DESIGN.md." };
  return [sync, check, upgrade, open];
}

/** Shell for all four views of one project: loads it, shows the honest state, then the view. */
function ProjectPage({ view, children }: { view: View; children: (p: ProjectDetail) => ReactNode }) {
  const { id, q } = useProject();
  const crumbs = [{ to: "/components", label: "Design system" }];
  if (q.isLoading) {
    return (
      <Page title="Design system" crumbs={crumbs}>
        <Loading what="Reading this project's design files" />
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
  if (!p.adopted) return <NotAdopted p={p} />;
  const sub = `${p.design?.name ?? p.projectName} on ${p.version ?? "an unknown version"}${p.behind ? `, ${p.behind} behind ${p.latest}` : ""}. Tokens come from ${p.designFile ?? "DESIGN.md"}.`;
  return (
    <Page title={p.projectName} sub={sub} crumbs={crumbs} tabs={tabs(p)} actions={pageActions(p)}>
      {view !== "summary" && !p.design ? (
        <Empty
          title="The generated tokens are missing"
          body={`${p.files?.find((f) => f.kind === "spec")?.file ?? "design/spec.json"} does not exist yet. Sync writes it from DESIGN.md.`}
          action={p.tool ? syncAction(p, true) : undefined}
        />
      ) : (
        children(p)
      )}
    </Page>
  );
}

function NotAdopted({ p }: { p: ProjectDetail }) {
  const rows: FieldRow[] = [
    { field: "Uses the design system", value: <AdoptedTag state={p.state} /> },
    { field: "Project folder", value: <Mono>{p.path}</Mono>, action: { label: "Open project", kind: "nav", to: `/projects/${fmt.enc(p.project)}` } },
    { field: "DESIGN.md", value: p.designFile ? "Has design tokens, no ds.config.json" : "None", source: p.designFile ?? undefined },
    { field: "Latest release", value: p.latest ?? dash, source: p.system ? `${p.system.path}/releases` : undefined },
  ];
  return (
    <Page
      title={p.projectName}
      sub={p.isSystem ? "This is the design system itself. Its releases are what other projects vendor." : "This project does not use the design system yet."}
      crumbs={[{ to: "/components", label: "Design system" }]}
      actions={[{ label: "Open project", kind: "nav", to: `/projects/${fmt.enc(p.project)}` }]}
    >
      <Section title="State">
        <FieldTable rows={rows} />
      </Section>
      <Section title={p.isSystem ? "Releases" : "Adopt it"} note={p.adopt && !p.isSystem ? <Mono>{p.adopt.cwd}</Mono> : undefined}>
        {p.isSystem ? (
          <Empty title="Projects adopt a release of this checkout" body="See every version, what changed in it and which projects are on it." action={{ label: "Releases", kind: "nav", to: "/components/releases", tone: "primary" }} />
        ) : p.adopt ? (
          <div className="space-y-1 p-4">
            <p className="max-w-[80ch] text-mute">
              Run this in the project folder. It copies the release into vendor/, installs it and writes a starter DESIGN.md, ds.config.json and the generated files.
              Nothing existing is overwritten.
            </p>
            <pre className="overflow-x-auto rounded-md border border-hair bg-tint p-2 font-mono text-xs whitespace-pre-wrap select-all">{p.adopt.command}</pre>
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
  const rows: FieldRow[] = [
    { field: "Suggested", value: p.suggested?.label ?? "Nothing to do", action: suggested && !(suggested.kind === "nav" && suggested.to === projectTo(p.project)) ? suggested : undefined },
    {
      field: "Version in use",
      value: p.version ? <Go to={releaseTo(p.version)}>{p.version}</Go> : "Not known",
      source: ref ? `${ref.file} (${ref.section})` : "no reference in package.json",
      action: p.upgradeTo ? upgradeAction(p, p.upgradeTo) : undefined,
    },
    { field: "Latest release", value: p.latest ? <Go to={releaseTo(p.latest)}>{p.latest}</Go> : dash, source: p.system ? `${p.system.path}/releases` : undefined },
    { field: "Behind", value: p.behind == null ? "Not known" : p.behind === 0 ? "Up to date" : `${p.behind} ${p.behind === 1 ? "release" : "releases"}` },
    { field: "Installed", value: p.installed ?? "Not installed", source: p.tool ?? "node_modules/.bin/ds is missing" },
    { field: "Preset", value: p.preset ?? dash, source: p.designFile ?? undefined },
    {
      field: "Design source",
      value: p.designFile ? `Changed ${fmt.ago(p.designModified)}` : "Missing",
      source: p.designFile ?? undefined,
      action: p.designFile ? openDesignAction(p) : undefined,
    },
    { field: "Generated files", value: <CheckState row={p} />, source: p.checkResult?.command ?? p.checkResult?.reason, action: p.tool ? (p.check === "stale" ? syncAction(p, true) : checkAction(p)) : undefined },
    { field: "Last sync", value: when(p.lastSync) || "Never", source: spec?.path },
    {
      field: "Lint findings",
      value: p.lint == null ? "Not checked" : `${p.lint} (${p.lintColors ?? 0} colours, ${p.lintCopy ?? 0} copy)`,
      source: p.lintResult?.command ?? p.lintResult?.reason,
      action: p.lint ? { label: "Review lint", kind: "nav", to: `${projectTo(p.project)}/lint` } : undefined,
    },
    { field: "Parts used", value: p.parts ?? dash, source: `${p.filesScanned} source files read`, action: { label: "Components", kind: "nav", to: `${projectTo(p.project)}/components` } },
    { field: "Config", value: p.configFile ? "ds.config.json" : "Defaults (no ds.config.json)", source: p.configFile ?? undefined },
    { field: "Runs in", value: <Mono>{p.dsRoot}</Mono>, action: { label: "Open project", kind: "nav", to: `/projects/${fmt.enc(p.project)}` } },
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

const fileColumns = (p: ProjectDetail): Column<DesignFile>[] => [
  { key: "file", header: "File", value: (f) => f.file, mono: true },
  {
    key: "open",
    header: "Suggested",
    plain: true,
    cell: (f) =>
      f.exists ? (
        <ActionButton action={{ label: "Open file", kind: "launch", cmd: "ds.openFile", args: { id: p.project, file: f.path }, project: p.project }} />
      ) : p.tool ? (
        <ActionButton action={syncAction(p, true)} />
      ) : (
        dash
      ),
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

const vendorColumns: Column<Vendored>[] = [
  { key: "version", header: "Version", value: (v) => v.version, cell: (v) => <Go to={releaseTo(v.version)}>{v.version}</Go> },
  { key: "inUse", header: "In use", value: (v) => (v.inUse ? "Yes" : "No"), cell: (v) => (v.inUse ? <Tag tone="go">In use</Tag> : <span className="text-mute">Left over</span>) },
  { key: "modified", header: "Copied", value: (v) => v.modified, cell: (v) => (v.modified ? fmt.day(v.modified) : dash) },
];

export function ProjectSummary() {
  return (
    <ProjectPage view="summary">
      {(p) => {
        const flow = syncFlow(p);
        const check = p.checkResult;
        const messages = [...(check?.errors ?? []).map((e) => `error: ${e}`), ...(check?.warnings ?? []).map((w) => `warning: ${w}`)];
        return (
          <Split
            main={
              <>
                <Section title="State">
                  <FieldTable rows={summaryFields(p)} />
                </Section>
                <Section title="From DESIGN.md to generated files" note={check?.command ? <Mono>{check.command}</Mono> : check?.reason}>
                  <Flow nodes={flow.nodes} edges={flow.edges} height={Math.max(200, flow.nodes.filter((n) => n.col === 2).length * 84)} />
                  <DataTable
                    rows={p.files ?? []}
                    columns={fileColumns(p)}
                    rowKey={(f) => f.kind}
                    searchable={false}
                    tone={(f) => (f.stale || !f.exists ? "warn" : undefined)}
                    empty={{ title: "No design files", body: "Sync writes them from DESIGN.md." }}
                  />
                </Section>
                {messages.length || (check && !check.available) ? (
                  <Section title="What ds check said">
                    {check && !check.available ? (
                      <Empty title={check.reason ?? "ds check could not run"} body={check.fix} />
                    ) : (
                      <pre className="overflow-x-auto border-b border-hair p-4 font-mono text-xs whitespace-pre-wrap">{messages.join("\n")}</pre>
                    )}
                  </Section>
                ) : null}
              </>
            }
            side={
              <>
                <Section title="Design changes by day" note="commits to its files">
                  {p.history?.length ? (
                    <Bars data={p.history} series={[{ key: "commits", label: "Commits" }]} height={180} />
                  ) : (
                    <Empty title="No commits yet" body="DESIGN.md and its generated files have not been committed in this project." />
                  )}
                </Section>
                <Section title="Vendored releases" note={`${p.vendor.length} in the project`}>
                  <DataTable
                    rows={p.vendor}
                    columns={vendorColumns}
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
      }}
    </ProjectPage>
  );
}

// ---------------------------------------------------------------------------------------------
// Tokens

function sample(t: { fontFamily: string | null; fontSize: string | null; fontWeight: string | null; lineHeight: string | null; letterSpacing: string | null }) {
  return {
    fontFamily: t.fontFamily ?? undefined,
    fontSize: t.fontSize ?? undefined,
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
        return (
          <>
            <Section title="Roles" note={`${d.roles.length} roles, light and dark`}>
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
            <Section title="Colours" note={spec ? <Mono>{spec}</Mono> : undefined}>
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
            <Section title="Type scale" note={`${d.typography.length} styles, each shown in its own size`}>
              {d.typography.length ? (
                <Ruled
                  dropBlank
                  label="Type scale"
                  head={["Style", "Sample", "Size", "Weight", "Line", "Spacing", "Family"]}
                  rows={d.typography.map((t) => ({
                    key: t.name,
                    cells: [
                      <span className="font-semibold">{t.name}</span>,
                      <span style={sample(t)}>{d.name ?? p.projectName} 0123</span>,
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
                        cells: [<span className="font-semibold">{s.name}</span>, <Mono>{s.value}</Mono>, <span className="inline-block h-2.5 bg-act align-middle" style={{ width: s.value }} />],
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
                        cells: [<span className="font-semibold">{r.name}</span>, <Mono>{r.value}</Mono>, <span className="inline-block h-5 w-10 border border-rule bg-tint align-middle" style={{ borderRadius: r.value }} />],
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
                ? `How often each is styled in DESIGN.md and used in ${p.filesScanned} source files`
                : `Styled in DESIGN.md. None is used in the ${p.filesScanned} source files read`
            }>
            <DataTable
              rows={p.partsUsed ?? []}
              columns={filled(p.partsUsed ?? [], usageColumns)}
              rowKey={(u) => u.name}
              rowTo={(u) => (u.part ? partTo(u.part) : undefined)}
              initialSort={{ key: "declared", desc: true }}
              searchable={false}
              empty={{ title: "No parts in use", body: "DESIGN.md declares no components, and the source uses no part by name.", action: openDesignAction(p) }}
            />
          </Section>
          <Section title="Components" note={`${p.design!.components.length} declared in DESIGN.md`}>
            <DataTable
              rows={p.design!.components}
              columns={filled(p.design!.components, componentColumns)}
              rowKey={(c) => c.name}
              rowTo={(c) => (c.part ? partTo(c.part) : undefined)}
              empty={{ title: "No components", body: "DESIGN.md has no components section, so parts take their look from the preset alone.", action: openDesignAction(p) }}
            />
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
  const open = (f: Finding): ActionDef => ({ label: "Open file", kind: "launch", cmd: "ds.openFile", args: { id: p.project, file: f.file, line: f.line }, project: p.project });
  return [
    { key: "file", header: "File", value: (f) => f.file, mono: true },
    { key: "open", header: "Suggested", plain: true, cell: (f) => <ActionButton action={open(f)} /> },
    { key: "line", header: "Line", value: (f) => f.line, align: "right" },
    { key: "kind", header: "Kind", value: (f) => (f.kind === "color" ? "Colour" : "Copy"), cell: (f) => <Tag tone={f.kind === "color" ? "warn" : "none"}>{f.kind === "color" ? "Colour" : "Copy"}</Tag> },
    { key: "text", header: "Found", value: (f) => f.text, mono: true },
  ];
}

export function ProjectLint() {
  return (
    <ProjectPage view="lint">
      {(p) => {
        const lint = p.lintResult;
        const findings = lint?.findings ?? [];
        const byFile = Object.entries(
          findings.reduce<Record<string, { color: number; copy: number }>>((acc, f) => {
            const row = (acc[f.file] ??= { color: 0, copy: 0 });
            if (f.kind === "color") row.color += 1;
            else row.copy += 1;
            return acc;
          }, {}),
        )
          .map(([file, n]) => ({ file, ...n, total: n.color + n.copy }))
          .sort((a, b) => b.total - a.total)
          .slice(0, 12);
        return (
          <>
            {byFile.length > 1 ? (
              <Section title="Files with the most findings" note={lint?.summary ?? undefined}>
                <Bars
                  data={byFile}
                  xKey="file"
                  series={[
                    { key: "color", label: "Hardcoded colours", color: "var(--ds-role-tertiary)" },
                    { key: "copy", label: "Hardcoded copy", color: "var(--ds-role-primary)" },
                  ]}
                  horizontal
                  height={Math.max(120, byFile.length * 24 + 40)}
                  formatX={fileLabel}
                />
              </Section>
            ) : null}
            <Section title="Lint findings" note={lint?.command ? <Mono>{lint.command}</Mono> : undefined}>
              {lint && !lint.available ? (
                <Empty title={lint.reason ?? "ds lint could not run"} body={lint.fix} />
              ) : (
                <DataTable
                  rows={findings}
                  columns={lintColumns(p)}
                  rowKey={(f) => f.id}
                  empty={{ title: "No findings", body: "ds lint found no hardcoded colours or copy in this project's source." }}
                />
              )}
            </Section>
          </>
        );
      }}
    </ProjectPage>
  );
}
