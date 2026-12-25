import { useMemo, useState } from "react";
import { DataTable, Go, Mono, Page, Tag, useCall, useRunAction, fmt, type Column } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Gate, Section, StateTag, SuggestedCell, SYNC_ACTIONS, SyncBanner, rowTone, show, stateWord, useTabs } from "./shared";
import { CreateItem } from "./create";
import type { Inventory, Option, Scope } from "./types";

const itemTo = (kind: string, id: string) => `/config/item/${kind}/${fmt.enc(id)}`;

/** One delivery switch. It edits the option's cell in the control plane through `config.toggle`. */
export function DeliverySwitch({ kind, option, scope }: { kind: string; option: Option; scope: Scope }) {
  const run = useRunAction();
  const on = option.on[scope.id];
  if (on === undefined) return <span className="text-mute/60">–</span>;
  if (!option.managed) return <Tag tone="act">Loaded</Tag>;
  const locked = option.locked[scope.id];
  const state = option.states[scope.id];
  const why = locked ?? option.details[scope.id];
  const control = (
    <span className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      <Switch
        size="sm"
        checked={on}
        disabled={!!locked}
        aria-label={`${option.name} for ${scope.name}`}
        onCheckedChange={(next) =>
          void run({
            label: `Switch ${option.name} ${next ? "on" : "off"} for ${scope.name}`,
            kind: "change",
            cmd: "config.toggle",
            args: { kind, id: option.id, scope: scope.id, on: next },
            refresh: ["config", "drift"],
          })
        }
      />
      {state === "drifted" || state === "missing" || state === "unmanaged" ? (
        <span className={state === "missing" || state === "drifted" ? "text-xs text-warn" : "text-xs text-act"}>{stateWord(state)}</span>
      ) : null}
    </span>
  );
  if (!why) return control;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{control}</TooltipTrigger>
      <TooltipContent>{why}</TooltipContent>
    </Tooltip>
  );
}

function extraColumns(kind: string): Column<Option>[] {
  const text = (key: string, header: string, mono = false): Column<Option> => ({ key, header, value: (o) => show(o[key]), mono });
  switch (kind) {
    case "skills":
      return [text("files", "Files")];
    case "rules":
      return [{ key: "group", header: "Tier", value: (o) => o.group }];
    case "hooks":
      return [{ key: "group", header: "When", value: (o) => o.group }, text("matcher", "Matches", true), text("registeredHere", "Registered")];
    case "mcp":
    case "plugins":
      return [{ key: "group", header: "Owner", value: (o) => o.group }, text("runtimes", "Runtimes"), text("wanted", "Wanted")];
    case "agents":
      return [text("model", "Model"), text("tools", "Tools")];
    case "runtimes":
      return [text("target", "Folder", true), text("engineEnabled", "Enabled"), text("command", "Command", true), text("installed", "Installed")];
    case "instructions":
      return [{ key: "group", header: "Kind", value: (o) => o.group }];
    default:
      return [];
  }
}

const EMPTY_HINT: Record<string, string> = {
  skills: "Press New skill to write the first one.",
  rules: "Press New rule to write the first one.",
  hooks: "Press New hook to add the first one.",
  mcp: "Declare a server in components.json and add a row in control-plane.md.",
  plugins: "Declare a plugin in components.json and add a row in control-plane.md.",
  agents: "Press New agent definition to write the first one.",
  commands: "No shared commands are declared. Projects keep their own under projects/roots/<project>/commands/.",
  runtimes: "Add a [runtimes.<name>] table to stratarc.toml and a row in control-plane.md.",
};

/** The matrix: one row per option, a Global switch, then one switch column per project with its own. */
export function MatrixTable({ inv, title }: { inv: Inventory; title: string }) {
  const [all, setAll] = useState(false);
  const projects = inv.scopes.filter((s) => s.id !== "global");
  const global = inv.scopes.find((s) => s.id === "global");
  const shown = all ? projects : projects.filter((s) => inv.overrideScopes.includes(s.id));
  const columns = useMemo<Column<Option>[]>(() => {
    const cols: Column<Option>[] = [
      { key: "name", header: inv.label, value: (o) => o.name, cell: (o) => <Go to={itemTo(inv.kind, o.id)}>{o.name}</Go> },
      { key: "suggested", header: "Suggested", plain: true, cell: (o) => <SuggestedCell suggested={o.suggested} /> },
      { key: "state", header: "State", value: (o) => stateWord(o.state), cell: (o) => <StateTag state={o.state} /> },
      ...extraColumns(inv.kind),
    ];
    if (global) cols.push({ key: "global", header: "Global", value: (o) => (o.on.global ? 1 : 0), cell: (o) => <DeliverySwitch kind={inv.kind} option={o} scope={global} /> });
    for (const s of shown) {
      cols.push({ key: `s:${s.id}`, header: s.id, value: (o) => (o.on[s.id] ? 1 : 0), cell: (o) => <DeliverySwitch kind={inv.kind} option={o} scope={s} /> });
    }
    cols.push(
      { key: "deliveredTo", header: "On in", value: (o) => o.deliveredTo, align: "right" },
      { key: "pending", header: "Not synced", value: (o) => o.pending || null, align: "right" },
      { key: "changed", header: "Changed", value: (o) => o.changed ?? "", cell: (o) => fmt.ago(o.changed) },
      { key: "source", header: "Source", value: (o) => o.source ?? "", cell: (o) => (o.source ? <Mono>{o.source}</Mono> : <span className="text-mute">Not in source</span>) },
      { key: "description", header: "What it is", value: (o) => o.description },
    );
    return cols;
  }, [inv, global, shown]);
  const n = inv.counts ?? {};
  const inSource = inv.options.filter((o) => o.managed).length;
  const others = inv.options.length - inSource;
  return (
    <Section
      title={`${inSource} ${title}${others ? `, ${others} not in source` : ""}`}
      note={
        <>
          <span>
            {[n.drifted ? `${n.drifted} drifted` : "", n.missing ? `${n.missing} missing` : "", n.unmanaged ? `${n.unmanaged} unmanaged` : ""].filter(Boolean).join(" · ") || "none need you"}
            {inv.overrideScopes.length ? ` · ${inv.overrideScopes.length} of ${projects.length} projects have their own` : ""}
          </span>
          {projects.length > inv.overrideScopes.length || all ? (
            <Button size="xs" variant="outline" onClick={() => setAll(!all)}>
              {all ? "Show only projects with their own" : `Show all ${projects.length} projects`}
            </Button>
          ) : null}
          <CreateItem kind={inv.kind} scopes={inv.scopes} />
        </>
      }
    >
      <DataTable
        rows={inv.options}
        columns={columns}
        rowKey={(o) => o.id}
        rowTo={(o) => itemTo(inv.kind, o.id)}
        tone={(o) => rowTone(o.state)}
        empty={{ title: `No ${title.toLowerCase()} in the source`, body: EMPTY_HINT[inv.kind] }}
      />
    </Section>
  );
}

const SUBS: Record<string, string> = {
  skills: "Switch each skill on or off, globally and per project. A switch saves to the source; a sync delivers it.",
  rules: "Rules every session must follow. Global rules are locked on. Switch the rest per project.",
  hooks: "Scripts that run at points in a session. The guardline safety hook is locked on.",
  mcp: "Servers that give agents tools, as declared in components.json.",
  plugins: "Plugins declared in components.json and where they are enabled.",
  runtimes: "The agent programs the source is rendered into, and whether each is set up on this Mac.",
};
const TITLES: Record<string, string> = { skills: "Skills", rules: "Rules", hooks: "Hooks", mcp: "MCP servers", plugins: "Plugins", runtimes: "Runtimes", agents: "Agent definitions", commands: "Commands", instructions: "Instruction delivery" };

const DELIVERIES: Record<string, string> = { skills: "skill deliveries", rules: "rule deliveries", hooks: "hook deliveries", mcp: "MCP server deliveries", plugins: "plugin deliveries", runtimes: "runtimes" };

/** A kind's matrix as a section, for tabs that show more than one. */
export function MatrixSection({ kind, hideWhenEmpty }: { kind: string; hideWhenEmpty?: boolean }) {
  const q = useCall<Inventory>("config.inventory", { kind });
  if (hideWhenEmpty && (!q.data || q.data.available === false || q.data.options.length === 0)) return null;
  return <Gate q={q}>{(inv) => <MatrixTable inv={inv} title={TITLES[kind] ?? kind} />}</Gate>;
}

/** A Configuration tab that is one matrix. */
export function MatrixScreen({ kind, also }: { kind: string; also?: string[] }) {
  const tabs = useTabs();
  const q = useCall<Inventory>("config.inventory", { kind });
  return (
    <Page title="Configuration" sub={SUBS[kind]} tabs={tabs} actions={SYNC_ACTIONS}>
      <Gate q={q}>
        {(inv) => (
          <>
            <SyncBanner pending={inv.pending} what={DELIVERIES[kind] ?? "deliveries"} />
            <MatrixTable inv={inv} title={TITLES[kind] ?? kind} />
            {(also ?? []).map((k) => (
              <MatrixSection key={k} kind={k} hideWhenEmpty />
            ))}
          </>
        )}
      </Gate>
    </Page>
  );
}
