import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { call, useRunAction, useUi } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useContextList } from "@/lib/actions";
import type { Dataset } from "@/lib/datasets";
import { cn } from "@/lib/utils";
import { viewMarkdown, type PanelData } from "./export";
import type { View } from "./types";

/**
 * "Export as report": asks for a project, reads every panel's rows (from the cache when they are fresh),
 * renders the view as Markdown and sends it to `views.export`, which previews the file it will write in the
 * project's reports folder.
 */
export function ExportDialog({
  view,
  resolve,
  open,
  onOpenChange,
  beforeExport,
}: {
  view: View;
  resolve: (id: string) => Dataset | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Saves pending edits first, so the core reads the view as it is on screen. */
  beforeExport: () => Promise<void>;
}) {
  const header = useUi((s) => s.context);
  const filterToContext = useUi((s) => s.filterToContext);
  const { list, loading } = useContextList();
  const projects = useMemo(() => list.filter((c) => c.kind === "project"), [list]);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(header?.kind === "project" ? header.id : null);
  const [busy, setBusy] = useState(false);
  const queryClient = useQueryClient();
  const run = useRunAction();
  const shown = projects.filter((p) => !query.trim() || p.name.toLowerCase().includes(query.trim().toLowerCase()));

  const write = async () => {
    if (!picked) return;
    setBusy(true);
    try {
      await beforeExport();
      const panels = view.rows.flatMap((r) => r.panels);
      const data: PanelData[] = await Promise.all(
        panels.map(async (panel): Promise<PanelData> => {
          const dataset = resolve(panel.dataset);
          if (!dataset) return { panel };
          const args = dataset.args ?? {};
          try {
            const answer = await queryClient.ensureQueryData({ queryKey: [dataset.cmd.split(".")[0], dataset.cmd, args], queryFn: () => call(dataset.cmd, args) });
            return { panel, dataset, answer };
          } catch (e) {
            return { panel, dataset, error: e instanceof Error ? e.message : String(e) };
          }
        }),
      );
      const markdown = viewMarkdown(view, data, header, new Date(), filterToContext);
      const result = await run({ label: "Write report", kind: "change", cmd: "views.export", args: { id: view.id, project: picked, markdown }, refresh: ["reports"] });
      if (result?.done && result.ok !== false) onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Export {view.name} as a report</DialogTitle>
          <DialogDescription>
            Writes every panel as a heading and a table of its rows (at most 200) to a dated Markdown file in the project's reports folder. If that file exists, MacBolt asks before replacing it.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a project" aria-label="Find a project" />
          <div role="listbox" aria-label="Project to write the report in" className="max-h-64 overflow-y-auto border-y border-hair">
            {loading && !projects.length ? (
              <div className="p-2 text-mute">Reading your projects…</div>
            ) : !shown.length ? (
              <div className="p-2 text-mute">{projects.length ? "No project matches." : "No projects found. Add a projects folder in Settings."}</div>
            ) : (
              shown.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="option"
                  aria-selected={picked === p.id}
                  onClick={() => setPicked(p.id)}
                  className={cn("flex w-full items-baseline justify-between gap-3 border-b border-hair px-2 py-1 text-left last:border-b-0 hover:bg-tint", picked === p.id && "bg-rule text-background hover:bg-rule")}
                >
                  <span className="font-semibold">{p.name}</span>
                  <span className={cn("truncate font-mono text-xs", picked === p.id ? "text-background/80" : "text-mute")}>{p.id}</span>
                </button>
              ))
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button className="bg-act text-act-on hover:bg-act/85" disabled={!picked || busy} onClick={() => void write()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            Write report
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
