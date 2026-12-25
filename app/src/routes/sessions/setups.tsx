import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { keepPreviousData } from "@tanstack/react-query";
import {
  ActionButton, DataTable, Empty, FieldTable, Loading, Mono, Page, Problem, Section, Split, Tag, fmt, useCall, useRunAction,
  type ActionDef, type Column,
} from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ProjectCell, TABS, dash, setupPath, useSettled } from "./shared";
import { filled } from "../filled";
import type { SessionList, SessionRow, SetupFields, SetupGet, SetupList, SetupOptions, SetupPreview, SetupRow } from "./types";

const NONE = "__default";

function startAction(s: Pick<SetupRow, "id" | "name" | "projectPath">, label = "Start"): ActionDef {
  return { label, kind: "launch", cmd: "sessions.new", args: { setup: s.id }, tone: "primary", project: s.projectPath ?? undefined, refresh: ["sessions", "setups"] };
}

const columns: Column<SetupRow>[] = [
  { key: "name", header: "Setup", value: (s) => s.name },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    cell: (s) => <ActionButton action={{ ...startAction(s), disabled: s.problems.length > 0, reason: s.problems[0] }} />,
  },
  { key: "runtime", header: "Runtime", value: (s) => s.runtimeLabel },
  { key: "model", header: "Model", value: (s) => s.model || "Runtime default", cell: (s) => (s.model ? <Mono>{s.model}</Mono> : <span className="text-mute">Runtime default</span>) },
  { key: "effort", header: "Effort", value: (s) => s.effort },
  { key: "mode", header: "Permissions", value: (s) => s.permissionMode },
  {
    key: "folder",
    header: "Starts in",
    value: (s) => s.projectName || "The current context",
    cell: (s) => (s.project ? <ProjectCell path={s.projectPath} name={s.projectName} known={s.projectKnown} /> : <span className="text-mute">The current context</span>),
  },
  { key: "dirs", header: "More folders", value: (s) => s.addDirs.length || null, align: "right" },
  { key: "prompt", header: "First prompt", value: (s) => s.prompt },
  { key: "used", header: "Used", value: (s) => s.used, align: "right" },
  { key: "lastUsed", header: "Last used", value: (s) => s.lastUsed, cell: (s) => fmt.ago(s.lastUsed) },
  { key: "problems", header: "Problems", value: (s) => s.problems.length || null, cell: (s) => (s.problems.length ? <Tag tone="warn">{s.problems[0]}</Tag> : null) },
  { key: "command", header: "Runs", value: (s) => s.command, mono: true },
];

interface Habit {
  key: string;
  project: string | null;
  projectName: string;
  known: boolean;
  runtime: string;
  model: string;
  mode: string;
  sessions: number;
  last: string | null;
}

/** The ways sessions were really started in the last 30 days, most used first. */
export function habits(sessions: SessionRow[], saved: Pick<SetupRow, "runtime" | "model" | "permissionMode" | "projectPath">[]): Habit[] {
  const by = new Map<string, Habit>();
  for (const s of sessions) {
    if (!s.project || !s.projectKnown || !s.model) continue;
    const key = [s.project, s.runtime, s.model].join("|");
    const h = by.get(key) ?? { key, project: s.project, projectName: s.projectName, known: s.projectKnown, runtime: s.runtime, model: s.model, mode: s.permissionMode, sessions: 0, last: s.lastActive };
    h.sessions += 1;
    if ((s.lastActive ?? "") > (h.last ?? "")) h.last = s.lastActive;
    if (!h.mode) h.mode = s.permissionMode; // rows come newest first, so this keeps the latest one recorded
    by.set(key, h);
  }
  const taken = (h: Habit) => saved.some((x) => x.projectPath === h.project && x.model === h.model && x.permissionMode === h.mode && (x.runtime === "codex") === (h.runtime === "Codex"));
  return [...by.values()].filter((h) => h.sessions > 1 && !taken(h)).sort((a, b) => b.sessions - a.sessions).slice(0, 12);
}

const habitTo = (h: Habit) =>
  `/setups/new?${new URLSearchParams({ name: h.projectName, runtime: h.runtime === "Codex" ? "codex" : "claude", model: h.model, permissionMode: h.mode, project: h.project ?? "" }).toString()}`;

const habitColumns: Column<Habit>[] = [
  { key: "project", header: "Project", value: (h) => h.projectName },
  { key: "suggested", header: "Suggested", plain: true, cell: (h) => <ActionButton action={{ label: "Save as a setup", kind: "nav", to: habitTo(h), tone: "primary" }} /> },
  { key: "runtime", header: "Runtime", value: (h) => h.runtime },
  { key: "model", header: "Model", value: (h) => h.model, mono: true },
  { key: "mode", header: "Permissions", value: (h) => h.mode },
  { key: "sessions", header: "Sessions", value: (h) => h.sessions, align: "right" },
  { key: "last", header: "Last used", value: (h) => h.last, cell: (h) => fmt.ago(h.last) },
];

function FromYourSessions({ saved }: { saved: SetupRow[] }) {
  const q = useCall<SessionList>("sessions.list", { days: 30 }, { staleTime: 60_000, retry: false });
  const rows = useMemo(() => habits(q.data?.sessions ?? [], saved), [q.data, saved]);
  if (!rows.length) return null;
  return (
    <Section title="How you usually start" note="Repeated in the last 30 days and not saved yet">
      <DataTable rows={rows} columns={filled(rows, habitColumns)} rowKey={(h) => h.key} rowTo={habitTo} projectOf={(h) => h.project} searchable={false} />
    </Section>
  );
}

export function SetupsScreen() {
  const q = useCall<SetupList>("setups.list");
  const data = q.data;
  const newSetup: ActionDef = { label: "New setup", kind: "nav", to: "/setups/new", tone: "primary" };
  return (
    <Page title="Session setups" sub="A saved way to start a session: runtime, model, permissions, folders and a first prompt." tabs={TABS} actions={[newSetup]}>
      <Section title="Setups" note={data ? <Mono>{data.file}</Mono> : undefined}>
        {q.isLoading ? (
          <Loading what="Reading your setups" />
        ) : q.error ? (
          <Problem error={q.error} retry={() => q.refetch()} />
        ) : (
          <DataTable
            rows={data?.setups ?? []}
            columns={columns}
            rowKey={(s) => s.id}
            rowTo={(s) => setupPath(s.id)}
            tone={(s) => (s.problems.length ? "warn" : undefined)}
            projectOf={(s) => s.projectPath}
            empty={{
              title: "No setups yet",
              body: "Save the model, permission mode and folders you use for a kind of work, then start sessions from it with one click.",
              action: newSetup,
            }}
          />
        )}
      </Section>
      {data ? <FromYourSessions saved={data.setups} /> : null}
    </Page>
  );
}

const BLANK: SetupFields = { id: "", name: "", runtime: "claude", model: "", effort: "", permissionMode: "", project: "", addDirs: [], prompt: "", notes: "" };

function pick(s: SetupRow): SetupFields {
  return {
    id: s.id, name: s.name, runtime: s.runtime, model: s.model, effort: s.effort, permissionMode: s.permissionMode,
    project: s.project, addDirs: s.addDirs, prompt: s.prompt, notes: s.notes,
  };
}

function Field({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 items-start gap-x-3 gap-y-1 border-b border-hair px-4 py-1.5 sm:grid-cols-[11rem_minmax(0,1fr)]">
      <div className="pt-1.5">
        <Label htmlFor={htmlFor} className="text-mute">
          {label}
        </Label>
      </div>
      <div className="min-w-0">
        {children}
        {hint ? <p className="mt-1 text-xs text-mute">{hint}</p> : null}
      </div>
    </div>
  );
}

/** A select where the first choice means "leave it to the runtime". Keeps a saved value that is not in the list. */
function Choice({ id, value, onChange, options, none }: { id: string; value: string; onChange: (v: string) => void; options: string[]; none: string }) {
  const all = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
      <SelectTrigger id={id} size="sm" className="w-full max-w-sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{none}</SelectItem>
        {all.map((o) => (
          <SelectItem key={o} value={o}>
            {o}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function WhatWillRun({ preview, loading }: { preview?: SetupPreview; loading: boolean }) {
  if (!preview) return loading ? <Loading what="Working out the command" /> : <Empty title="Nothing to show yet" />;
  return (
    <>
      {preview.problems.map((p) => (
        <div key={p} className="border-b border-hair bg-warn-soft/70 px-4 py-1.5 text-warn-soft-on" role="alert">
          {p}
        </div>
      ))}
      {preview.notes?.map((n) => (
        <div key={n} className="border-b border-hair px-4 py-1.5 text-mute">
          {n}
        </div>
      ))}
      {preview.valid ? (
        <>
          <pre aria-label="Command that will run" className="border-b border-hair bg-tint px-4 py-2 font-mono text-xs break-all whitespace-pre-wrap">
            {preview.command}
          </pre>
          <FieldTable
            rows={[
              { field: "Opens in", value: preview.terminal ?? dash },
              { field: "Folder", value: preview.cwd ? <Mono>{preview.cwd}</Mono> : "The project set in the header" },
              ...preview.flags.map((f, i) => ({
                key: `${f.flag} ${i}`,
                field: f.flag,
                value: (
                  <>
                    {f.set ? <Mono>{f.value}</Mono> : <span className="font-normal text-mute">Not set</span>}
                    <span className="block text-xs font-normal text-mute">{f.meaning}</span>
                  </>
                ),
              })),
            ]}
          />
        </>
      ) : null}
    </>
  );
}

export function SetupScreen() {
  const id = fmt.dec(useParams().id);
  const isNew = id === "new";
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const run = useRunAction();
  const q = useCall<SetupGet>("setups.get", { id });
  const projects = useCall<{ projects: { id: string; name: string }[] }>("projects.list", {}, { staleTime: 60_000, retry: false });
  const saved = q.data?.found ? q.data.setup : undefined;

  const [form, setForm] = useState<SetupFields | null>(null);
  // Fill the form once what is saved (or the address, for a new setup) is known.
  useEffect(() => {
    if (form || !q.data) return;
    if (saved) setForm(pick(saved));
    else if (isNew)
      setForm({
        ...BLANK,
        name: params.get("name") ?? "",
        runtime: params.get("runtime") === "codex" ? "codex" : "claude",
        model: params.get("model") ?? "",
        permissionMode: params.get("permissionMode") ?? "",
        project: params.get("project") ?? "",
      });
  }, [form, q.data, saved, isNew, params]);

  const settled = useSettled(form, 250);
  const preview = useCall<SetupPreview>("setups.preview", { setup: settled ?? BLANK }, { enabled: !!settled, placeholderData: keepPreviousData });
  const options: SetupOptions | undefined = q.data?.options;
  const dirty = useMemo(() => !!form && (isNew || !saved || JSON.stringify(form) !== JSON.stringify(pick(saved))), [form, saved, isNew]);
  const crumbs = [{ to: "/setups", label: "Session setups" }];

  if (q.isLoading) return <Page title="Setup" crumbs={crumbs}><Loading what="Reading your setups" /></Page>;
  if (q.error) return <Page title="Setup" crumbs={crumbs}><Problem error={q.error} retry={() => q.refetch()} /></Page>;
  if (!isNew && !saved) {
    return (
      <Page title="Setup not found" crumbs={crumbs}>
        <Empty title="There is no setup at this address" body={q.data?.reason} action={{ label: "Back to setups", kind: "nav", to: "/setups" }} />
      </Page>
    );
  }
  if (!form || !options) return <Page title="Setup" crumbs={crumbs}><Loading /></Page>;

  const set = <K extends keyof SetupFields>(key: K, value: SetupFields[K]) => setForm({ ...form, [key]: value });
  const runtime = options.runtimes.find((r) => r.id === form.runtime);
  const codex = form.runtime === "codex";
  const projectChoices = (projects.data?.projects ?? []).map((p) => p.id);
  const fixedFolder = form.project !== "";

  const save = async () => {
    const result = await run({ label: "Save setup", kind: "change", cmd: "setups.save", args: { setup: form }, refresh: ["setups"] });
    const newId = typeof result?.id === "string" ? result.id : "";
    if (result?.done && newId && isNew) navigate(setupPath(newId), { replace: true });
  };
  const duplicate = async () => {
    const result = await run({ label: "Duplicate", kind: "change", cmd: "setups.duplicate", args: { id }, refresh: ["setups"] });
    if (result?.done && typeof result.id === "string") navigate(setupPath(result.id));
  };
  const remove = async () => {
    const result = await run({ label: "Delete setup", kind: "change", cmd: "setups.delete", args: { id }, tone: "stop", refresh: ["setups"] });
    if (result?.done && result.ok !== false) navigate("/setups");
  };
  const blocked = dirty ? "Save the setup first." : preview.data?.problems[0];

  const main = (
    <Section
      title="Setup"
      note={
        <span className="flex items-center gap-1.5">
          {dirty ? <Tag tone="warn">Not saved</Tag> : <Tag tone="go">Saved</Tag>}
          <Button size="xs" className="border border-act bg-act font-semibold text-act-on hover:bg-act/85" disabled={!dirty || !form.name.trim()} onClick={() => void save()}>
            Save setup
          </Button>
          {saved ? (
            <Button size="xs" variant="outline" disabled={!dirty} onClick={() => setForm(pick(saved))}>
              Undo changes
            </Button>
          ) : null}
        </span>
      }
    >
      <Field label="Name" htmlFor="setup-name" hint="Your own words for this kind of work.">
        <Input id="setup-name" className="max-w-sm" value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Product build" />
      </Field>
      <Field label="Runtime" htmlFor="setup-runtime" hint={runtime && !runtime.installed ? `${runtime.label} is not installed on this Mac.` : undefined}>
        <Select value={form.runtime} onValueChange={(v) => setForm({ ...form, runtime: v, model: "", effort: "", permissionMode: "" })}>
          <SelectTrigger id="setup-runtime" size="sm" className="w-full max-w-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.runtimes.map((r) => (
              <SelectItem key={r.id} value={r.id}>
                {r.label}
                {r.installed ? "" : " (not installed)"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field label="Model" htmlFor="setup-model" hint="Models your sessions on this Mac have used are listed.">
        <Choice id="setup-model" value={form.model} onChange={(v) => set("model", v)} options={options.models[form.runtime] ?? []} none="Runtime default" />
      </Field>
      {codex ? null : (
        <Field label="Effort" htmlFor="setup-effort">
          <Choice id="setup-effort" value={form.effort} onChange={(v) => set("effort", v)} options={options.efforts} none="Runtime default" />
        </Field>
      )}
      <Field label="Permission mode" htmlFor="setup-mode" hint={codex ? "When Codex must ask before it runs a command." : "What Claude Code may do without asking."}>
        <Choice id="setup-mode" value={form.permissionMode} onChange={(v) => set("permissionMode", v)} options={options.permissionModes[form.runtime] ?? []} none="Runtime default" />
      </Field>
      <Field label="Always start in one folder" htmlFor="setup-fixed" hint={fixedFolder ? undefined : "Off: it starts in the project set in the header when you start it."}>
        <Switch
          id="setup-fixed"
          checked={fixedFolder}
          onCheckedChange={(on) => set("project", on ? (projectChoices[0] ?? "~") : "")}
        />
      </Field>
      {fixedFolder ? (
        <Field label="Folder" htmlFor="setup-project" hint="Pick a project, or type any folder below.">
          <Choice id="setup-project" value={form.project} onChange={(v) => set("project", v)} options={projectChoices} none="No folder" />
          <Input aria-label="Folder path" className="mt-1 max-w-xl font-mono text-xs" value={form.project} onChange={(e) => set("project", e.target.value)} />
        </Field>
      ) : null}
      <Field label="More folders" htmlFor="setup-dirs" hint="One folder per line. The session may read and change these too.">
        <Textarea
          id="setup-dirs"
          className="max-w-xl font-mono text-xs"
          rows={2}
          value={form.addDirs.join("\n")}
          onChange={(e) => set("addDirs", e.target.value.split("\n"))}
          placeholder="~/projects/shared-components"
        />
      </Field>
      <Field label="First prompt" htmlFor="setup-prompt" hint="Sent as the first message. Leave empty to start with nothing typed.">
        <Textarea id="setup-prompt" className="max-w-xl" rows={3} value={form.prompt} onChange={(e) => set("prompt", e.target.value)} />
      </Field>
      <Field label="Notes" htmlFor="setup-notes" hint="For you. Never sent to the agent.">
        <Textarea id="setup-notes" className="max-w-xl" rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} />
      </Field>
    </Section>
  );

  const side = (
    <>
      <Section
        title="What will run"
        note={
          saved ? (
            <ActionButton action={{ ...startAction(saved), disabled: !!blocked, reason: blocked }} />
          ) : (
            "Save it to start it"
          )
        }
      >
        <WhatWillRun preview={preview.data} loading={preview.isLoading} />
      </Section>
      {preview.data?.valid ? (
        <Section title="What the session will load" note="Read by the runtime when it starts">
          <DataTable
            rows={preview.data.loads}
            columns={[
              { key: "what", header: "What", value: (l) => l.what },
              { key: "state", header: "State", value: (l) => (l.exists ? "Loads" : "Not there"), cell: (l) => (l.exists ? <Tag tone="go">Loads</Tag> : <span className="text-mute">Not there</span>) },
              { key: "scope", header: "Scope", value: (l) => l.scope },
              { key: "path", header: "File", value: (l) => l.path, mono: true },
              { key: "changed", header: "Changed", value: (l) => l.changed, cell: (l) => fmt.ago(l.changed) },
              { key: "bytes", header: "Size", value: (l) => l.bytes, cell: (l) => fmt.bytes(l.bytes), align: "right" },
            ]}
            rowKey={(l) => l.path}
            searchable={false}
          />
        </Section>
      ) : null}
      {saved ? (
        <Section title="About this setup">
          <FieldTable
            rows={[
              { field: "Saved in", value: <Mono>{q.data?.file}</Mono>, source: `id ${saved.id}` },
              { field: "Created", value: fmt.dateTime(saved.created) || dash },
              { field: "Last changed", value: saved.updated ? `${fmt.dateTime(saved.updated)} (${fmt.ago(saved.updated)})` : dash },
              { field: "Sessions started", value: String(saved.used) },
              { field: "Last used", value: saved.lastUsed ? fmt.ago(saved.lastUsed) : "Never" },
            ]}
          />
          <div className="flex items-center gap-1.5 px-4 py-2">
            <Button size="xs" variant="outline" onClick={() => void duplicate()}>
              Duplicate
            </Button>
            <Button size="xs" variant="outline" className="border-stop text-stop hover:bg-stop-soft" onClick={() => void remove()}>
              Delete setup
            </Button>
          </div>
        </Section>
      ) : null}
    </>
  );

  return (
    <Page
      title={isNew ? "New setup" : form.name || "Setup"}
      sub="Pick how sessions start, then save. “What will run” is the exact command."
      crumbs={crumbs}
    >
      <Split main={main} side={side} />
    </Page>
  );
}
