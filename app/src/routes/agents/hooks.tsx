import { ActionButton, DataTable, FieldTable, Go, Loading, Problem, Section, Status, fmt, type ActionDef, type FieldRow } from "@/components/bolt";
import { Blank, HOOK_EVENTS, hookInstalled, useHooks } from "./shared";
import type { HooksStatus } from "./types";

const REFRESH = ["hooks", "agents"];

export function installAction(h: HooksStatus): ActionDef {
  return { label: "Install the hook", kind: "change", cmd: "hooks.install", tone: hookInstalled(h) ? "plain" : "primary", refresh: REFRESH };
}

export function removeAction(): ActionDef {
  return { label: "Remove the hook", kind: "change", cmd: "hooks.uninstall", tone: "stop", refresh: REFRESH };
}

function installedCell(h: HooksStatus) {
  if (hookInstalled(h)) return <Status tone="go">Installed</Status>;
  if (h.registeredEvents.length) return <Status tone="warn">Partly registered</Status>;
  return <Status tone="warn">Not installed</Status>;
}

function rows(h: HooksStatus): FieldRow[] {
  const total = h.registeredEvents.length + h.missingEvents.length;
  return [
    {
      field: "Hook script",
      value: h.scriptInstalled ? (h.scriptCurrent ? "Written, current" : <Status tone="warn">Written, out of date</Status>) : "Not written yet",
      source: h.scriptPath,
    },
    { field: "Installed", value: installedCell(h), source: h.settingsPath },
    { field: "Registered events", value: `${h.registeredEvents.length} of ${total}`, source: h.settingsPath },
    ...(h.missingEvents.length && h.registeredEvents.length
      ? [{ field: "Missing events", value: <span className="font-normal">{h.missingEvents.join(", ")}</span>, source: h.settingsPath }]
      : []),
    {
      field: "Settings file",
      value: h.settingsProblem ? <Status tone="stop">{h.settingsProblem}</Status> : h.settingsExists ? "Found" : "Not there yet: installing creates it",
      source: h.settingsPath,
    },
    { field: "Events folder", value: "One file a day, one line an event", source: h.eventsDir },
    { field: "Last event", value: h.lastEventAt ? <span title={fmt.dateTime(h.lastEventAt)}>{fmt.ago(h.lastEventAt)}</span> : "None yet", source: h.eventsDir },
    { field: "Events today", value: h.eventsToday, source: h.eventsDir },
    ...(h.unreadableLinesToday ? [{ field: "Unreadable lines today", value: h.unreadableLinesToday, source: h.eventsDir }] : []),
    { field: "Other forwarders found", value: h.otherForwarders.length ? h.otherForwarders.join(", ") : "None", source: h.settingsPath },
    { field: "Codex", value: <span className="font-normal">{h.codex.note}</span>, source: h.codex.path },
  ];
}

/**
 * What installing does, in two short lines beside the button. The rest (the script's path, the events folder,
 * the backup's name) is in the preview the button shows before anything is written.
 */
function installLines(h: HooksStatus): [string, string] {
  if (h.missingEvents.length === 0) return [`Rewrites the hook script, which is out of date; the registration in ${h.settingsPath} is already complete.`, "Nothing of yours is removed, and nothing is written until you confirm."];
  const total = h.registeredEvents.length + h.missingEvents.length;
  const adds = h.missingEvents.length === total ? "one hook per event" : `a hook for each of the ${h.missingEvents.length} events still missing`;
  const where = h.settingsExists ? `${h.settingsPath}, after saving a backup of it` : `${h.settingsPath}, which it creates`;
  return [`Adds ${adds} to ${where}.`, "Nothing of yours is removed, and you see the exact change before anything is written."];
}

export function HooksTab({ hooks }: { hooks: ReturnType<typeof useHooks> }) {
  const q = hooks;
  if (q.isLoading) return <Loading what="Reading Claude Code's settings" />;
  if (q.error || !q.data) return <Problem title="The hook status could not be read" error={q.error} retry={() => q.refetch()} />;
  const h = q.data;
  const canInstall = !hookInstalled(h) || !h.scriptCurrent;
  const registered = new Set(h.registeredEvents);
  return (
    <>
      <Section title="MacBolt's hook" note={hookInstalled(h) ? h.note || undefined : undefined}>
        {canInstall ? (
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-hair px-4 py-3">
            <div className="flex items-center gap-3">
              {hookInstalled(h) ? <Status tone="warn">Script out of date</Status> : installedCell(h)}
              <ActionButton action={installAction(h)} size="sm" />
            </div>
            <div className="min-w-[30ch] flex-1 text-mute">
              {installLines(h).map((line) => (
                <p key={line} className="max-w-[75ch]">{line}</p>
              ))}
            </div>
          </div>
        ) : null}
        <FieldTable rows={rows(h)} />
        {h.registeredEvents.length ? (
          <div className="space-y-2 border-b border-hair px-4 py-3">
            <p className="max-w-[75ch] text-mute">
              Removing takes MacBolt's entries out of {h.settingsPath}, after saving a copy. Other hooks stay, and so do the script and the events already recorded. Status is then guessed from processes again.
            </p>
            <ActionButton action={removeAction()} size="sm" />
          </div>
        ) : null}
      </Section>
      <Section title="What the hook records" note="names and short lines; never a prompt's body or a tool's output">
        <DataTable
          id="agents-hook-events"
          rows={HOOK_EVENTS}
          rowKey={(e) => e.event}
          rowTo={(e) => `/agents?view=timeline&event=${e.event}`}
          columns={[
            { key: "event", header: "Event", value: (e) => e.event, cell: (e) => <Go to={`/agents?view=timeline&event=${e.event}`} className="font-bold">{e.event}</Go> },
            { key: "tells", header: "What it tells MacBolt", value: (e) => e.tells },
            {
              key: "registered",
              header: "Registered",
              value: (e) => (registered.has(e.event) ? "Yes" : "No"),
              cell: (e) => (registered.has(e.event) ? <Status tone="go">Yes</Status> : h.registeredEvents.length ? <Status tone="warn">No</Status> : <Blank title="The hook is not installed" />),
            },
          ]}
        />
      </Section>
    </>
  );
}
