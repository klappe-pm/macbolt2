import { useMemo } from "react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { Dataset } from "@/lib/datasets";

/**
 * "Add panel": every dataset MacBolt describes, grouped by the domain that reads it, with search. A pick adds
 * a table panel at the end of the last row (or on a new row when that one is full).
 */

const DOMAIN_LABEL: Record<string, string> = {
  overview: "Today and activity",
  planning: "Planning",
  views: "Views",
  spaces: "Spaces",
  projects: "Projects",
  sessions: "Sessions",
  agents: "Agents",
  running: "Running",
  changes: "Changes",
  config: "Configuration",
  usage: "Usage and costs",
  designsystem: "Design system",
  deps: "Dependencies",
  connections: "Connections",
  library: "Library",
  reports: "Reports",
};

export function AddPanelSheet({ open, onOpenChange, datasets, onPick }: { open: boolean; onOpenChange: (open: boolean) => void; datasets: Dataset[]; onPick: (id: string) => void }) {
  // A dataset that needs a record's id (one session's prompts, one setup's flags) has nothing to show on a view.
  const usable = useMemo(() => datasets.filter((d) => !d.needs?.length), [datasets]);
  const leftOut = datasets.length - usable.length;
  const groups = useMemo(() => {
    const m = new Map<string, Dataset[]>();
    for (const d of usable) m.set(d.domain, [...(m.get(d.domain) ?? []), d]);
    return [...m.entries()];
  }, [usable]);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="border-b-2 border-rule">
          <SheetTitle>Add a panel</SheetTitle>
          <SheetDescription>Pick the data to show. It opens as a table; change how it shows from the panel's options.</SheetDescription>
          {leftOut > 0 && (
            <p className="text-xs text-mute">
              {leftOut} more {leftOut === 1 ? "table needs" : "tables need"} one record, such as a single session or setup, so {leftOut === 1 ? "it is" : "they are"} on that record's screen instead.
            </p>
          )}
        </SheetHeader>
        <Command className="min-h-0 flex-1 rounded-none! p-0" label="Data to add">
          <CommandInput placeholder="Search data: servers, costs, drift…" autoFocus />
          <CommandList className="max-h-none flex-1">
            <CommandEmpty>No data matches. Try a shorter word.</CommandEmpty>
            {groups.map(([domain, list]) => (
              <CommandGroup key={domain} heading={DOMAIN_LABEL[domain] ?? domain}>
                {list.map((d) => (
                  <CommandItem key={d.id} value={`${d.title} ${d.id} ${d.about}`} onSelect={() => onPick(d.id)} className="items-start">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="font-semibold">{d.title}</span>
                      <span className="text-xs text-mute">{d.about}</span>
                    </span>
                    <span className="shrink-0 text-right text-xs text-mute tabular-nums">
                      {d.fields.length} fields
                      <br />
                      as a table
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </SheetContent>
    </Sheet>
  );
}
