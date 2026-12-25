import { useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  ActionButton, DataTable, Empty, FieldTable, Go, Loading, Mono, Page, Problem, Section, Split, Tag, fmt, useCall, useRunAction,
  type ActionDef, type Column, type FieldRow,
} from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { ComponentControl, ControlPlan, ControlProject, OptionSpec, ProjectChoice, RegisteredProject, SharedComponent } from "./control-types";

export const CONTROL = "/components/control";
const projectTo = (name: string) => `${CONTROL}/projects/${fmt.enc(name)}`;
const componentTo = (name: string) => `${CONTROL}/shared/${fmt.enc(name)}`;
const crumbs = [
  { to: "/components", label: "Design system" },
  { to: CONTROL, label: "Component control" },
];
const dash = <span className="text-mute/60">–</span>;

function Built({ status }: { status: string }) {
  return <Tag tone={status === "planned" ? "warn" : status === "started" ? "act" : "go"}>{titled(status)}</Tag>;
}
function titled(s: string) {
  return s ? s[0].toUpperCase() + s.slice(1) : "Unknown";
}

const componentColumns = (used: Map<string, number>): Column<SharedComponent>[] => [
  { key: "name", header: "Component", value: (c) => c.name, cell: (c) => <Go to={componentTo(c.name)}>{c.name}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (c) => <ActionButton action={{ label: "See projects", kind: "nav", to: componentTo(c.name) }} /> },
  { key: "status", header: "Status", value: (c) => c.status, cell: (c) => <Built status={c.status} /> },
  { key: "projects", header: "Projects", value: (c) => used.get(c.name) ?? 0, align: "right" },
  { key: "version", header: "Version", value: (c) => c.version, mono: true },
  { key: "kind", header: "Kind", value: (c) => c.kind },
  { key: "needs", header: "Needs", value: (c) => c.requires.length, align: "right" },
  { key: "summary", header: "What it is", value: (c) => c.summary },
];

const registerColumns: Column<RegisteredProject>[] = [
  { key: "name", header: "Project", value: (p) => p.name, cell: (p) => <Go to={projectTo(p.name)}>{p.name}</Go> },
  { key: "choose", header: "Suggested", plain: true, cell: (p) => <ActionButton action={{ label: "Choose components", kind: "nav", to: projectTo(p.name) }} /> },
  { key: "on", header: "On", value: (p) => p.components.length, align: "right" },
  { key: "github", header: "GitHub", value: (p) => p.github, mono: true },
  { key: "path", header: "Folder", value: (p) => p.path, mono: true },
];

function useControl() {
  return useCall<ComponentControl>("ds.componentControl", {}, { staleTime: 60_000 });
}

function usedBy(projects: RegisteredProject[]) {
  const out = new Map<string, number>();
  for (const p of projects) for (const c of p.components) out.set(c, (out.get(c) ?? 0) + 1);
  return out;
}

function Missing({ c }: { c?: ComponentControl }) {
  return (
    <Empty
      title={c?.reason ?? "component-control is not installed yet"}
      body={c?.fix}
      action={c?.project ? { label: "Open shared-components", kind: "nav", to: `/projects/${fmt.enc(c.project)}` } : undefined}
    />
  );
}

/** The short version on the Design system screen: each registered project and how many components it has on. */
export function ComponentControlSection() {
  const q = useControl();
  return (
    <Section title="Component control" actions={q.data?.available ? [{ label: "All components", kind: "nav", to: CONTROL }] : undefined}>
      {q.isLoading ? (
        <Loading what="Reading the shared components" />
      ) : q.error ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : !q.data?.available ? (
        <Missing c={q.data} />
      ) : (
        <DataTable
          rows={q.data.projects}
          columns={registerColumns.slice(0, 3)}
          rowKey={(p) => p.name}
          rowTo={(p) => projectTo(p.name)}
          searchable={false}
          empty={{ title: "No projects registered", body: "Add a project to choose its shared components.", action: { label: "Add a project", kind: "nav", to: `${CONTROL}/new` } }}
        />
      )}
    </Section>
  );
}

export function ControlScreen() {
  const q = useControl();
  const c = q.data;
  return (
    <Page
      title="Component control"
      sub="Which shared components each project has switched on. Changes are sent as a pull request."
      crumbs={crumbs.slice(0, 1)}
      actions={c?.available ? [{ label: "Add a project", kind: "nav", to: `${CONTROL}/new`, tone: "primary" }] : undefined}
    >
      {q.isLoading ? (
        <Loading what="Reading the shared components" />
      ) : q.error ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : !c?.available ? (
        <Missing c={c} />
      ) : (
        <>
          <Section title="Projects" note={c.checkout ? <Mono>{c.checkout}/registry/projects.json</Mono> : undefined}>
            <DataTable
              rows={c.projects}
              columns={registerColumns}
              rowKey={(p) => p.name}
              rowTo={(p) => projectTo(p.name)}
              empty={{ title: "No projects registered", body: "Add a project to choose its shared components." }}
            />
          </Section>
          <Section title="Shared components" note={`${c.components.length} on offer`}>
            <DataTable
              rows={c.components}
              columns={componentColumns(usedBy(c.projects))}
              rowKey={(x) => x.name}
              rowTo={(x) => componentTo(x.name)}
              initialSort={{ key: "projects", desc: true }}
              empty={{ title: "No shared components", body: "The checkout lists none." }}
            />
          </Section>
        </>
      )}
    </Page>
  );
}

export function SharedComponentScreen() {
  const name = fmt.dec(useParams().name);
  const q = useControl();
  const c = q.data?.components.find((x) => x.name === name);
  if (q.isLoading) return <Page title={name} crumbs={crumbs}><Loading what="Reading this component" /></Page>;
  if (q.error) return <Page title={name} crumbs={crumbs}><Problem error={q.error} retry={() => q.refetch()} /></Page>;
  if (!c) {
    return (
      <Page title={name} crumbs={crumbs}>
        {q.data?.available ? <Empty title={`No shared component is named ${name}`} action={{ label: "All components", kind: "nav", to: CONTROL }} /> : <Missing c={q.data} />}
      </Page>
    );
  }
  const on = q.data!.projects.filter((p) => p.components.includes(name));
  const neededBy = q.data!.components.filter((x) => x.requires.includes(name));
  const links = (names: string[]) => (names.length ? <span className="flex flex-wrap gap-x-2">{names.map((n) => <Go key={n} to={componentTo(n)}>{n}</Go>)}</span> : dash);
  const mono = (list?: string[]) => (list?.length ? <Mono>{list.join(", ")}</Mono> : dash);
  const fields: FieldRow[] = [
    { field: "Status", value: <Built status={c.status} /> },
    { field: "Version", value: <Mono>{c.version || "–"}</Mono> },
    { field: "Kind", value: c.kind || dash },
    { field: "Folder", value: <Mono>{c.path}</Mono> },
    { field: "Needs", value: links(c.requires) },
    { field: "Needed by", value: links(neededBy.map((x) => x.name)) },
    { field: "Packages", value: mono(c.provides.packages) },
    { field: "Environment", value: mono(c.provides.env) },
    { field: "Database schemas", value: mono(c.provides.schemas) },
  ];
  return (
    <Page title={c.name} sub={c.summary} crumbs={crumbs}>
      <Split
        main={
          <>
            <Section title="Projects with it on">
              <DataTable
                rows={on}
                columns={registerColumns}
                rowKey={(p) => p.name}
                rowTo={(p) => projectTo(p.name)}
                empty={{ title: "No project has it on", body: "Pick a project, then switch it on there.", action: { label: "Pick a project", kind: "nav", to: CONTROL } }}
              />
            </Section>
            <Section title="Options">
              <DataTable
                rows={Object.entries(c.options).map(([key, o]) => ({ key, ...o }))}
                columns={[
                  { key: "key", header: "Option", value: (o) => o.key, mono: true },
                  { key: "type", header: "Type", value: (o) => (o.enum ? o.enum.join(" or ") : o.type) },
                  { key: "default", header: "Default", value: (o) => (o.default === undefined ? null : JSON.stringify(o.default)), mono: true },
                  { key: "about", header: "What it does", value: (o) => o.description },
                ]}
                rowKey={(o) => o.key}
                empty={{ title: "No options", body: "This component is only on or off." }}
              />
            </Section>
          </>
        }
        side={<Section title="Details"><FieldTable rows={fields} /></Section>}
      />
    </Page>
  );
}

type Sets = Record<string, string>;
type Change = { on: string[]; off: string[]; set: string[] };

/** Plans the change, shows its diff, and offers the pull request for exactly that diff. */
function PlanPanel({ target, change, onSent }: { target: Record<string, unknown>; change: Change; onSent: (url: string | null) => void }) {
  const args = { ...target, ...change };
  const q = useCall<ControlPlan>("ds.controlPlan", args, { retry: false });
  const run = useRunAction();
  const [busy, setBusy] = useState(false);
  // The change as it is on GitHub now, when that moved after this one was planned. Kept with the change it is for.
  const asked = JSON.stringify(args);
  const [moved, setMoved] = useState<{ asked: string; diff: string } | null>(null);
  if (q.isLoading) return <Loading what="Working out the change" />;
  if (q.error) return <Problem title="This change cannot be planned" error={q.error} retry={() => q.refetch()} />;
  const p = q.data;
  if (!p) return null;
  const newer = moved?.asked === asked ? moved.diff : null;
  const diff = newer ?? p.diff;
  const send: ActionDef = {
    label: "Open pull request",
    kind: "change",
    cmd: "ds.controlApply",
    args: { ...args, diff },
    refresh: ["ds", "changes", "pulls"],
  };
  return (
    <div className="space-y-3 p-4">
      {p.refused.map((r) => (
        <p key={r.component + r.code + r.reason} role="alert" className="text-stop">
          {r.component ? `${r.component}: ` : ""}{r.reason}
        </p>
      ))}
      {p.added.map((a) => (
        <p key={a.component}>
          <b>{a.component}</b> is switched on too, because {a.requiredBy.join(" and ")} needs it.
        </p>
      ))}
      {p.warnings.map((w) => (
        <p key={w} className="text-mute">{w}</p>
      ))}
      {p.ok && !p.changed ? <p>The register already says this, so there is nothing to send.</p> : null}
      {p.ok && p.changed ? (
        <>
          {newer ? <p role="alert" className="font-semibold text-warn">The register changed on GitHub since you checked. This is the change now. Nothing has been sent.</p> : null}
          <pre aria-label="Change to the register" className="max-h-96 overflow-auto rounded-md border border-hair bg-tint p-2 font-mono text-xs">
            {diff.split("\n").map((l, i) => (
              <div key={i} className={/^\+(?!\+\+)/.test(l) ? "text-go" : /^-(?!--)/.test(l) ? "text-stop" : "text-mute"}>{l || " "}</div>
            ))}
          </pre>
          <Button
            size="sm"
            disabled={busy}
            className="bg-act text-act-on hover:bg-act/85"
            onClick={async () => {
              setBusy(true);
              const r = await run(send);
              setBusy(false);
              if (!r || r.dryRun) return;
              if (r.ok !== false && r.done) onSent(typeof r.url === "string" ? r.url : null);
              else if (typeof r.diff === "string") setMoved({ asked, diff: r.diff });
            }}
          >
            {busy ? "Sending…" : send.label}
          </Button>
          <p className="text-xs text-mute">This records the choice. It installs nothing in the project.</p>
        </>
      ) : null}
    </div>
  );
}

function Sent({ url }: { url: string | null }) {
  return (
    <div className="space-y-2 p-4" role="status">
      <p><b>Pull request opened.</b> The change counts once it is merged and shared-components is pulled.</p>
      {url ? <Mono className="select-all">{url}</Mono> : null}
      <div><ActionButton action={{ label: "See pull requests", kind: "nav", to: "/pulls" }} /></div>
    </div>
  );
}

function OptionField({ id, spec, value, wrong, onChange }: { id: string; spec: OptionSpec; value: string; wrong: boolean; onChange: (v: string) => void }) {
  const invalid = wrong ? { "aria-invalid": true, "aria-describedby": `${id}-wrong` } : {};
  const choices = spec.enum ?? (spec.type === "boolean" ? ["true", "false"] : null);
  if (choices) {
    return (
      <select id={id} {...invalid} value={value} onChange={(e) => onChange(e.target.value)} className="h-7 rounded-md border border-rule/40 bg-background px-2">
        <option value="">Not set</option>
        {choices.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
    );
  }
  // Taken when the person leaves the field, so the plan is not worked out again on every key.
  return (
    <Input
      key={value}
      id={id}
      {...invalid}
      defaultValue={value}
      onBlur={(e) => e.target.value !== value && onChange(e.target.value)}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      className="h-7 font-mono"
    />
  );
}

const shown = (v: unknown) => (v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v));

export function ControlProjectScreen() {
  const name = fmt.dec(useParams().name);
  // A fresh screen per project, so choices made for one never carry over to the next.
  return <ProjectChooser key={name} name={name} />;
}

function ProjectChooser({ name }: { name: string }) {
  const control = useControl();
  const q = useCall<ControlProject>("ds.controlProject", { name });
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [sets, setSets] = useState<Sets>({});
  const [sent, setSent] = useState<{ url: string | null } | null>(null);
  const changeRef = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => q.data?.components ?? [], [q.data]);

  const isOn = (c: ProjectChoice) => picked[c.name] ?? c.state === "on";
  const change: Change = {
    on: rows.filter((c) => c.state === "off" && picked[c.name]).map((c) => c.name),
    off: rows.filter((c) => c.state === "on" && picked[c.name] === false).map((c) => c.name),
    // Options of a component that is off would be refused, so they wait until it is on again.
    set: Object.entries(sets).filter(([k, v]) => v !== "" && rows.some((c) => isOn(c) && k.startsWith(`${c.name}.`))).map(([k, v]) => `${k}=${v}`),
  };
  const count = change.on.length + change.off.length + change.set.length;
  const touched = count > 0;
  // The same question the change panel asks, so it is answered once and shared.
  const planned = useCall<ControlPlan>("ds.controlPlan", { name, ...change }, { retry: false, enabled: touched && !sent });
  const refusedOption = (component: string, option: string) =>
    touched ? planned.data?.refused.find((r) => r.component === component && r.option === option)?.reason : undefined;

  if (q.isLoading) return <Page title={name} crumbs={crumbs}><Loading what="Reading its components" /></Page>;
  if (q.error || !q.data) return <Page title={name} crumbs={crumbs}><Problem error={q.error} retry={() => q.refetch()} /></Page>;

  const entry = q.data.entry;
  const specs = new Map((control.data?.components ?? []).map((c) => [c.name, c.options]));
  const withOptions = rows.filter((c) => isOn(c) && Object.keys(specs.get(c.name) ?? {}).length);
  const columns: Column<ProjectChoice>[] = [
    { key: "name", header: "Component", value: (c) => c.name, cell: (c) => <Go to={componentTo(c.name)}>{c.name}</Go> },
    {
      key: "state",
      header: "On",
      value: (c) => isOn(c),
      cell: (c) => (
        <Switch
          size="sm"
          aria-label={`${c.name} for ${name}`}
          checked={isOn(c)}
          onCheckedChange={(v) => {
            setSent(null);
            setPicked((p) => ({ ...p, [c.name]: v }));
          }}
        />
      ),
    },
    { key: "status", header: "Status", value: (c) => c.status, cell: (c) => <Built status={c.status} /> },
    { key: "requiredBy", header: "Needed by", value: (c) => c.requiredBy.join(", ") },
    { key: "version", header: "Version", value: (c) => c.version, mono: true },
    { key: "summary", header: "What it is", value: (c) => c.summary },
  ];
  return (
    <Page
      title={name}
      sub="Switch shared components on or off, check the change, then send it as a pull request."
      crumbs={crumbs}
      actions={entry?.project ? [{ label: "Open project", kind: "nav", to: `/projects/${fmt.enc(entry.project)}` }] : undefined}
    >
      {q.data.unknown.length ? <p role="alert" className="px-4 py-2 text-warn">The register names components that do not exist: {q.data.unknown.join(", ")}.</p> : null}
      <Split
        main={
          <Section title="Shared components" note={`${rows.filter(isOn).length} of ${rows.length} on`}>
            <DataTable
              rows={rows}
              columns={columns}
              rowKey={(c) => c.name}
              tone={(c) => (picked[c.name] !== undefined && isOn(c) !== (c.state === "on") ? "act" : undefined)}
              empty={{ title: "No shared components", body: "The checkout lists none." }}
            />
          </Section>
        }
        side={
          <>
            <div ref={changeRef} />
            <Section title="Your change">
              {sent ? (
                <Sent url={sent.url} />
              ) : touched ? (
                <PlanPanel
                  target={{ name }}
                  change={change}
                  onSent={(url) => {
                    setSent({ url });
                    setPicked({});
                    setSets({});
                  }}
                />
              ) : (
                <Empty title="Nothing changed yet" body="Flip a switch and the exact change appears here." />
              )}
            </Section>
            {withOptions.map((c) => (
              <Section key={c.name} title={`${c.name} options`}>
                <div className="space-y-3 p-4">
                  {Object.entries(specs.get(c.name) ?? {}).map(([key, spec]) => {
                    const id = `${c.name}.${key}`;
                    const wrong = refusedOption(c.name, key);
                    return (
                      <div key={id} className="space-y-1">
                        <Label htmlFor={id}>{key}</Label>
                        <OptionField
                          id={id}
                          spec={spec}
                          wrong={!!wrong}
                          value={sets[id] ?? shown(c.options[key])}
                          onChange={(v) => {
                            setSent(null);
                            setSets((s) => ({ ...s, [id]: v }));
                          }}
                        />
                        {wrong ? <p id={`${id}-wrong`} className="text-xs text-stop">{wrong}</p> : null}
                        {spec.description ? <p className="text-xs text-mute">{spec.description}</p> : null}
                      </div>
                    );
                  })}
                </div>
              </Section>
            ))}
          </>
        }
      />
      {touched ? (
        // On a narrow window the change sits below the whole list, so say it is there.
        <div className="sticky bottom-0 border-t-2 border-rule bg-background p-2 xl:hidden">
          <Button className="w-full bg-act text-act-on hover:bg-act/85" onClick={() => changeRef.current?.scrollIntoView({ block: "start" })}>
            Review {count === 1 ? "1 change" : `${count} changes`}
          </Button>
        </div>
      ) : null}
    </Page>
  );
}

export function NewControlProject() {
  const control = useControl();
  const projects = useCall<{ projects: { id: string; name: string; path: string }[] }>("projects.list");
  const [folder, setFolder] = useState("");
  const [name, setName] = useState("");
  const [github, setGithub] = useState("");
  const [on, setOn] = useState<string[]>([]);
  const [review, setReview] = useState(false);
  const [sent, setSent] = useState<{ url: string | null } | null>(null);
  const c = control.data;
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    setReview(false);
    setSent(null);
    set(v);
  };
  if (control.isLoading) return <Page title="Add a project" crumbs={crumbs}><Loading what="Reading the shared components" /></Page>;
  if (!c?.available) return <Page title="Add a project" crumbs={crumbs}><Missing c={c} /></Page>;
  const taken = new Set(c.projects.map((p) => p.project));
  const free = (projects.data?.projects ?? []).filter((p) => !taken.has(p.id));
  const base = c.template?.on ?? [];
  const offered = c.components.filter((x) => c.template?.offered.includes(x.name) && !base.includes(x.name));
  return (
    <Page title="Add a project" sub={c.template?.summary ?? "Register a project and choose its shared components."} crumbs={crumbs}>
      <Split
        main={
          <>
            <Section title="Project">
              <div className="grid max-w-xl gap-3 p-4">
                <div className="space-y-1">
                  <Label htmlFor="folder">Folder</Label>
                  <select
                    id="folder"
                    value={folder}
                    className="h-7 w-full rounded-md border border-rule/40 bg-background px-2"
                    onChange={(e) => {
                      const p = free.find((x) => x.id === e.target.value);
                      edit(setFolder)(e.target.value);
                      setName((p?.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""));
                    }}
                  >
                    <option value="">Choose a project on this Mac</option>
                    {free.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="name">Name in the register</Label>
                  <Input id="name" value={name} onChange={(e) => edit(setName)(e.target.value)} className="h-7" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="github">GitHub repository (optional)</Label>
                  <Input id="github" placeholder="owner/name" value={github} onChange={(e) => edit(setGithub)(e.target.value)} className="h-7 font-mono" />
                </div>
              </div>
            </Section>
            <Section title="Shared components" note={base.length ? `${base.join(", ")} comes with every new project` : undefined}>
              <DataTable
                rows={offered}
                columns={[
                  { key: "name", header: "Component", value: (x) => x.name, cell: (x) => <Go to={componentTo(x.name)}>{x.name}</Go> },
                  {
                    key: "on",
                    header: "On",
                    value: (x) => on.includes(x.name),
                    cell: (x) => (
                      <Switch size="sm" aria-label={`${x.name} for the new project`} checked={on.includes(x.name)} onCheckedChange={(v) => edit(setOn)(v ? [...on, x.name] : on.filter((n) => n !== x.name))} />
                    ),
                  },
                  { key: "status", header: "Status", value: (x) => x.status, cell: (x) => <Built status={x.status} /> },
                  { key: "summary", header: "What it is", value: (x) => x.summary },
                ]}
                rowKey={(x) => x.name}
                empty={{ title: "Nothing more on offer", body: "The template offers no other component." }}
              />
            </Section>
          </>
        }
        side={
          <Section title="Your change">
            {sent ? (
              <Sent url={sent.url} />
            ) : review ? (
              <PlanPanel target={{ newName: name, path: fromHome(folder), ...(github ? { github } : {}) }} change={{ on, off: [], set: [] }} onSent={(url) => setSent({ url })} />
            ) : (
              <div className="space-y-2 p-4">
                <p className="text-mute">Choose the folder and components, then check the exact change.</p>
                <Button size="sm" disabled={!folder || !name} onClick={() => setReview(true)} className="bg-act text-act-on hover:bg-act/85">
                  Check the change
                </Button>
              </div>
            )}
          </Section>
        }
      />
    </Page>
  );
}

/** The register keeps folders relative to home, so it reads the same on every Mac. */
function fromHome(folder: string) {
  return folder.replace(/^\/Users\/[^/]+\//, "~/");
}
