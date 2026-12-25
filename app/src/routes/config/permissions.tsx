import { DataTable, FieldTable, Go, Mono, Page, useCall, fmt, type Column } from "@/components/bolt";
import { Gate, Section, StateTag, SuggestedCell, SYNC_ACTIONS, SyncBanner, rowTone, show, stateWord, useTabs, varied } from "./shared";
import type { PermissionProject, PermissionRule, Permissions } from "./types";

const ruleTo = (r: PermissionRule) => `/config/item/permissions/${fmt.enc(r.id)}`;

const columns: Column<PermissionRule>[] = [
  { key: "rule", header: "Rule", value: (r) => r.rule, cell: (r) => <Go to={ruleTo(r)}><Mono>{r.rule}</Mono></Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (r) => <SuggestedCell suggested={r.suggested} /> },
  { key: "does", header: "Does", value: (r) => r.does },
  { key: "tool", header: "Tool", value: (r) => r.tool, mono: true },
  { key: "scope", header: "Scope", value: (r) => r.scope },
  { key: "state", header: "State", value: (r) => stateWord(r.state), cell: (r) => <StateTag state={r.state} /> },
  { key: "source", header: "From", value: (r) => r.source, mono: true },
];

const projectColumns: Column<PermissionProject>[] = [
  { key: "name", header: "Project", value: (p) => p.name, cell: (p) => (p.project ? <Go to={`/projects/${fmt.enc(p.project)}`}>{p.name}</Go> : p.name) },
  { key: "status", header: "Status", value: (p) => p.status ?? "" },
  { key: "inherits", header: "Uses Global", value: (p) => show(p.inherits) },
  { key: "sandbox", header: "Sandbox", value: (p) => (p.sandbox == null ? "" : p.sandbox ? "On" : "Off") },
  { key: "sandboxFrom", header: "Set by", value: (p) => p.sandboxFrom ?? "" },
  { key: "codexSandbox", header: "Codex mode", value: (p) => p.codexSandbox ?? "", mono: true },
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
  const edit = { label: "Edit permissions.json", kind: "nav" as const, to: `/config/item/file/${fmt.enc("permissions.json")}` };
  return (
    <Page title="Configuration" sub="What agents may do without asking, must ask for, or may never do." tabs={tabs} actions={[...SYNC_ACTIONS, edit]}>
      <Gate q={q}>
        {(p) => (
          <>
            <SyncBanner pending={p.pending} what="permission rules" />
            {GROUPS.map((g) => {
              const rows = p.options.filter((r) => r.group === g.key);
              const missing = rows.filter((r) => r.state === "missing").length;
              return (
                <Section key={g.key} title={`${g.title}: ${rows.length}`} note={missing ? `${missing} not loaded by Claude Code` : rows.length && p.loadedFound ? "all loaded" : undefined}>
                  <DataTable rows={rows} columns={varied(rows, columns, ["tool", "scope", "source"])} rowKey={(r) => r.id} rowTo={ruleTo} tone={(r) => rowTone(r.state)} empty={{ title: g.none, body: g.hint, action: edit }} />
                </Section>
              );
            })}
            <Section title="Settings" note={p.changed ? `permissions.json changed ${fmt.ago(p.changed)}` : undefined}>
              <FieldTable rows={p.settings.map((s) => ({ field: s.field, value: show(s.value) || "Not set", source: p.source, action: edit }))} />
            </Section>
            <Section title={`Per project: ${p.projects.length}`} note={p.projectsGenerated ? `audited ${fmt.ago(p.projectsGenerated)} · ${p.projectsSource}` : undefined}>
              <DataTable
                rows={p.projects}
                columns={varied(p.projects, projectColumns, ["sandbox", "codexSandbox"])}
                rowKey={(r) => r.name}
                rowTo={(r) => (r.project ? `/projects/${fmt.enc(r.project)}` : undefined)}
                projectOf={(r) => r.project}
                empty={{ title: "No per project audit yet", body: "Run scripts/private/audit-project-permissions.py in the source tree to produce it." }}
              />
            </Section>
          </>
        )}
      </Gate>
    </Page>
  );
}
