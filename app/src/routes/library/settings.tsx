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
import { Pick, SavePick, SaveSwitch, SaveText } from "./parts";
import type { DataFile, SettingsData, ToolRow } from "./types";

/** Changing where projects are looked for changes most other screens, so refresh them too. */
const save = (patch: Record<string, unknown>, label = "Save", wide = false): ActionDef => ({
  label,
  kind: "change",
  cmd: "settings.save",
  args: { patch },
  refresh: wide ? ["settings", "projects", "repos", "spaces"] : ["settings"],
});

const open = (which: string, label = "Open"): ActionDef => ({ label, kind: "launch", cmd: "settings.openDoc", args: { which } });

const dash = <span className="text-mute/60">–</span>;

const toolColumns: Column<ToolRow>[] = [
  { key: "tool", header: "Tool", value: (t) => t.tool, mono: true },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    cell: (t) => <ActionButton action={{ label: t.found ? "Show in folder" : "Install", kind: "change", cmd: "settings.tool", args: { tool: t.tool }, tone: t.found ? "plain" : "primary", refresh: ["settings"] }} />,
  },
  { key: "found", header: "Found", value: (t) => (t.found ? "Found" : "Missing"), cell: (t) => <Status tone={t.found ? "go" : "warn"}>{t.found ? "Found" : "Missing"}</Status> },
  { key: "version", header: "Version", value: (t) => t.version ?? "", mono: true },
  { key: "path", header: "Path", value: (t) => t.path ?? "", mono: true },
  { key: "usedFor", header: "Used for", value: (t) => t.usedFor },
  { key: "install", header: "Install with", value: (t) => (t.found ? "" : t.install), mono: true },
];

/** The files `settings.openDoc` knows by name. Anything else is shown in its folder. */
const OPENS: Record<string, string> = { "settings.json": "settingsFile", "commands.json": "commandsFile", "command-usage.json": "usageFile" };

const fileColumns: Column<DataFile>[] = [
  { key: "name", header: "File", value: (f) => f.name, mono: true },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    cell: (f) => <ActionButton action={OPENS[f.name] ? open(OPENS[f.name], "Open") : open("dataFolder", "Show in folder")} />,
  },
  { key: "holds", header: "Holds", value: (f) => f.holds },
  { key: "size", header: "Size", value: (f) => f.bytes, align: "right", cell: (f) => fmt.bytes(f.bytes) },
  { key: "files", header: "Files", value: (f) => f.files, align: "right" },
  { key: "modified", header: "Changed", value: (f) => f.modified ?? "", cell: (f) => fmt.ago(f.modified) || dash },
  { key: "path", header: "Path", value: (f) => f.path, mono: true },
];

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

  // Every row here is kept in the same file. Its full path is under Data, so a row only says its name.
  const file = data.file.split("/").pop();
  const folders: FieldRow[] = [
    ...data.roots.map<FieldRow>((r) => ({
      field: r.root,
      value: r.exists ? <Go to="/projects">{r.projects === 1 ? "1 project" : `${r.projects} projects`}</Go> : <Tag tone="warn">This folder is missing</Tag>,
      source: data.usingDefaultRoots ? "used when no folder is set" : file,
      action: data.usingDefaultRoots
        ? undefined
        : {
            label: "Remove folder",
            kind: "change",
            cmd: "settings.removeRoot",
            args: { path: r.root },
            tone: "stop",
            refresh: ["settings", "projects", "repos", "spaces"],
            disabled: data.roots.length < 2,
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
              <span className="inline-flex items-center gap-1">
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
      value: <SaveText label="Shortcut" value={data.shortcut} placeholder="== or option+space" mono action={(v) => save({ shortcut: v })} hint={data.shortcut ? undefined : "Off"} />,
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

  const missing = data.tools.filter((t) => !t.found);
  const mac: FieldRow[] = [
    { field: "macOS", value: data.mac.macos ?? "Unknown", source: "sw_vers" },
    { field: "Home folder", value: <Mono>{data.mac.home}</Mono> },
    { field: "Terminals found", value: data.terminals.map((t) => t.name).join(", ") || "None", source: "/Applications" },
    { field: "Editors found", value: data.editors.map((e) => e.name).join(", ") || "None", source: "/Applications" },
  ];

  const about: FieldRow[] = [
    { field: "MacBolt", value: data.mac.appVersion, source: "this app" },
    { field: "Core", value: data.mac.coreVersion, source: "bolt-core" },
    ...data.docs.map<FieldRow>((d) => ({ field: d.label, value: <Mono>{d.target}</Mono>, action: open(d.which) })),
  ];

  return (
    <Page title="Settings" sub="How MacBolt behaves, and what it found on this Mac. Each change is saved to its file as you make it.">
      {data.problem ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-hair px-4 py-1.5 text-warn" role="alert">
          {data.problem}. Defaults are shown until the file is fixed, and nothing can be saved.
          <ActionButton action={open("settingsFile", "Open settings.json")} />
        </div>
      ) : null}
      <Section
        title="Project folders"
        note={
          data.usingDefaultRoots
            ? `No folder is set, so MacBolt searches ~/projects · ${data.projectsFound} projects found`
            : `${data.projectsFound} projects found · each is counted under its nearest folder`
        }
      >
        <FieldTable rows={folders} />
      </Section>
      <Section title="Opening things" note="Where launches and source files open">
        <FieldTable rows={opening} />
      </Section>
      <Section title="Shared with MacBolt for Mac" note="The menu bar app reads these from the same file" actions={data.fileExists ? [open("settingsFile", "Open settings.json")] : []}>
        <FieldTable rows={shared} />
      </Section>
      <Section title="This Mac" note={missing.length ? `${missing.length} of ${data.tools.length} tools missing` : `All ${data.tools.length} tools found`}>
        <FieldTable rows={mac} />
        <DataTable rows={data.tools} columns={toolColumns} rowKey={(t) => t.tool} tone={(t) => (t.found ? undefined : "warn")} searchable={false} />
      </Section>
      <Section
        title="Data"
        note={<Mono>{data.data.dir}</Mono>}
        actions={[
          open("dataFolder", "Open the data folder"),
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
        <FieldTable
          rows={[
            {
              field: "Cache",
              value: data.data.cacheFiles ? `${fmt.bytes(data.data.cacheBytes)} in ${data.data.cacheFiles === 1 ? "1 file" : `${data.data.cacheFiles} files`}` : "Empty",
              source: data.data.cachePath,
            },
          ]}
        />
        <DataTable rows={data.data.files} columns={fileColumns} rowKey={(f) => f.name} searchable={false} empty={{ title: "MacBolt has not saved anything yet" }} />
      </Section>
      <Section title="About">
        <FieldTable rows={about} />
      </Section>
    </Page>
  );
}
