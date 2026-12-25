import { useMemo } from "react";
import { DataTable, FieldTable, Go, Mono, Page, Status, Tag, useCall, fmt, type Column, type Tone } from "@/components/bolt";
import { useUi } from "@/lib/store";
import { DELIVERIES, MatrixTable, itemTo } from "./matrix";
import { CountFilter, FileRef, Gate, Section, SYNC_ACTIONS, SyncBanner, dash, openFile, useFilter, useHashScroll, useTabs } from "./shared";
import type { Hook, HookDeployment, HooksInventory, Option } from "./types";

/** One tone per deployment state, used by the list and the record alike so a state never has two colours. */
export const DEPLOYMENT_TONE: Record<HookDeployment, Tone> = {
  "declared-deployed": "go",
  "declared-not-deployed": "warn",
  "deployed-not-declared": "warn",
  "declared-foreign": "none",
  "not-registered": "warn",
};
const DEPLOYMENT_ORDER: HookDeployment[] = ["declared-deployed", "declared-not-deployed", "deployed-not-declared", "declared-foreign", "not-registered"];
export const DEPLOYMENT_LABEL: Record<HookDeployment, string> = {
  "declared-deployed": "Declared and deployed",
  "declared-not-deployed": "Declared, not deployed",
  "deployed-not-declared": "Deployed, not declared",
  "declared-foreign": "Deployed, declared foreign",
  "not-registered": "Not in hooks.json",
};

export function DeploymentTag({ hook }: { hook: Pick<Hook, "deployment" | "deploymentLabel"> }) {
  return <Status tone={DEPLOYMENT_TONE[hook.deployment] ?? "none"}>{hook.deploymentLabel ?? DEPLOYMENT_LABEL[hook.deployment] ?? hook.deployment}</Status>;
}

/** The project the header context names, when it names exactly one. A space with several is not one project. */
export function useCurrentProject(): { project: string | null; why: string | null } {
  const ctx = useUi((s) => s.context);
  if (!ctx) return { project: null, why: "No project is set in the header, so only the source and this Mac are read." };
  if (ctx.projects.length === 1) return { project: ctx.projects[0], why: null };
  return { project: null, why: `${ctx.name} is a space with ${ctx.projects.length} projects. Pick one project in the header to read its settings files.` };
}

const yesNo = (v: boolean | null | undefined, unknown = "Not documented") => (v == null ? <span className="text-mute">{unknown}</span> : v ? "Yes" : "No");

function hookColumns(inv: HooksInventory): Column<Option>[] {
  const h = (o: Option) => o as Hook;
  const cols: Column<Option>[] = [
    { key: "deployment", header: "Deployment", value: (o) => h(o).deploymentLabel ?? "", cell: (o) => <DeploymentTag hook={h(o)} /> },
    { key: "event", header: "Event", value: (o) => h(o).event ?? "", cell: (o) => (h(o).events && h(o).events!.length > 1 ? `${h(o).events!.length} events` : h(o).event || dash) },
    { key: "matcher", header: "Matches", value: (o) => h(o).matcher ?? "", mono: true, cell: (o) => (h(o).matcher ? <Mono>{h(o).matcher}</Mono> : h(o).eventName?.endsWith("ToolUse") ? <span className="text-mute">every tool</span> : dash) },
    { key: "blocks", header: "Blocks", value: (o) => (h(o).blocks == null ? "" : h(o).blocks ? "Yes" : "No"), cell: (o) => yesNo(h(o).blocks) },
    {
      key: "workerSkip",
      header: "Worker sessions",
      value: (o) => (h(o).workerSkip == null ? "" : h(o).workerSkip ? "Skipped" : "Runs"),
      cell: (o) =>
        h(o).workerSkip == null ? (
          <span className="text-mute">Not checked</span>
        ) : h(o).workerSkip ? (
          <span title={`Exits at once when BEADS_WORKER is set and the session is in a linked worktree (${h(o).workerSkipAt ?? "its script"}).`}>Skipped</span>
        ) : (
          "Runs"
        ),
    },
    { key: "registeredInSource", header: "In hooks.json", value: (o) => (h(o).registeredInSource ? "Yes" : "No") },
    // Short headers; the table above names the files each column reads (~/.claude/settings.json, ~/.claude/hooks, the project's .claude).
    { key: "registeredHere", header: "This Mac", value: (o) => (h(o).registeredHere ? "Yes" : "No") },
  ];
  if (inv.project) {
    cols.push({ key: "registeredInProject", header: inv.project.projectName ?? "Project", value: (o) => (h(o).registeredInProject ? "Yes" : "No") });
  }
  cols.push(
    { key: "scriptDeployed", header: "Script here", value: (o) => (h(o).scriptDeployed == null ? "" : h(o).scriptDeployed ? "Yes" : "No"), cell: (o) => yesNo(h(o).scriptDeployed, "Not checked") },
    {
      key: "writesCount",
      header: "Writes",
      align: "right",
      value: (o) => h(o).writesCount ?? 0,
      cell: (o) => {
        const k = h(o);
        if (!k.writesKnown) return <span className="text-mute">Not documented</span>;
        if (!k.writesCount) return <span className="text-mute">None found</span>;
        return <Go to={`${itemTo("hooks", o.id)}#writes`}>{k.writesCount === 1 ? "1 path" : `${k.writesCount} paths`}</Go>;
      },
    },
    { key: "timeoutSeconds", header: "Timeout", value: (o) => h(o).timeoutSeconds ?? null, cell: (o) => (h(o).timeoutSeconds != null ? `${h(o).timeoutSeconds}s` : dash), align: "right", hideBlank: true },
    { key: "doc", header: "Page", value: (o) => h(o).doc ?? "", cell: (o) => (h(o).doc ? <FileRef rel={h(o).doc}>{h(o).doc!.replace(/^docs\/hooks\//, "")}</FileRef> : <span className="text-mute">No page</span>) },
  );
  return cols;
}

/**
 * `/config/hooks`: every hook the source declares and every hook this Mac or the current project runs, with
 * where each is registered, whether it blocks, and what it writes. Three sources are read: hooks/hooks.json,
 * ~/.claude/settings.json and the current project's .claude/settings*.json.
 */
export function HooksScreen() {
  const tabs = useTabs();
  const { project, why } = useCurrentProject();
  const q = useCall<HooksInventory>("config.inventory", project ? { kind: "hooks", project } : { kind: "hooks" });
  const [deployment, setDeployment] = useFilter("deployment");
  const filter = useMemo(() => (deployment ? (o: Option) => (o as Hook).deployment === deployment : undefined), [deployment]);
  return (
    <Page title="Configuration" sub="Scripts that run at points in a session: what the source declares, what this Mac runs, and what the current project adds." tabs={tabs} actions={SYNC_ACTIONS}>
      <Gate q={q}>
        {(inv) => {
          const counts = inv.deployment ?? {};
          const hooksJson = inv.options.filter((o) => o.registeredInSource).length;
          const here = inv.options.filter((o) => o.registeredHere).length;
          const columns = hookColumns(inv);
          const sources = [
            { field: "Source registry", value: `${hooksJson} ${hooksJson === 1 ? "hook" : "hooks"} declared`, source: <FileRef rel="hooks/hooks.json">hooks/hooks.json</FileRef> },
            { field: "This Mac", value: `${here} ${here === 1 ? "hook" : "hooks"} registered`, source: <Mono>~/.claude/settings.json</Mono>, action: openFile("~/.claude/settings.json") },
            ...(inv.project
              ? inv.project.unknown
                ? [{ field: inv.project.projectName ?? "Current project", value: "Not a project MacBolt knows, so its settings files were not read", source: <Mono>{inv.project.project}</Mono> }]
                : inv.project.files.map((f) => ({
                    field: `${inv.project!.projectName ?? "Project"}: ${f.file}`,
                    value: f.found ? `${f.hooks} ${f.hooks === 1 ? "hook" : "hooks"} registered` : "No such file",
                    source: <Mono>{f.path}</Mono>,
                    action: f.found ? openFile(f.path) : undefined,
                  }))
              : [{ field: "Current project", value: why ?? "Not read", source: undefined }]),
          ];
          return (
            <>
              <SyncBanner pending={inv.pending} what={DELIVERIES.hooks} pendingTo="?state=pending" />
              <Section title="Where hooks are registered" note="a hook runs only where a settings file registers it and its script is deployed">
                <FieldTable rows={sources} />
              </Section>
              <MatrixTable
                inv={inv}
                title="Hooks"
                extra={columns}
                filter={filter}
                lead={
                  <div className="flex flex-wrap items-center gap-1 border-b border-hair px-3 py-1 text-xs text-mute">
                    <span>Deployment:</span>
                    {DEPLOYMENT_ORDER.map((d) => (
                      <CountFilter key={d} n={counts[d] ?? 0} label={DEPLOYMENT_LABEL[d].toLowerCase()} value={d} current={deployment} set={setDeployment} />
                    ))}
                    {inv.options.length && !DEPLOYMENT_ORDER.some((d) => counts[d]) ? <span>no hooks</span> : null}
                    {deployment && !(counts[deployment as HookDeployment] ?? 0) ? <Tag tone="warn">No hook is {DEPLOYMENT_LABEL[deployment as HookDeployment]?.toLowerCase() ?? deployment}</Tag> : null}
                  </div>
                }
              />
            </>
          );
        }}
      </Gate>
    </Page>
  );
}

/** The documented writes of one hook, for its record screen. */
export function HookWrites({ hook }: { hook: Hook }) {
  useHashScroll(!!hook.writes);
  if (!hook.writes) return null;
  const from = hook.writes[0]?.from ?? hook.doc ?? hook.sourceRel;
  return (
    <Section title={`What it writes: ${hook.writesCount ?? hook.writes.length} ${hook.writes.length === 1 ? "path" : "paths"}`} note={from ? <FileRef rel={from}>{from}</FileRef> : "no page or script to read"}>
      <div id="writes" />
      <DataTable id="config.hook.writes"
        rows={hook.writes.map((w, i) => ({ id: `${i}`, ...w }))}
        columns={[
          { key: "path", header: "Path", value: (w) => w.path, mono: true },
          { key: "from", header: "Said by", value: (w) => w.from ?? "", cell: (w) => (w.from ? <FileRef rel={w.from}>{w.from}</FileRef> : dash) },
        ]}
        rowKey={(w) => w.id}
        searchable={false}
        empty={{ title: hook.writesKnown ? "No write found on its page" : "Not documented", body: hook.writesKnown ? `Paths are read from sentences with a writing word in ${from ?? "its page"}; a path the page names another way is not found.` : "The hook has no page under docs/hooks and no readable script header." }}
      />
    </Section>
  );
}

export const hookTo = (id: string) => `/config/item/hooks/${fmt.enc(id)}`;
