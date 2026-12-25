import { useId, useMemo, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { DataTable, Go, Loading, Mono, Page, Problem, Tag, useCall, useRunAction, fmt, type Column } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CountFilter, FileRef, Gate, Section, StateTag, SuggestedCell, SYNC_ACTIONS, SyncBanner, dash, rowTone, show, stateWord, useFilter, useTabs } from "./shared";
import { CreateItem } from "./create";
import type { Inventory, Option, Scope } from "./types";

export const itemTo = (kind: string, id: string) => `/config/item/${kind}/${fmt.enc(id)}`;

/** One delivery switch. It edits the option's cell in the control plane through `config.toggle`. */
export function DeliverySwitch({ kind, option, scope }: { kind: string; option: Option; scope: Scope }) {
  const run = useRunAction();
  const whyId = useId();
  const on = option.on[scope.id];
  if (on === undefined) return dash;
  if (!option.managed) return <Tag tone="warn">Loaded</Tag>;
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
        aria-describedby={why ? whyId : undefined}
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
      {state === "drifted" || state === "missing" || state === "unmanaged" ? <span className="text-xs text-warn">{stateWord(state)}</span> : null}
    </span>
  );
  if (!why) return control;
  // The reason is the switch's description (read with it by a screen reader) and a tooltip on a focusable span,
  // so the keyboard reaches it even when the switch is disabled.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-act/60">
          {control}
          <span id={whyId} className="sr-only">{`${locked ? "Locked: " : ""}${why}`}</span>
        </span>
      </TooltipTrigger>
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

/** The `?state=` filter: one state, `pending` (drifted or missing), or `source`/`other` for what is and is not in the source. */
export function matchesState(o: Option, state: string | null): boolean {
  if (!state) return true;
  if (state === "pending") return o.pending > 0;
  if (state === "source") return o.managed;
  if (state === "other") return !o.managed;
  return o.state === state;
}

/**
 * The matrix: one row per option, a Global switch, then one switch column per project with its own.
 * `?state=` narrows the rows and `?projects=all` shows every project column; both live in the address.
 */
export function MatrixTable({ inv, title, extra, lead, filter }: { inv: Inventory; title: string; extra?: Column<Option>[]; lead?: ReactNode; filter?: (o: Option) => boolean }) {
  const { pathname } = useLocation();
  const [projectsParam, setProjects] = useFilter("projects");
  const [state, setState] = useFilter("state");
  const all = projectsParam === "all";
  const projects = inv.scopes.filter((s) => s.id !== "global");
  const global = inv.scopes.find((s) => s.id === "global");
  const shown = all ? projects : projects.filter((s) => inv.overrideScopes.includes(s.id));
  const columns = useMemo<Column<Option>[]>(() => {
    const cols: Column<Option>[] = [
      { key: "name", header: inv.label, value: (o) => o.name, cell: (o) => <Go to={(o.to as string | undefined) ?? itemTo(inv.kind, o.id)}>{o.name}</Go> },
      { key: "suggested", header: "Suggested", plain: true, cell: (o) => <SuggestedCell suggested={o.suggested} /> },
      { key: "state", header: "State", value: (o) => stateWord(o.state), cell: (o) => <StateTag state={o.state} /> },
      ...(extra ?? extraColumns(inv.kind)),
    ];
    if (global) cols.push({ key: "global", header: "Global", value: (o) => (o.on.global ? 1 : 0), cell: (o) => <DeliverySwitch kind={inv.kind} option={o} scope={global} /> });
    for (const s of shown) {
      cols.push({ key: `s:${s.id}`, header: s.name, value: (o) => (o.on[s.id] ? 1 : 0), cell: (o) => <DeliverySwitch kind={inv.kind} option={o} scope={s} /> });
    }
    cols.push(
      { key: "deliveredTo", header: "Scopes on", value: (o) => o.deliveredTo, align: "right" },
      { key: "pending", header: "Waiting", value: (o) => o.pending || null, align: "right" },
      { key: "changed", header: "Changed", value: (o) => o.changed ?? "", cell: (o) => (o.changed ? fmt.ago(o.changed) : dash) },
      { key: "added", header: "Added", value: (o) => o.added ?? "", cell: (o) => (o.added ? fmt.ago(o.added) : dash), hideBlank: true },
      { key: "source", header: "Source", value: (o) => o.source ?? "", cell: (o) => (o.source ? <FileRef rel={o.sourceRel}><Mono>{o.source}</Mono></FileRef> : <span className="text-mute">Not in source</span>) },
      { key: "description", header: "What it is", value: (o) => o.description },
    );
    return cols;
  }, [inv, global, shown, extra]);
  const n = inv.counts ?? {};
  const inSource = inv.options.filter((o) => o.managed).length;
  const others = inv.options.length - inSource;
  const rows = useMemo(() => inv.options.filter((o) => matchesState(o, state) && (filter?.(o) ?? true)), [inv.options, state, filter]);
  const narrowed = state != null || (filter != null && rows.length !== inv.options.length);
  return (
    <Section
      // The table lists every option, those not in the source too, so the title counts the rows it heads.
      title={narrowed ? `${rows.length} of ${inv.options.length} ${title.toLowerCase()}` : others ? `${rows.length} ${title}, ${others} not in source` : `${rows.length} ${title}`}
      note={
        <>
          <span className="inline-flex flex-wrap items-center gap-1">
            <CountFilter n={n.drifted ?? 0} label="drifted" value="drifted" current={state} set={setState} />
            <CountFilter n={n.missing ?? 0} label="missing" value="missing" current={state} set={setState} />
            <CountFilter n={n.unmanaged ?? 0} label="unmanaged" value="unmanaged" current={state} set={setState} />
            <CountFilter n={others} label="not in source" value="other" current={state} set={setState} />
            {!n.drifted && !n.missing && !n.unmanaged && !others ? <span>none need you</span> : null}
            {state ? (
              <Button size="xs" variant="outline" className="h-5 px-1.5 font-normal" onClick={() => setState(null)}>
                Show all {inv.options.length}
              </Button>
            ) : null}
          </span>
          {inv.overrideScopes.length ? <span>{inv.overrideScopes.length} of {projects.length} projects have their own</span> : null}
          {projects.length > inv.overrideScopes.length || all ? (
            <Button size="xs" variant="outline" onClick={() => setProjects(all ? null : "all")}>
              {all ? "Show only projects with their own" : `Show all ${projects.length} projects`}
            </Button>
          ) : null}
          <CreateItem kind={inv.kind} scopes={inv.scopes} />
        </>
      }
    >
      {lead}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(o) => o.id}
        rowTo={(o) => (o.to as string | undefined) ?? itemTo(inv.kind, o.id)}
        tone={(o) => rowTone(o.state)}
        id={`config.${inv.kind}`}
        empty={inv.options.length ? { title: "Nothing matches this filter", action: { label: "Show all", kind: "nav", to: pathname } } : { title: `No ${title.toLowerCase()} in the source`, body: EMPTY_HINT[inv.kind] }}
      />
    </Section>
  );
}

const SUBS: Record<string, string> = {
  skills: "Switch each skill on or off, globally and per project. A switch saves to the source; a sync delivers it.",
  rules: "Rules every session must follow. Global rules are locked on. Switch the rest per project.",
  mcp: "Servers that give agents tools, as declared in components.json.",
  plugins: "Plugins declared in components.json and where they are enabled.",
  runtimes: "The agent programs the source is rendered into, and whether each is set up on this Mac.",
};
export const TITLES: Record<string, string> = { skills: "Skills", rules: "Rules", hooks: "Hooks", mcp: "MCP servers", plugins: "Plugins", runtimes: "Runtimes", agents: "Agent definitions", commands: "Commands", instructions: "Instruction delivery" };

export const DELIVERIES: Record<string, [string, string]> = {
  skills: ["skill delivery", "skill deliveries"],
  rules: ["rule delivery", "rule deliveries"],
  hooks: ["hook delivery", "hook deliveries"],
  mcp: ["MCP server delivery", "MCP server deliveries"],
  plugins: ["plugin delivery", "plugin deliveries"],
  runtimes: ["runtime", "runtimes"],
};

/** A kind's matrix as a section, for tabs that show more than one. Hidden only while it is empty; a failure is shown. */
export function MatrixSection({ kind, hideWhenEmpty }: { kind: string; hideWhenEmpty?: boolean }) {
  const q = useCall<Inventory>("config.inventory", { kind });
  if (q.error) return <Problem title={`${TITLES[kind] ?? kind} could not be read`} error={q.error} retry={() => void q.refetch()} />;
  if (hideWhenEmpty) {
    if (q.isLoading || !q.data) return <Loading what={`Reading ${(TITLES[kind] ?? kind).toLowerCase()}`} />;
    if (q.data.available === false || q.data.options.length === 0) return null;
  }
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
            <SyncBanner pending={inv.pending} what={DELIVERIES[kind] ?? ["delivery", "deliveries"]} pendingTo="?state=pending" />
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
