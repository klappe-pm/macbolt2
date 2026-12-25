import { useState, type CSSProperties } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AlertTriangle, GripVertical, MoreHorizontal } from "lucide-react";
import { Empty, Loading, Problem, fmt, useCall, useUi } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Dataset } from "@/lib/datasets";
import { Presentation } from "./presentations";
import {
  DEFAULT_LIMIT, SHOWS, SHOW_LABEL, contextNarrows, drawnAs, groupFieldOf, groupFields, moveBlocked, nameFieldOf, panelRows, showBlocked, tableFields, withoutPicks,
  type Move, type Panel as PanelT, type Show, type View,
} from "./types";

/**
 * One panel of a view: a ruled section whose title is the dataset's, a note with the row count and when it
 * was read, and a menu that changes how it shows, what it shows and where it sits. The grip at the title's
 * left drags it to another place; the menu's Move items do the same from the keyboard.
 */

const MOVES: { move: Move; label: string }[] = [
  { move: "left", label: "Move left" },
  { move: "right", label: "Move right" },
  { move: "newRow", label: "Move to new row" },
  { move: "up", label: "Move up a row" },
  { move: "down", label: "Move down a row" },
];
const LIMITS = [5, 8, 12, 20, 50];

interface PanelProps {
  view: View;
  panel: PanelT;
  dataset: Dataset | undefined;
  onChange: (next: PanelT) => void;
  onMove: (move: Move) => void;
  onRemove: () => void;
}

/** The section frame shared by a working panel and one whose data source is gone. */
function Frame({ panel, title, note, menu, children }: { panel: PanelT; title: string; note?: React.ReactNode; menu: React.ReactNode; children: React.ReactNode }) {
  // dnd-kit's `attributes` would tell a screen reader to press Space to pick the panel up; there is no keyboard
  // drag here (the Move items are the keyboard's way), so only the pointer listeners go on the grip.
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: panel.id });
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition, opacity: isDragging ? 0.6 : undefined };
  return (
    <section ref={setNodeRef} style={style} className="min-h-48 min-w-0" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 border-b-2 border-rule pt-4 pr-2 pb-1 pl-1">
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...listeners}
            // The pointer drags; the keyboard moves panels from the options menu, so the grip is hidden from both.
            tabIndex={-1}
            aria-hidden
            title="Drag to move. From the keyboard: Panel options, then Move."
            className="cursor-grab touch-none rounded-sm p-0.5 text-mute hover:bg-tint hover:text-foreground active:cursor-grabbing"
          >
            <GripVertical className="size-3.5" aria-hidden />
          </button>
          <h2 className="truncate text-[11px] font-extrabold tracking-[0.1em] uppercase">{title}</h2>
        </div>
        <div className="flex min-w-0 items-center gap-2 text-xs text-mute">
          {note}
          {menu}
        </div>
      </div>
      {children}
    </section>
  );
}

export function PanelView(props: PanelProps) {
  return props.dataset ? <LivePanel {...props} dataset={props.dataset} /> : <MissingPanel {...props} />;
}

/** A panel whose dataset id the registry no longer has: said plainly, with the way to remove it. */
function MissingPanel({ panel, onRemove }: PanelProps) {
  return (
    <Frame panel={panel} title={panel.dataset} menu={null}>
      <div className="m-3 flex items-start gap-2 rounded-md border border-stop/40 bg-stop-soft p-3 text-stop-soft-on" role="alert">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">This panel's data source ({panel.dataset}) is not available any more</div>
          <div className="text-xs">It may have been renamed. Remove the panel and add the data again from Add panel.</div>
        </div>
        <Button size="xs" variant="outline" onClick={onRemove}>
          Remove
        </Button>
      </div>
    </Frame>
  );
}

function LivePanel({ view, panel, dataset: d, onChange, onMove, onRemove }: PanelProps & { dataset: Dataset }) {
  const context = useUi((s) => s.context);
  const filterToContext = useUi((s) => s.filterToContext);
  const setFilterToContext = useUi((s) => s.setFilterToContext);
  const inspectCalls = useUi((s) => s.inspectCalls);
  const q = useCall<unknown>(d.cmd, d.args ?? {}, { refetchInterval: d.refreshMs ?? 60_000, placeholderData: keepPreviousData });
  const [filterOpen, setFilterOpen] = useState(false);
  const answer = q.data as { available?: boolean; reason?: string; fix?: string } | undefined;
  const all = q.data !== undefined ? (d.rows(q.data) as Record<string, unknown>[]) : [];
  // One filter for the table, the count, the charts and the export: the panel's own, and the header context.
  const rows = panelRows(d, panel, all, context, filterToContext) as Record<string, unknown>[];
  const narrowedToContext = contextNarrows(d, panel, context, filterToContext);
  // The header's switch, said where the rows are counted. The panel's own "This context only" is changed in its Filter.
  const contextLine =
    context && d.projectField ? (
      narrowedToContext ? (
        <>
          {" "}· in {context.name} only
          {/* With the panel's own "This context only" on, the header's switch would change nothing here, so it is not offered. */}
          {filterToContext && !panel.filter?.contextOnly ? (
            <>
              {" "}·{" "}
              <button type="button" className="underline" onClick={() => setFilterToContext(false)}>
                show all
              </button>
            </>
          ) : null}
        </>
      ) : (
        <>
          {" "}·{" "}
          <button type="button" className="underline" onClick={() => setFilterToContext(true)}>
            Show {context.name} only
          </button>
        </>
      )
    ) : null;
  const note = q.data !== undefined ? (
    <span className="tabular-nums">
      {rows.length.toLocaleString()} {rows.length === 1 ? "row" : "rows"}
      {rows.length !== all.length ? ` of ${all.length.toLocaleString()}` : ""}
      {contextLine} · read {fmt.ago(q.dataUpdatedAt)}
    </span>
  ) : null;

  let body: React.ReactNode;
  if (q.isLoading) body = <Loading what={`Reading ${d.title.toLowerCase()}`} />;
  else if (q.error) body = <Problem title={`${d.title} could not be read`} error={q.error} retry={() => q.refetch()} />;
  else if (answer?.available === false && all.length === 0)
    body = <Empty title={answer.reason ?? `${d.title} is not available on this Mac`} body={answer.fix ? <>To set it up: <span className="font-mono text-xs">{answer.fix}</span></> : d.about} />;
  else body = <Presentation dataset={d} panel={panel} rows={rows} viewId={view.id} readAt={q.dataUpdatedAt} onChange={onChange} contextName={narrowedToContext ? context?.name : undefined} />;

  const shown = drawnAs(panel);
  const fieldKeys = tableFields(d, panel).slice(1).map((f) => f.key);
  const name = nameFieldOf(d);
  const setShow = (show: Show) => onChange({ ...panel, show, filter: withoutPicks(panel.filter) });
  const toggleField = (key: string, on: boolean) => {
    const next = on ? [...fieldKeys, key] : fieldKeys.filter((k) => k !== key);
    onChange({ ...panel, fields: next.length ? d.fields.filter((f) => next.includes(f.key)).map((f) => f.key) : undefined });
  };

  const menu = (
    <Popover open={filterOpen} onOpenChange={setFilterOpen}>
      <DropdownMenu modal={false}>
        <PopoverAnchor asChild>
          <DropdownMenuTrigger asChild>
            <Button size="icon-xs" variant="ghost" aria-label="Panel options" title="Panel options">
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
        </PopoverAnchor>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Show as</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-64">
              <DropdownMenuRadioGroup value={panel.show} onValueChange={(v) => setShow(v as Show)}>
                {SHOWS.map((s) => {
                  const why = showBlocked(d, s);
                  return (
                    <DropdownMenuRadioItem key={s} value={s} disabled={!!why}>
                      <span className="flex flex-col">
                        <span>{SHOW_LABEL[s]}</span>
                        {why ? <span className="text-xs text-mute">{why}</span> : null}
                      </span>
                    </DropdownMenuRadioItem>
                  );
                })}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {shown === "table" ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Fields</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-80 w-60 overflow-y-auto">
                {d.fields
                  .filter((f) => f.key !== name.key)
                  .map((f) => (
                    <DropdownMenuCheckboxItem key={f.key} checked={fieldKeys.includes(f.key)} onSelect={(e) => e.preventDefault()} onCheckedChange={(on) => toggleField(f.key, on === true)}>
                      {f.label}
                    </DropdownMenuCheckboxItem>
                  ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}
          {panel.show === "share" && groupFields(d).length ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Group by</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-56">
                <DropdownMenuRadioGroup value={groupFieldOf(d, panel)?.key} onValueChange={(groupBy) => onChange({ ...panel, groupBy, filter: { ...panel.filter, value: undefined, others: undefined } })}>
                  {groupFields(d).map((f) => (
                    <DropdownMenuRadioItem key={f.key} value={f.key}>
                      {f.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}
          {panel.show === "list" ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Limit</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-40">
                <DropdownMenuRadioGroup value={String(panel.limit ?? DEFAULT_LIMIT)} onValueChange={(v) => onChange({ ...panel, limit: Number(v) })}>
                  {LIMITS.map((n) => (
                    <DropdownMenuRadioItem key={n} value={String(n)}>
                      First {n}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}
          <DropdownMenuItem onSelect={() => setTimeout(() => setFilterOpen(true), 0)}>Filter…</DropdownMenuItem>
          {/* The Inspector, narrowed to the one command this panel reads, with the arguments it sends. */}
          <DropdownMenuItem onSelect={() => inspectCalls({ label: `the ${d.title} panel`, cmd: d.cmd, args: d.args ?? {} })}>Inspect this panel</DropdownMenuItem>
          <DropdownMenuSeparator />
          {MOVES.map((m) => {
            const why = moveBlocked(view, panel.id, m.move);
            return (
              <DropdownMenuItem key={m.move} disabled={!!why} onSelect={() => onMove(m.move)}>
                <span className="flex flex-col">
                  <span>{m.label}</span>
                  {why ? <span className="text-xs text-mute">{why}</span> : null}
                </span>
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onRemove}>
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <PopoverContent align="end" className="w-72 space-y-3">
        <FilterForm dataset={d} panel={panel} onChange={onChange} contextName={context?.name} headerNarrows={filterToContext} />
      </PopoverContent>
    </Popover>
  );

  return (
    <Frame panel={panel} title={d.title} note={note} menu={menu}>
      {body}
    </Frame>
  );
}

function FilterForm({ dataset: d, panel, onChange, contextName, headerNarrows }: { dataset: Dataset; panel: PanelT; onChange: (p: PanelT) => void; contextName?: string; headerNarrows?: boolean }) {
  const f = panel.filter ?? {};
  const set = (patch: Partial<NonNullable<PanelT["filter"]>>) => onChange({ ...panel, filter: { ...f, ...patch } });
  // The text is kept here and given to the panel on Enter or when the box is left: every change saves the view,
  // and on a starter the first one saves a copy and moves to it.
  const [text, setText] = useState(f.text ?? "");
  const commit = () => {
    if ((text.trim() || undefined) !== (f.text || undefined)) set({ text: text.trim() || undefined });
  };
  const textId = `filter-text-${panel.id}`;
  const ctxId = `filter-ctx-${panel.id}`;
  return (
    <>
      <div className="space-y-1">
        <Label htmlFor={textId}>Rows containing</Label>
        <Input
          id={textId}
          value={text}
          placeholder="Any text in the row"
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
        />
        <p className="text-xs text-mute">Press Return to apply.</p>
      </div>
      <div className="flex items-start gap-2">
        <Switch id={ctxId} checked={!!f.contextOnly} disabled={!d.projectField} onCheckedChange={(on) => set({ contextOnly: on || undefined })} />
        <div>
          <Label htmlFor={ctxId}>This context only</Label>
          <p className="text-xs text-mute">
            {!d.projectField
              ? `${d.title} rows do not belong to a project, so they cannot be narrowed to one.`
              : !contextName
                ? "No context is set in the header, so nothing is hidden yet."
                : headerNarrows
                  ? `Every table shows ${contextName} only now. On, this panel keeps to ${contextName} even when they show all.`
                  : `Only rows of ${contextName}, the context in the header.`}
          </p>
        </div>
      </div>
    </>
  );
}
