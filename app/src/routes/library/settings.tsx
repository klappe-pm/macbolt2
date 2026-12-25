import type { ReactNode } from "react";
import {
  ActionButton,
  DataTable,
  FieldTable,
  Go,
  Loading,
  Mono,
  Page,
  Problem,
  Section,
  Status,
  Tag,
  fmt,
  useCall,
  useUi,
  type ActionDef,
  type Column,
  type FieldRow,
} from "@/components/bolt";
import { FileSource, Pick, SavePick, SaveSwitch, SaveText, lastPart, openFile, revealPath } from "./parts";
import type { AppRow, DataFile, SettingsData, SourceRow, ToolList, ToolRow, UpdateInfo } from "./types";

/** Changing where projects are looked for changes most other screens, so refresh them too. */
const save = (patch: Record<string, unknown>, label = "Save", wide = false): ActionDef => ({
  label,
  kind: "change",
  cmd: "settings.save",
  args: { patch },
  refresh: wide ? ["settings", "projects", "repos", "spaces"] : ["settings"],
});

/**
 * Opens one of the fixed web links or MacBolt's own folder through the core's list. A `change`: nothing here
 * belongs to a project, so there is no context to ask for.
 */
const open = (which: string, label = "Open"): ActionDef => ({ label, kind: "change", cmd: "settings.openDoc", args: { which }, refresh: [] });

const dash = <span className="text-mute/60">–</span>;

/** The screen that needs each tool, so a row leads to what it is used for. */
const TOOL_SCREENS: Record<string, { to: string; label: string }> = {
  git: { to: "/repos", label: "Repositories" },
  gh: { to: "/pulls", label: "Pull requests" },
  node: { to: "/projects", label: "Projects" },
  pnpm: { to: "/projects", label: "Projects" },
  cargo: { to: "/projects", label: "Projects" },
  docker: { to: "/containers", label: "Containers" },
  vercel: { to: "/vercel", label: "Vercel" },
  supabase: { to: "/supabase", label: "Supabase" },
  claude: { to: "/sessions", label: "Sessions" },
  codex: { to: "/sessions", label: "Sessions" },
};

const toolColumns: Column<ToolRow>[] = [
  { key: "tool", header: "Tool", value: (t) => t.tool, mono: true },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    cell: (t) => <ActionButton action={{ label: t.found ? "Show in Finder" : "Install", kind: "change", cmd: "settings.tool", args: { tool: t.tool }, tone: t.found ? "plain" : "primary", refresh: ["settings"] }} />,
  },
  { key: "found", header: "Found", value: (t) => (t.found ? "Found" : "Missing"), cell: (t) => <Status tone={t.found ? "go" : "warn"}>{t.found ? "Found" : "Missing"}</Status> },
  { key: "version", header: "Version", value: (t) => t.version ?? "", mono: true },
  { key: "usedFor", header: "Used for", value: (t) => t.usedFor },
  { key: "usedBy", header: "Used by", value: (t) => TOOL_SCREENS[t.tool]?.label ?? "", cell: (t) => (TOOL_SCREENS[t.tool] ? <Go to={TOOL_SCREENS[t.tool].to}>{TOOL_SCREENS[t.tool].label}</Go> : dash) },
  { key: "path", header: "Path", value: (t) => t.path ?? "", mono: true },
  { key: "install", header: "Install with", value: (t) => (t.found ? "" : t.install), mono: true },
];

/** The screen that reads each central source, so its row leads to what it feeds. */
const SOURCE_SCREENS: Record<string, { to: string; label: string }> = {
  agentRuntimeConfig: { to: "/config", label: "Show configuration" },
  stratarcRoot: { to: "/config/sync", label: "Show sync" },
  modelPricesDir: { to: "/usage", label: "Show costs" },
  sharedComponentsRoot: { to: "/components/control", label: "Show component control" },
  designSystemRoot: { to: "/components", label: "Show design system" },
};

/** The files `inspect.open` is worth for: JSON a person may want to read. Anything else is shown in the Finder. */
const OPENS = new Set(["settings.json", "commands.json", "command-usage.json", "install.json", "spaces.json", "workspaces.json"]);

const fileColumns: Column<DataFile>[] = [
  { key: "name", header: "File", value: (f) => f.name, mono: true },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    cell: (f) => <ActionButton action={f.kind === "file" && OPENS.has(f.name) ? openFile(f.path, "Open") : revealPath(f.path)} />,
  },
  { key: "holds", header: "Holds", value: (f) => f.holds },
  { key: "size", header: "Size", value: (f) => f.bytes, align: "right", cell: (f) => fmt.bytes(f.bytes) },
  { key: "files", header: "Files", value: (f) => f.files, align: "right" },
  { key: "modified", header: "Changed", value: (f) => f.modified ?? "", cell: (f) => fmt.ago(f.modified) || dash },
  { key: "path", header: "Path", value: (f) => f.path, mono: true },
];

/** Cached answers: each is shown in the Finder; none is edited by hand. */
const cachedColumns: Column<DataFile>[] = fileColumns.filter((c) => c.key !== "holds").map((c) => (c.key === "suggested" ? { ...c, cell: (f) => <ActionButton action={revealPath(f.path)} /> } : c));

type App = AppRow & { kind: "Terminal" | "Editor" };

/** Terminals and editors found, one row each, with the one MacBolt uses now for launches and for files. */
function appColumns(terminalInUse: string, editorInUse: string | null): Column<App>[] {
  const using = (a: App) => a.name === (a.kind === "Terminal" ? terminalInUse : editorInUse);
  const word = (a: App) => (a.kind === "Terminal" ? "Opens launches" : "Opens files");
  return [
    { key: "name", header: "App", value: (a) => a.name },
    { key: "suggested", header: "Suggested", plain: true, cell: (a) => <ActionButton action={{ label: "Show in Finder", kind: "change", cmd: "settings.app", args: { name: a.name }, refresh: [] }} /> },
    { key: "kind", header: "Kind", value: (a) => a.kind },
    { key: "inUse", header: "In use", value: (a) => (using(a) ? word(a) : ""), cell: (a) => (using(a) ? <Status tone="go">{word(a)}</Status> : dash) },
    { key: "path", header: "Path", value: (a) => a.path, mono: true },
  ];
}

/** The tools and their versions, read apart from the rest: ten `--version` runs take a moment. */
function Tools() {
  const q = useCall<ToolList>("settings.tools");
  const tools = q.data?.tools ?? [];
  const missing = tools.filter((t) => !t.found);
  const note = q.isLoading ? "Asking each tool its version" : q.error ? undefined : missing.length ? `${missing.length} of ${tools.length} tools missing` : `All ${tools.length} tools found`;
  return (
    <Section title="Tools" note={note}>
      {q.isLoading ? (
        <Loading what="Reading the tools on this Mac" />
      ) : q.error || !q.data ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : (
        <DataTable id="settings-tools" rows={tools} columns={toolColumns} rowKey={(t) => t.tool} tone={(t) => (t.found ? undefined : "warn")} searchable={false} empty={{ title: "No tools are listed" }} />
      )}
    </Section>
  );
}

/** Commits upstream that this copy does not have: plain facts, each opening on the repository. */
const commitColumns: Column<{ hash: string; at: string; subject: string }>[] = [
  { key: "subject", header: "Change", value: (c) => c.subject },
  { key: "suggested", header: "Suggested", plain: true, cell: (c) => <ActionButton action={{ label: "Open on GitHub", kind: "change", cmd: "settings.openDoc", args: { which: "commit", hash: c.hash }, refresh: [] }} /> },
  { key: "at", header: "When", value: (c) => c.at, cell: (c) => <span title={fmt.dateTime(c.at)}>{fmt.ago(c.at)}</span> },
  { key: "hash", header: "Commit", value: (c) => c.hash, mono: true },
];

/** Whether newer code is available where the app was built from, and the one button that installs it. */
function Updates({ dataDir }: { dataDir: string }) {
  const q = useCall<UpdateInfo>("settings.update");
  const u = q.data;
  // The core keeps the answer five minutes; this asks it to look again now.
  // "Check again" refreshes the settings queries on purpose: that is how this screen picks up the answer the
  // call just cached.
  const again: ActionDef = { label: q.isFetching ? "Checking…" : "Check again", kind: "change", cmd: "settings.update", args: { refresh: true }, refresh: ["settings"], disabled: q.isFetching, reason: "Already checking." };
  if (q.error && !u) {
    return (
      <Section title="Updates" actions={[again]}>
        <Problem title="The update check could not be read" error={q.error} retry={() => q.refetch()} />
      </Section>
    );
  }
  if (q.isLoading || !u) {
    return (
      <Section title="Updates" note="Asking the source folder and its remote">
        <Loading what="Checking for newer code" />
      </Section>
    );
  }
  if (!u.known) {
    // Without a source there is no install.json to open: the installer never wrote one here.
    return (
      <Section title="Updates" actions={[again]}>
        <FieldTable rows={[{ field: "Newer code", value: u.reason ?? "Unknown", source: u.source ? <Mono>{u.source}</Mono> : <Mono>install.json</Mono> }, ...(u.fix ? [{ field: "To fix", value: u.fix }] : [])]} />
      </Section>
    );
  }
  // Known means the installer's record was read, so the file is there to open.
  const installRecord = <FileSource path={`${dataDir}/install.json`}>install.json</FileSource>;
  // Nothing on this screen changes until the installer has replaced the app, so neither refreshes anything:
  // a refetch now would only read the old state again while the installer is still pulling.
  const update: ActionDef = { label: "Update now", kind: "change", cmd: "settings.runUpdate", tone: "primary", refresh: [] };
  const rollback: ActionDef = { label: "Put it back", kind: "change", cmd: "settings.runUpdate", args: { mode: "rollback" }, tone: "stop", refresh: [] };
  const n = (count: number | undefined) => `${count ?? 0} ${count === 1 ? "commit" : "commits"}`;
  const word =
    u.state === "behind"
      ? `${n(u.behind)} newer on ${u.upstream}`
      : u.state === "built-from-older"
        ? `${n(u.localNewer)} checked out but not installed`
        : u.fetched
          ? "Up to date"
          : u.upstream
            ? "Up to date at the last fetch; the remote could not be reached now"
            : "Up to date; this branch has no remote";
  const short = (hash: string | undefined) => (hash ? <Mono>{hash.slice(0, 7)}</Mono> : "unknown");
  // Each commit opens on the repository; the core checks the hash before it builds the address.
  // A 64-character hash is a SHA-256 object, which GitHub does not host: there is no page to open.
  const onGitHub = (hash: string | undefined): ActionDef | undefined =>
    hash && hash.length <= 40 ? { label: "Open on GitHub", kind: "change", cmd: "settings.openDoc", args: { which: "commit", hash }, refresh: [] } : undefined;
  const checkout = <Mono>{u.source}</Mono>;
  const rows: FieldRow[] = [
    { field: "Newer code", value: u.state === "current" ? word : <Tag tone="act">{word}</Tag>, source: <Mono>git fetch in {u.source}</Mono>, action: u.state === "current" ? undefined : update },
    { field: "Installed commit", value: short(u.installedCommit), source: installRecord, action: onGitHub(u.installedCommit) },
    { field: "Installed branch", value: u.installedBranch || "unknown", source: installRecord },
    { field: "Installed when", value: u.installedAt ? <span title={fmt.ago(u.installedAt)}>{fmt.dateTime(u.installedAt)}</span> : "unknown", source: installRecord },
    { field: "Checked-out commit", value: short(u.head), source: <Mono>git rev-parse HEAD</Mono>, action: onGitHub(u.head) },
    { field: "Branch", value: u.branch || "no branch", source: <Mono>git rev-parse --abbrev-ref HEAD</Mono> },
    {
      field: "Uncommitted changes",
      value: u.dirty ? <Tag tone="warn">Yes: the update waits until they are committed or stashed</Tag> : "None",
      source: <Mono>git status --porcelain -- app</Mono>,
    },
    { field: "Source checkout", value: checkout, source: installRecord },
    // The kept copy is an app bundle, a folder: shown, never opened as text.
    ...(u.previous
      ? [{ field: "Previous version", value: u.previous.version ?? "unknown version", source: <Mono>{u.previous.path}</Mono>, action: rollback } satisfies FieldRow]
      : []),
    ...(u.previous?.keptAt ? [{ field: "Previous version kept", value: <span title={fmt.ago(u.previous.keptAt)}>{fmt.dateTime(u.previous.keptAt)}</span>, source: <Mono>{u.previous.path}</Mono> } satisfies FieldRow] : []),
  ];
  const checked = u.cachedAt ?? u.checkedAt;
  return (
    <Section title="Updates" note={<>Checked {fmt.ago(checked)}{u.cachedAt ? ", kept five minutes" : ""}</>} actions={[again]}>
      <FieldTable rows={rows} />
      {u.newest?.length ? (
        <DataTable id="settings-newest" rows={u.newest} columns={commitColumns} rowKey={(c) => c.hash} tone={() => "act"} searchable={false} />
      ) : null}
    </Section>
  );
}

/**
 * What a source's status says. When the screens read the setting, where it resolves and whether that exists.
 * When they do not yet (`inEffect` false), the folder shown is the setting or its default, not what is in use,
 * and the status says so instead of claiming "Found".
 */
export function sourceStatus(s: SourceRow): { tone: "go" | "warn" | "none"; text: string } {
  if (!s.inUse) return { tone: "warn", text: "Not found anywhere" };
  if (s.inEffect) return s.exists ? { tone: "go", text: `Found at ${s.inUse}` } : { tone: "warn", text: `Not found at ${s.inUse}` };
  const how = s.value.trim() ? "Set to" : "Default";
  return { tone: s.exists ? "none" : "warn", text: `${how} ${s.inUse}${s.exists ? "" : " (missing)"}; not read by the screens yet` };
}

/** One central source: what is set, where it resolves now, whether that exists, and the screen that reads it. */
function sourceRow(s: SourceRow, file: ReactNode): FieldRow {
  const screen = SOURCE_SCREENS[s.key];
  const status = sourceStatus(s);
  return {
    field: s.what,
    value: (
      <SaveText
        label={s.what}
        value={s.value}
        placeholder={s.inUse ?? "Automatic"}
        mono
        action={(v) => save({ [s.key]: v })}
        hint={<Status tone={status.tone}>{status.text}</Status>}
      />
    ),
    source: file,
    action: screen ? { label: screen.label, kind: "nav", to: screen.to } : undefined,
  };
}

export function SettingsScreen() {
  const q = useCall<SettingsData>("settings.get");
  const themeChoice = useUi((s) => s.themeChoice);
  const setThemeChoice = useUi((s) => s.setThemeChoice);
  const data = q.data;

  if (q.isLoading || q.error || !data) {
    return (
      <Page title="Settings" sub="How MacBolt behaves, and what it found on this Mac.">
        {q.isLoading ? <Loading what="Reading settings and this Mac" /> : <Problem error={q.error} retry={() => q.refetch()} />}
      </Page>
    );
  }

  // A folder's count leaves out projects under a deeper listed folder, so its link does too.
  const projectsUnder = (r: (typeof data.roots)[number], all: typeof data.roots) =>
    `/projects?root=${fmt.enc(r.short)}${all
      .filter((o) => o !== r && o.exists && o.short.startsWith(r.short.endsWith("/") ? r.short : `${r.short}/`))
      .map((o) => `&not=${fmt.enc(o.short)}`)
      .join("")}`;
  // Every row here is kept in the same file: the source names it and, once it exists, opens it in the editor.
  const file = data.fileExists ? <FileSource path={data.file}>{lastPart(data.file)}</FileSource> : <Mono>{lastPart(data.file)}</Mono>;
  const listedRoots = data.roots.filter((r) => !r.fallback).length;
  const folders: FieldRow[] = [
    ...data.roots.map<FieldRow>((r) => ({
      field: r.root,
      value: r.exists ? <Go to={projectsUnder(r, data.roots)}>{r.projects === 1 ? "1 project" : `${r.projects} projects`}</Go> : <Tag tone="warn">This folder is missing</Tag>,
      source: r.fallback ? (listedRoots ? "searched because no folder set exists" : "used when no folder is set") : file,
      action: r.fallback
        ? undefined
        : {
            label: "Remove folder",
            kind: "change",
            cmd: "settings.removeRoot",
            args: { path: r.root },
            tone: "stop",
            refresh: ["settings", "projects", "repos", "spaces"],
            // The core refuses to remove the last folder that is searched; a missing one can always go.
            disabled: r.exists && !data.roots.some((o) => o !== r && !o.fallback && o.exists),
            reason: "Add another folder first. MacBolt needs at least one to search.",
          },
    })),
    {
      field: "Add a folder",
      value: (
        <SaveText
          label="Folder to add"
          value=""
          placeholder="~/Developer"
          button="Add folder"
          mono
          clearAfter
          action={(path) => ({ label: "Add folder", kind: "change", cmd: "settings.addRoot", args: { path }, refresh: ["settings", "projects", "repos", "spaces"] })}
          hint={
            data.suggestedRoots.length ? (
              <span className="inline-flex flex-wrap items-center gap-1">
                Found on this Mac:
                {data.suggestedRoots.map((path) => (
                  <ActionButton key={path} action={{ label: `Add ${path}`, kind: "change", cmd: "settings.addRoot", args: { path }, refresh: ["settings", "projects", "repos", "spaces"] }} />
                ))}
              </span>
            ) : undefined
          }
        />
      ),
      source: file,
    },
    {
      field: "Scan depth",
      value: (
        <SavePick
          label="Scan depth"
          value={String(data.scanDepth)}
          options={[1, 2, 3, 4, 5, 6].map((n) => ({ value: String(n), label: n === 1 ? "1 level down" : `${n} levels down` }))}
          action={(v) => save({ scanDepth: Number(v) }, "Save", true)}
        />
      ),
      source: file,
    },
  ];

  const opening: FieldRow[] = [
    {
      field: "Terminal",
      value: (
        <SavePick
          label="Terminal"
          value={data.terminals.some((t) => t.name === data.terminalApp) ? data.terminalApp : ""}
          options={[{ value: "", label: `Automatic (${data.terminalInUse})` }, ...data.terminals.map((t) => ({ value: t.name, label: t.name }))]}
          action={(v) => save({ terminalApp: v })}
        />
      ),
      source: file,
    },
    {
      field: "Editor",
      value: (
        <SavePick
          label="Editor"
          value={data.editors.some((e) => e.name === data.editorApp) ? data.editorApp : ""}
          options={[{ value: "", label: data.editorInUse ? `Automatic (${data.editorInUse})` : "Automatic (none found)" }, ...data.editors.map((e) => ({ value: e.name, label: e.name }))]}
          action={(v) => save({ editorApp: v })}
        />
      ),
      source: file,
    },
    {
      field: "Appearance",
      value: (
        <Pick
          label="Appearance"
          value={themeChoice}
          options={[
            { value: "system", label: "Match the Mac" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
          onChange={(v) => setThemeChoice(v as "system" | "light" | "dark")}
        />
      ),
      source: "this window",
    },
  ];

  const shared: FieldRow[] = [
    {
      field: "Shortcut",
      value: <SaveText label="Shortcut" value={data.shortcut} placeholder="== or option+space" mono action={(v) => save({ shortcut: v })} hint={data.shortcut ? (/\+/.test(data.shortcut) ? "Brings MacBolt forward from anywhere" : "A double-tap works only in MacBolt for Mac; MacBolt 2 needs a combination such as option+space") : "Off"} />,
      source: file,
    },
    { field: "Sound", value: <SaveSwitch label="Sound" checked={data.sound} action={(on) => save({ sound: on })} />, source: file },
    { field: "Sort by name", value: <SaveSwitch label="Sort by name" checked={data.alphabetize} action={(on) => save({ alphabetize: on })} />, source: file },
    {
      field: "Reports folder",
      value: <SaveText label="Reports folder" value={data.reportsFolder} placeholder="docs/reports" mono action={(v) => save({ reportsFolder: v })} hint="inside each project" />,
      source: file,
    },
    ...data.other.map<FieldRow>((o) => ({ field: o.key, value: <Mono>{o.value}</Mono>, source: file })),
  ];

  const costs: FieldRow[] = [
    {
      field: "Monthly budget",
      value: (
        <SaveText
          label="Monthly budget"
          value={data.monthlyBudgetUsd == null ? "" : String(data.monthlyBudgetUsd)}
          placeholder="50"
          mono
          action={(v) => save({ monthlyBudgetUsd: v })}
          hint={data.monthlyBudgetUsd == null ? "dollars a month; blank for none. Needs you says so at 80%" : "dollars a month. Needs you says so at 80%, red when over"}
        />
      ),
      source: file,
    },
  ];

  const mac: FieldRow[] = [
    { field: "macOS", value: data.mac.macos ?? "Unknown", source: <Mono>sw_vers -productVersion</Mono> },
    { field: "Home folder", value: <Mono>{data.mac.home}</Mono>, source: <Mono>$HOME</Mono> },
    { field: "Data folder", value: <Mono>{data.data.dir}</Mono>, source: "Application Support", action: revealPath(data.data.dir, "Show in Finder") },
  ];
  const apps: App[] = [...data.terminals.map((a) => ({ ...a, kind: "Terminal" as const })), ...data.editors.map((a) => ({ ...a, kind: "Editor" as const }))];
  const appRows = appColumns(data.terminalInUse, data.editorInUse);

  const sources: FieldRow[] = data.sources.map((s) => sourceRow(s, file));

  const about: FieldRow[] = [
    { field: "MacBolt", value: data.mac.appVersion, source: "this app" },
    { field: "Core", value: data.mac.coreVersion, source: "bolt-core" },
    ...data.docs.map<FieldRow>((d) => ({ field: d.label, value: <Mono>{d.target}</Mono>, action: open(d.which) })),
  ];

  const cacheWord = data.data.cacheFiles ? `${fmt.bytes(data.data.cacheBytes)} in ${data.data.cacheFiles === 1 ? "1 file" : `${data.data.cacheFiles} files`}` : "Empty";

  return (
    <Page title="Settings" sub="How MacBolt behaves, and what it found on this Mac. Each change is saved to its file as you make it.">
      {data.problem ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-hair px-4 py-1.5 text-warn" role="alert">
          {data.problem}. Defaults are shown until the file is fixed, and nothing can be saved.
          <ActionButton action={openFile(data.file, "Open settings.json")} />
        </div>
      ) : null}
      <Section
        title="Project folders"
        note={
          data.usingDefaultRoots
            ? `${listedRoots ? "None of the folders set exists" : "No folder is set"}, so MacBolt searches ~/projects · ${data.projectsFound} projects found`
            : `${data.projectsFound} projects found · each is counted under its nearest folder`
        }
      >
        <FieldTable rows={folders} />
      </Section>
      <Section title="Opening things" note="Where launches and source files open">
        <FieldTable rows={opening} />
      </Section>
      <Section title="Sources" note="Where each central thing is read from. Blank means the usual place. A row that says so is not read by its screens yet: they still find that checkout by folder name.">
        <FieldTable rows={sources} />
      </Section>
      <Section title="Costs" note="Estimated spend this month, at API prices, against a budget of your own">
        <FieldTable rows={costs} />
      </Section>
      <Section title="Shared with MacBolt for Mac" note="The menu bar app reads these from the same file" actions={data.fileExists ? [openFile(data.file, "Open settings.json")] : []}>
        <FieldTable rows={shared} />
      </Section>
      <Section title="This Mac" note={`${data.terminals.length} ${data.terminals.length === 1 ? "terminal" : "terminals"} and ${data.editors.length} ${data.editors.length === 1 ? "editor" : "editors"} found in /Applications`}>
        <FieldTable rows={mac} />
        <DataTable id="settings-apps" rows={apps} columns={appRows} rowKey={(a) => `${a.kind}:${a.name}`} searchable={false} empty={{ title: "No terminal or editor was found", body: "MacBolt looks in /Applications for Terminal, iTerm, Ghostty, Warp, kitty, WezTerm, and the editors it knows." }} />
      </Section>
      <Tools />
      <Section
        title="Cache"
        note={cacheWord}
        actions={[
          {
            label: "Clear cache",
            kind: "change",
            cmd: "settings.clearCache",
            tone: "stop",
            refresh: ["settings", "sessions", "usage"],
            disabled: data.data.cacheFiles === 0,
            reason: "The cache is already empty.",
          },
        ]}
      >
        <DataTable id="settings-cache" rows={data.data.cached} columns={cachedColumns} rowKey={(f) => f.path} searchable={false} empty={{ title: "The cache is empty", body: <span>MacBolt keeps slow answers (GitHub, Vercel, Supabase, DNS, the update check) for five minutes in <Mono>{data.data.cachePath}</Mono>.</span> }} />
      </Section>
      <Section title="Data" note={<Mono>{data.data.dir}</Mono>} actions={[revealPath(data.data.dir, "Show the data folder")]}>
        <DataTable id="settings-data" rows={data.data.files} columns={fileColumns} rowKey={(f) => f.path} searchable={false} empty={{ title: "MacBolt has not saved anything yet" }} />
      </Section>
      <Section title="About">
        <FieldTable rows={about} />
      </Section>
      <Updates dataDir={data.mac.dataDir} />
    </Page>
  );
}
