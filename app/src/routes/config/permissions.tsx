import { DataTable, FieldTable, Go, Mono, Page, useCall, fmt, type Column } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { FileRef, Gate, Section, StateTag, SuggestedCell, SYNC_ACTIONS, SyncBanner, rowTone, show, stateWord, useFilter, useTabs, varied } from "./shared";
import type { PermissionProject, PermissionRule, Permissions } from "./types";

const ruleTo = (r: PermissionRule) => `/config/item/permissions/${fmt.enc(r.id)}`;

const columns: Column<PermissionRule>[] = [
  { key: "rule", header: "Rule", value: (r) => r.rule, cell: (r) => <Go to={ruleTo(r)}><Mono>{r.rule}</Mono></Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (r) => <SuggestedCell suggested={r.suggested} /> },
  { key: "does", header: "Does", value: (r) => r.does },
  { key: "tool", header: "Tool", value: (r) => r.tool, mono: true },
  { key: "scope", header: "Scope", value: (r) => r.scope },
  { key: "state", header: "State", value: (r) => stateWord(r.state), cell: (r) => <StateTag state={r.state} /> },
  { key: "source", header: "From", value: (r) => r.source, cell: (r) => <FileRef rel={r.source === "permissions.json" ? r.source : null} path={r.source.startsWith("~") ? r.source : null}>{r.source}</FileRef> },
];

const projectColumns: Column<PermissionProject>[] = [
  { key: "name", header: "Project", value: (p) => p.name, cell: (p) => (p.project ? <Go to={`/projects/${fmt.enc(p.project)}`}>{p.name}</Go> : p.name) },
  { key: "status", header: "Status", value: (p) => p.status ?? "" },
  { key: "inherits", header: "Uses Global", value: (p) => show(p.inherits) },
  { key: "sandbox", header: "Sandbox", value: (p) => (p.sandbox == null ? "" : p.sandbox ? "On" : "Off") },
  { key: "sandboxFrom", header: "Sandbox set by", value: (p) => p.sandboxFrom ?? "" },
  { key: "codexSandbox", header: "Codex mode", value: (p) => p.codexSandbox ?? "", mono: true },
  { key: "codexFrom", header: "Codex mode set by", value: (p) => p.codexFrom ?? "", hideBlank: true },
  { key: "ownLevels", header: "Own settings in", value: (p) => p.ownLevels.replace(/^\.(?=,|$)/, "project folder") },
];

const GROUPS: { key: PermissionRule["group"]; title: string; none: string; hint: string }[] = [
  { key: "allow", title: "Always allowed", none: "Nothing is always allowed", hint: "No rules let an agent act without asking." },
  { key: "ask", title: "Asks first", none: "Nothing asks first", hint: "No rules make an agent ask before acting. Add one to the ask list in permissions.json." },
  { key: "deny", title: "Always blocked", none: "Nothing is always blocked", hint: "No rules block an agent outright." },
];

/** What agents may do without asking, must ask for, or may never do: three tables from permissions.json. */
export function PermissionsScreen() {
  const tabs = useTabs();
  const q = useCall<Permissions>("config.inventory", { kind: "permissions" });
  const [state, setState] = useFilter("state");
  const edit = { label: "Edit permissions.json", kind: "nav" as const, to: `/config/item/file/${fmt.enc("permissions.json")}` };
  // The settings block is protected: the editor only lets the deny and ask lists grow, so the row offers a look, not an edit.
  const open = { label: "Open permissions.json", kind: "nav" as const, to: `/config/item/file/${fmt.enc("permissions.json")}` };
  return (
    <Page title="Configuration" sub="What agents may do without asking, must ask for, or may never do." tabs={tabs} actions={[...SYNC_ACTIONS, edit]}>
      <Gate q={q}>
        {(p) => (
          <>
            <SyncBanner pending={p.pending} what={["permission rule", "permission rules"]} pendingTo="?state=missing" />
            {GROUPS.map((g) => {
              const all = p.options.filter((r) => r.group === g.key);
              const rows = state ? all.filter((r) => r.state === state) : all;
              const missing = all.filter((r) => r.state === "missing").length;
              return (
                <Section
                  key={g.key}
                  title={state ? `${g.title}: ${rows.length} of ${all.length}` : `${g.title}: ${all.length}`}
                  note={
                    missing ? (
                      <Button size="xs" variant={state === "missing" ? "secondary" : "ghost"} aria-pressed={state === "missing"} className="h-5 px-1.5 font-normal" onClick={() => setState("missing")}>
                        {missing} not loaded by Claude Code
                      </Button>
                    ) : all.length && p.loadedFound ? (
                      "all loaded"
                    ) : undefined
                  }
                >
                  <DataTable
                    rows={rows}
                    columns={varied(rows, columns, ["tool", "scope", "source"])}
                    rowKey={(r) => r.id}
                    rowTo={ruleTo}
                    tone={(r) => rowTone(r.state)}
                    id={`config.permissions.${g.key}`}
                    empty={state && all.length ? { title: `No ${g.title.toLowerCase()} rule is ${state}`, action: { label: "Show all", kind: "nav", to: "/config/permissions" } } : { title: g.none, body: g.hint, action: edit }}
                  />
                </Section>
              );
            })}
            <Section title="Settings" note={p.changed ? `permissions.json changed ${fmt.ago(p.changed)}` : undefined}>
              <FieldTable rows={p.settings.map((s) => ({ field: s.field, value: show(s.value) || "Not set", source: <FileRef rel="permissions.json">{p.source}</FileRef>, action: open }))} />
              <p className="border-t border-hair px-4 py-1 text-xs text-mute">These settings are read only here: the editor lets the deny and ask lists grow and refuses other changes. Edit them in the source checkout.</p>
            </Section>
            <Section title={`Per project: ${p.projects.length}`} note={p.projectsGenerated ? <span>audited {fmt.ago(p.projectsGenerated)} · <FileRef rel={p.projectsSource}>{p.projectsSource}</FileRef></span> : undefined}>
              <DataTable
                rows={p.projects}
                columns={varied(p.projects, projectColumns, ["sandbox", "codexSandbox"])}
                rowKey={(r) => r.name}
                rowTo={(r) => (r.project ? `/projects/${fmt.enc(r.project)}` : undefined)}
                projectOf={(r) => r.project}
                id="config.permissions.projects"
                empty={{ title: "No per project audit yet", body: "Run scripts/private/audit-project-permissions.py in the source tree to produce it." }}
              />
            </Section>
          </>
        )}
      </Gate>
    </Page>
  );
}
