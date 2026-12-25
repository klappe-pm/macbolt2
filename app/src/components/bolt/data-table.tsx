import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowDown, ArrowUp, Columns3, Copy, GripVertical, Search } from "lucide-react";
import { toast } from "sonner";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import { cn } from "@/lib/utils";
import { inContext, useUi, type TableSettings } from "@/lib/store";
import { Empty, type Tone } from "./primitives";
import type { ActionDef } from "@/lib/actions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/**
 * One column holds one value. `value` is what sorting and search use; `cell` is how it is drawn
 * (defaults to the value as text).
 */
export interface Column<T> {
  key: string;
  header: string;
  value?: (row: T) => string | number | boolean | null | undefined;
  cell?: (row: T) => ReactNode;
  mono?: boolean;
  align?: "right";
  /** Do not offer sorting (use for action columns). */
  plain?: boolean;
  /** Leave the column out while no row has a value for it. */
  hideBlank?: boolean;
}

const ROW_TONE: Record<Tone, string> = {
  act: "bg-act-soft/60",
  go: "bg-go-soft/60",
  warn: "bg-warn-soft/70",
  stop: "bg-stop-soft/70",
  none: "",
};

/** The pinned first cell must be opaque, so it gets the tint mixed onto the page colour. */
const STICKY_TONE: Record<Tone, string> = {
  act: "bg-[color-mix(in_oklab,var(--ds-role-primary-container)_60%,var(--ds-role-surface))]",
  go: "bg-[color-mix(in_oklab,var(--ds-role-secondary-container)_60%,var(--ds-role-surface))]",
  warn: "bg-[color-mix(in_oklab,var(--ds-role-tertiary-container)_70%,var(--ds-role-surface))]",
  stop: "bg-[color-mix(in_oklab,var(--ds-role-error-container)_70%,var(--ds-role-surface))]",
  none: "",
};

const PAGE = 100;
/** A column can be dragged no narrower than this. */
export const MIN_COLUMN_WIDTH = 56;
/** How far an arrow key on a column edge moves it. */
const KEY_STEP = 8;

/**
 * Puts the table's columns in the saved order and drops the hidden ones. The first column is the name of the
 * thing and always stays first and shown. Keys the settings name but the table no longer has are ignored;
 * columns the settings do not know go at the end in their own order.
 */
export function arrangeColumns<T>(columns: Column<T>[], settings: TableSettings | undefined): { ordered: Column<T>[]; shown: Column<T>[] } {
  if (columns.length === 0) return { ordered: [], shown: [] };
  const [name, ...rest] = columns;
  const byKey = new Map(rest.map((c) => [c.key, c]));
  const ordered: Column<T>[] = [name];
  for (const key of settings?.order ?? []) {
    const col = byKey.get(key);
    if (col && key !== name.key) {
      ordered.push(col);
      byKey.delete(key);
    }
  }
  for (const col of rest) if (byKey.has(col.key)) ordered.push(col);
  const hidden = new Set(settings?.hidden ?? []);
  return { ordered, shown: ordered.filter((c, i) => i === 0 || !hidden.has(c.key)) };
}

/** Drops empty lists and maps, so untouched settings read as "nothing saved". */
function tidy(s: TableSettings): TableSettings {
  const out: TableSettings = {};
  if (s.order?.length) out.order = s.order;
  if (s.hidden?.length) out.hidden = s.hidden;
  if (s.widths && Object.keys(s.widths).length) out.widths = s.widths;
  return out;
}

const hasSettings = (s: TableSettings | undefined) => !!s && Object.keys(tidy(s)).length > 0;

/**
 * Moves one column past another in the Columns menu and gives back the whole order to save. `base` is every
 * column the table declares (minus the name) in its current order; `present` is the subset on offer right now,
 * in the same order. Only the slots of present columns are refilled, so a column that is away for the moment
 * (`hideBlank` with nothing to show) keeps its place instead of falling to the end when it comes back.
 */
export function moveColumn(base: string[], present: string[], from: number, to: number): string[] {
  const moved = arrayMove(present, from, to);
  const slots = new Set(present);
  let i = 0;
  return base.map((k) => (slots.has(k) ? moved[i++] : k));
}

const PHONE = "(max-width: 767px)";
/** True under Tailwind's md breakpoint, where the name column has its own width rule. */
function usePhone(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia?.(PHONE);
      if (!mq?.addEventListener) return () => {};
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia?.(PHONE).matches ?? false,
    () => false,
  );
}

/** A blank header is an actions column; assistive tech still needs a word for it. */
const headerText = (header: string) => header || "Actions";

/**
 * RFC 4180: a field with a comma, a quote or a line break is quoted, and a quote inside is doubled. Lines end in CRLF.
 * Text that starts with = + - @ (or a tab or carriage return) gets a leading ' so a spreadsheet shows it rather
 * than running it as a formula: commit messages, file names and transcripts end up here. Numbers are left alone.
 */
export function toCsv(rows: (string | number | boolean | null | undefined)[][]): string {
  const field = (v: string | number | boolean | null | undefined) => {
    let s = v == null ? "" : String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(field).join(",")).join("\r\n");
}

/** What a table keeps while the window is open, so a drill into a row and Back come back to the same view. */
interface Remembered {
  sort: { id: string; desc: boolean } | null;
  query: string;
  shown: number;
}

function readRemembered(key: string): Remembered | undefined {
  try {
    const raw = window.sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Remembered) : undefined;
  } catch {
    return undefined; // no storage, or a value that is not ours: start fresh
  }
}

function writeRemembered(key: string, value: Remembered) {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage is full or off: the table still works, it just forgets.
  }
}

/** The one button of the row's Suggested column, if the row has one. */
const suggestedButton = (row: HTMLElement) => row.querySelector<HTMLElement>("td[data-suggested] button, td[data-suggested] a[href]");

/**
 * The ruled table used on every list screen: short headers, one value per cell, sideways scrolling with
 * the first column pinned, sorting, search, and a click on a row opens its detail screen.
 *
 * With an `id` the table is arrangeable: a header's right edge drags the column's width, and the "Columns"
 * control hides, shows and reorders columns. The result is saved in the store under that id, so a saved
 * workspace keeps it. Without an id nothing is saved and nothing is offered.
 */
export function DataTable<T>({
  rows,
  columns: allColumns,
  rowKey,
  rowTo,
  onRowClick,
  tone,
  projectOf,
  empty,
  searchable,
  initialSort,
  dense = true,
  id,
  onRowsChange,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  /** Where a click on the row goes. Every list should have one. Rows it gives nothing for are not clickable. */
  rowTo?: (row: T) => string | undefined;
  onRowClick?: (row: T) => void;
  /** Tints the whole row: act (needs you), go (running), warn (set up or drift), stop (blocked). */
  tone?: (row: T) => Tone | undefined;
  /** The row's project path. When given, the header context filters the table. */
  projectOf?: (row: T) => string | null | undefined;
  empty?: { title: string; body?: ReactNode; action?: ActionDef };
  /** Show a search box above the table (default: when there are more than 12 rows). */
  searchable?: boolean;
  initialSort?: { key: string; desc?: boolean };
  dense?: boolean;
  /** Names the table in the store. With one, column order, hidden columns and widths are remembered. */
  id?: string;
  /** Called with the rows on screen whenever filtering, sorting or paging changes them. */
  onRowsChange?: (visible: T[]) => void;
}) {
  const navigate = useNavigate();
  const context = useUi((s) => s.context);
  const filterToContext = useUi((s) => s.filterToContext);
  const setFilterToContext = useUi((s) => s.setFilterToContext);
  const saved = useUi((s) => (id ? s.tables[id] : undefined));
  const setTable = useUi((s) => s.setTable);
  // Sort, filter and page count are kept per screen and table for the window's life (sessionStorage), so
  // opening a row and coming back shows the same view. A table is named by its id, else by its first header,
  // empty-state title and column keys, which tell two tables on one screen apart.
  const { pathname } = useLocation();
  const memoryKey = `bolt.table:${pathname}:${id ?? `${allColumns[0]?.header ?? ""}|${empty?.title ?? ""}|${allColumns.map((c) => c.key).join(",")}`}`;
  const sortFrom = (r: Remembered | undefined) => {
    if (r) return r.sort ? [r.sort] : [];
    return initialSort ? [{ id: initialSort.key, desc: !!initialSort.desc }] : [];
  };
  const [remembered] = useState(() => readRemembered(memoryKey));
  const [sorting, setSorting] = useState<{ id: string; desc: boolean }[]>(() => sortFrom(remembered));
  const [typed, setTyped] = useState(remembered?.query ?? "");
  const [shown, setShown] = useState(remembered?.shown ?? PAGE);
  // A screen that stays mounted while its record changes (keepPreviousData) gives the table a new key: read that
  // record's view now, during render, so the effect below never writes this record's filter under the next one's key.
  const [memoryFor, setMemoryFor] = useState(memoryKey);
  if (memoryFor !== memoryKey) {
    const next = readRemembered(memoryKey);
    setMemoryFor(memoryKey);
    setSorting(sortFrom(next));
    setTyped(next?.query ?? "");
    setShown(next?.shown ?? PAGE);
  }
  const showSearch = searchable ?? rows.length > 12;
  // A remembered query counts only while the box is on screen; otherwise rows would vanish with nothing to clear.
  const query = showSearch ? typed : "";
  useEffect(() => {
    writeRemembered(memoryKey, { sort: sorting[0] ?? null, query, shown });
  }, [memoryKey, sorting, query, shown]);
  /** The width of the column being dragged right now; the store gets it when the drag ends. */
  const [live, setLive] = useState<{ key: string; width: number } | null>(null);

  const save = useCallback(
    (patch: Partial<TableSettings>) => {
      if (!id) return;
      setTable(id, tidy({ ...(useUi.getState().tables[id] ?? {}), ...patch }));
    },
    [id, setTable],
  );

  const scoped = useMemo(
    () => (projectOf ? rows.filter((r) => inContext(projectOf(r), context, filterToContext)) : rows),
    [rows, projectOf, context, filterToContext],
  );
  const hiddenByContext = rows.length - scoped.length;
  const present = useMemo(
    () =>
      allColumns.filter(
        (c) =>
          !c.hideBlank ||
          scoped.some((r) => {
            const v = c.value?.(r);
            return v != null && v !== "";
          }),
      ),
    [allColumns, scoped],
  );
  const { ordered, shown: columns } = useMemo(() => (id ? arrangeColumns(present, saved) : { ordered: present, shown: present }), [present, saved, id]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return scoped;
    return scoped.filter((r) =>
      columns.some((c) => {
        const v = c.value?.(r);
        return v != null && String(v).toLowerCase().includes(q);
      }),
    );
  }, [scoped, query, columns]);

  const all = useMemo(() => {
    const s = sorting[0];
    const col = s ? present.find((c) => c.key === s.id) : undefined; // a hidden column still sorts
    if (!s || !col?.value) return filtered;
    const dir = s.desc ? -1 : 1;
    return [...filtered].sort((x, y) => {
      const a = col.value!(x);
      const b = col.value!(y);
      if (a == null || a === "") return b == null || b === "" ? 0 : 1; // blanks last either way
      if (b == null || b === "") return -1;
      if (typeof a === "number" && typeof b === "number") return (a - b) * dir;
      return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" }) * dir;
    });
  }, [filtered, sorting, present]);
  const visible = useMemo(() => all.slice(0, shown), [all, shown]);
  // Tell the listener only when the rows themselves changed, not when a parent render made a new array of the same rows.
  const sent = useRef<T[] | null>(null);
  useEffect(() => {
    if (!onRowsChange) return;
    const last = sent.current;
    if (last && last.length === visible.length && last.every((r, i) => r === visible[i])) return;
    sent.current = visible;
    onRowsChange(visible);
  }, [visible, onRowsChange]);
  const phone = usePhone();

  const widthOf = (key: string): number | undefined => {
    const w = live?.key === key ? live.width : saved?.widths?.[key];
    return w ? Math.max(MIN_COLUMN_WIDTH, w) : undefined; // older or hand-edited data is clamped on read
  };
  const sizeStyle = (key: string, first: boolean): CSSProperties | undefined => {
    if (first && phone) return undefined; // on a phone the name column keeps its own rule, so the action beside it stays in view
    const w = widthOf(key);
    return w ? { width: w, minWidth: w, maxWidth: w } : undefined;
  };
  // When every column has a width, the table must not be stretched to the wrapper, or the widths drawn would not be the widths saved.
  const allSized = columns.every((c, i) => sizeStyle(c.key, i === 0));

  return (
    <div className="min-w-0">
      {showSearch || hiddenByContext > 0 || id ? (
        <div className={cn("flex flex-wrap items-center border-b border-hair px-4 py-1", id ? "gap-x-3 gap-y-1" : "gap-3")}>
          {showSearch ? (
            <label className="flex items-center gap-1.5 text-mute">
              <Search className="size-3.5" aria-hidden />
              <input
                className="w-52 bg-transparent py-0.5 text-foreground outline-none placeholder:text-mute"
                placeholder={`Filter ${scoped.length} ${scoped.length === 1 ? "row" : "rows"}`}
                aria-label="Filter rows"
                value={query}
                onChange={(e) => {
                  setTyped(e.target.value);
                  setShown(PAGE);
                }}
              />
            </label>
          ) : null}
          {query ? <span className="text-xs text-mute">{filtered.length} match</span> : null}
          <Button
            size="xs"
            variant="ghost"
            className="text-mute hover:text-foreground"
            disabled={all.length === 0}
            title={all.length === 0 ? "Nothing to copy" : "Copy every row that matches, with a header line"}
            onClick={() => {
              const cols = columns.filter((c) => c.value);
              const text = toCsv([cols.map((c) => headerText(c.header)), ...all.map((r) => cols.map((c) => c.value!(r)))]);
              navigator.clipboard.writeText(text).then(
                () => toast.success(`Copied ${all.length} ${all.length === 1 ? "row" : "rows"}`),
                (e: unknown) => toast.error("Could not copy", { description: e instanceof Error ? e.message : String(e) }),
              );
            }}
          >
            <Copy aria-hidden />
            Copy as CSV
          </Button>
          <span className="flex-1" />
          {context && projectOf ? (
            <span className="text-xs text-mute">
              {filterToContext ? (
                <>
                  Showing {context.name} only
                  {hiddenByContext > 0 ? ` · ${hiddenByContext} other rows hidden` : ""} ·{" "}
                  <button className="underline" onClick={() => setFilterToContext(false)}>
                    show all
                  </button>
                </>
              ) : (
                <button className="underline" onClick={() => setFilterToContext(true)}>
                  Show {context.name} only
                </button>
              )}
            </span>
          ) : null}
          {id ? (
            <ColumnsMenu
              columns={ordered}
              hidden={saved?.hidden ?? []}
              changed={hasSettings(saved)}
              onHidden={(hidden) => save({ hidden })}
              onMove={(from, to) =>
                save({
                  order: moveColumn(
                    arrangeColumns(allColumns, saved).ordered.slice(1).map((c) => c.key),
                    ordered.slice(1).map((c) => c.key),
                    from,
                    to,
                  ),
                })
              }
              onReset={() => setTable(id, {})}
            />
          ) : null}
        </div>
      ) : null}
      {all.length === 0 ? (
        query ? (
          <Empty title={`Nothing matches “${query}”`} />
        ) : hiddenByContext > 0 ? (
          <Empty title={`Nothing here for ${context?.name}`} body={`${hiddenByContext} rows belong to other projects. Use “show all” above to see them.`} />
        ) : (
          <Empty title={empty?.title ?? "Nothing here yet"} body={empty?.body} action={empty?.action} />
        )
      ) : (
        <div className="overflow-x-auto border-b border-hair">
          <table className={cn("w-max border-collapse", !allSized && "min-w-full")} aria-rowcount={all.length + 1}>
            <thead>
              <tr aria-rowindex={1}>
                {columns.map((col, i) => {
                  const sorted = sorting[0]?.id === col.key ? (sorting[0].desc ? "desc" : "asc") : false;
                  const canSort = !col.plain && !!col.value;
                  const sized = sizeStyle(col.key, i === 0);
                  return (
                    <th
                      key={col.key}
                      scope="col"
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      aria-label={id ? headerText(col.header) : undefined} // the resize handle inside would otherwise join the name
                      style={sized}
                      className={cn(
                        "border-b border-rule bg-tint px-2.5 py-1 text-left text-[10px] font-bold tracking-[0.08em] whitespace-nowrap uppercase",
                        i === 0 && "sticky left-0 z-10 pl-4",
                        col.align === "right" && "text-right",
                        id && i !== 0 && "relative", // the pinned first header is already positioned
                        sized && "overflow-hidden text-ellipsis",
                      )}
                    >
                      {canSort ? (
                        <button
                          className="inline-flex items-center gap-1 tracking-[0.08em] uppercase hover:text-act"
                          onClick={() =>
                            setSorting(sorted === "asc" ? [{ id: col.key, desc: true }] : sorted === "desc" ? [] : [{ id: col.key, desc: false }])
                          }
                        >
                          {col.header}
                          {sorted === "asc" ? <ArrowUp className="size-3" aria-hidden /> : null}
                          {sorted === "desc" ? <ArrowDown className="size-3" aria-hidden /> : null}
                        </button>
                      ) : col.header ? (
                        col.header
                      ) : (
                        <span className="sr-only">{headerText(col.header)}</span>
                      )}
                      {id && !(i === 0 && phone) ? ( // on a phone the name column is not sized, so it has no edge to drag
                        <ColumnEdge
                          header={headerText(col.header)}
                          width={widthOf(col.key)}
                          onLive={(w) => setLive(w == null ? null : { key: col.key, width: w })}
                          onCommit={(w) => {
                            setLive(null);
                            save({ widths: { ...(saved?.widths ?? {}), [col.key]: w } });
                          }}
                        />
                      ) : null}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {visible.map((row, n) => {
                const t = tone?.(row) ?? "none";
                const to = rowTo?.(row);
                const clickable = !!onRowClick || !!to;
                const go = () => {
                  if (onRowClick) onRowClick(row);
                  else if (to) navigate(to);
                };
                // With focus on the row: arrows and Home/End move between the rows that can take focus (the
                // clickable ones), Enter opens it, Cmd+Enter (or Ctrl+Enter) presses its Suggested button. Keys
                // inside a cell's own button or link are left alone.
                const onKey = (e: ReactKeyboardEvent<HTMLTableRowElement>) => {
                  if (e.target !== e.currentTarget) return;
                  const tr = e.currentTarget;
                  const siblings = (Array.from(tr.parentElement?.children ?? [tr]) as HTMLElement[]).filter((el) => el === tr || el.hasAttribute("tabindex"));
                  const at = siblings.indexOf(tr);
                  let next: HTMLElement | undefined;
                  if (e.key === "ArrowDown") next = siblings[at + 1];
                  else if (e.key === "ArrowUp") next = siblings[at - 1];
                  else if (e.key === "Home") next = siblings[0];
                  else if (e.key === "End") next = siblings[siblings.length - 1];
                  else if (e.key === "Enter") {
                    if (e.metaKey || e.ctrlKey) {
                      e.preventDefault();
                      suggestedButton(tr)?.click();
                    } else if (clickable) go();
                    return;
                  } else return;
                  if (next) {
                    e.preventDefault();
                    next.focus();
                  }
                };
                return (
                  <tr
                    key={rowKey(row)}
                    aria-rowindex={n + 2}
                    tabIndex={clickable ? 0 : undefined}
                    onClick={clickable ? go : undefined}
                    onKeyDown={onKey}
                    className={cn("group border-b border-hair", ROW_TONE[t], clickable && "cursor-pointer hover:bg-act-soft")}
                  >
                    {columns.map((col, i) => {
                      const v = col.value?.(row);
                      const drawn = col.cell ? col.cell(row) : v == null || v === "" ? <span className="text-mute/60">–</span> : String(v);
                      return (
                        <td
                          key={col.key}
                          data-suggested={col.key === "suggested" || col.header === "Suggested" ? "" : undefined}
                          style={sizeStyle(col.key, i === 0)}
                          className={cn(
                            "max-w-[360px] overflow-hidden px-2.5 text-ellipsis whitespace-nowrap",
                            dense ? "py-1" : "py-1.5",
                            col.mono && "font-mono text-xs",
                            col.align === "right" && "text-right",
                            i === 0 && "sticky left-0 z-[1] pl-4 font-bold",
                            i === 0 && (t === "none" ? "bg-background group-hover:bg-[color-mix(in_oklab,var(--ds-role-primary-container),var(--ds-role-surface)_0%)]" : STICKY_TONE[t]),
                          )}
                        >
                          {/* On a phone the name takes two lines of half the width, so the action beside it is in view. */}
                          {i === 0 ? <div className="truncate max-md:line-clamp-2 max-md:w-max max-md:max-w-[46vw] max-md:break-words max-md:whitespace-normal">{drawn}</div> : drawn}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {all.length > shown ? (
        <div className="flex items-center gap-3 px-4 py-1.5 text-xs text-mute">
          Showing {shown} of {all.length}
          <Button size="xs" variant="outline" onClick={() => setShown(shown + PAGE)}>
            Show {Math.min(PAGE, all.length - shown)} more
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setShown(all.length)}>
            Show all
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The right edge of a header. Dragging it sets the column's width; Left and Right arrows do the same from the
 * keyboard; Escape during a drag puts the old width back. The width is written to the store once, when the
 * drag ends.
 */
function ColumnEdge({
  header,
  width,
  onLive,
  onCommit,
}: {
  header: string;
  width: number | undefined;
  onLive: (width: number | null) => void;
  onCommit: (width: number) => void;
}) {
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; last: number } | null>(null);
  const cancel = useCallback(
    (el: HTMLElement) => {
      const d = drag.current;
      if (!d) return;
      drag.current = null;
      if (el.hasPointerCapture?.(d.pointerId)) el.releasePointerCapture(d.pointerId);
      onLive(null);
    },
    [onLive],
  );
  const elRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!drag.current) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && elRef.current) cancel(elRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // A focusable separator needs a value even before anything is saved, so the drawn width is read once laid out.
  const [drawn, setDrawn] = useState<number>();
  useLayoutEffect(() => {
    if (width != null) return;
    const r = elRef.current?.parentElement?.getBoundingClientRect().width;
    setDrawn(r ? Math.round(r) : undefined);
  }, [width]);

  /** A drag starts from what is drawn; the saved number is the fallback where there is no layout (tests), then the minimum. */
  const measured = (el: HTMLElement) => el.parentElement?.getBoundingClientRect().width || width || MIN_COLUMN_WIDTH;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startWidth = Math.max(MIN_COLUMN_WIDTH, Math.round(measured(e.currentTarget)));
    drag.current = { pointerId: e.pointerId, startX: e.clientX, startWidth, last: startWidth };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // No capture (the pointer is already gone, or the test browser has none): the drag still follows moves over the handle.
    }
    onLive(startWidth);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    const w = Math.max(MIN_COLUMN_WIDTH, Math.round(d.startWidth + e.clientX - d.startX));
    d.last = w;
    onLive(w);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture?.(d.pointerId)) e.currentTarget.releasePointerCapture(d.pointerId);
    onCommit(d.last);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const now = Math.max(MIN_COLUMN_WIDTH, Math.round(measured(e.currentTarget)));
    onCommit(Math.max(MIN_COLUMN_WIDTH, now + (e.key === "ArrowRight" ? KEY_STEP : -KEY_STEP)));
  };

  return (
    <div
      ref={elRef}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${header}`}
      aria-valuenow={width ?? drawn}
      aria-valuemin={MIN_COLUMN_WIDTH}
      tabIndex={0}
      title={`Drag to resize ${header}`}
      className="absolute inset-y-0 right-0 w-2 cursor-col-resize touch-none select-none rounded-sm outline-none after:absolute after:inset-y-1 after:right-0 after:w-px after:bg-hair hover:after:bg-act focus-visible:ring-2 focus-visible:ring-act focus-visible:ring-inset focus-visible:after:bg-act"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={(e) => cancel(e.currentTarget)}
      onLostPointerCapture={(e) => cancel(e.currentTarget)}
      onKeyDown={onKeyDown}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

/**
 * The "Columns" control: every column with a box to show or hide it and a handle to move it. The first column
 * is the name and stays where it is. Drag with the pointer, or focus a handle and use the arrow keys
 * (Space picks it up for the longer way).
 */
function ColumnsMenu<T>({
  columns,
  hidden,
  changed,
  onHidden,
  onMove,
  onReset,
}: {
  columns: Column<T>[];
  hidden: string[];
  changed: boolean;
  onHidden: (hidden: string[]) => void;
  /** Positions among the movable columns (the name is left out). */
  onMove: (from: number, to: number) => void;
  onReset: () => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const keys = columns.map((c) => c.key);
  const movable = keys.slice(1);
  const hiddenCount = columns.filter((c, i) => i > 0 && hidden.includes(c.key)).length;

  const move = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= movable.length || to >= movable.length) return;
    onMove(from, to);
  };
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    move(movable.indexOf(String(e.active.id)), movable.indexOf(String(e.over.id)));
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="xs" variant="ghost" className="text-mute hover:text-foreground" aria-label={hiddenCount ? `Columns, ${hiddenCount} hidden` : "Columns"}>
          <Columns3 aria-hidden />
          Columns
          {hiddenCount ? <span className="text-[10px] tabular-nums">{hiddenCount} hidden</span> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 gap-0 rounded-md p-0">
        <div className="flex items-center justify-between border-b border-hair px-3 py-1.5">
          <span className="text-[10px] font-bold tracking-[0.08em] uppercase">Columns</span>
          <button
            className="text-xs text-mute underline disabled:no-underline disabled:opacity-50"
            disabled={!changed}
            title={changed ? "Put the columns back as the screen defines them" : "Nothing has been changed for this table"}
            onClick={onReset}
          >
            Reset
          </button>
        </div>
        <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[restrictToVerticalAxis]} onDragEnd={onDragEnd}>
          <SortableContext items={movable} strategy={verticalListSortingStrategy}>
            <ul className="max-h-[60vh] overflow-y-auto py-1" aria-label="Columns">
              {columns.map((col, i) => (
                <ColumnRow
                  key={col.key}
                  col={col}
                  pinned={i === 0}
                  shown={i === 0 || !hidden.includes(col.key)}
                  onShown={(on) => onHidden(on ? hidden.filter((k) => k !== col.key) : [...hidden.filter((k) => k !== col.key), col.key])}
                  onStep={(dir) => move(i - 1, i - 1 + dir)}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
        <p className="border-t border-hair px-3 py-1.5 text-xs text-mute">Drag a handle to move a column. Drag a header's right edge to resize it.</p>
      </PopoverContent>
    </Popover>
  );
}

function ColumnRow<T>({
  col,
  pinned,
  shown,
  onShown,
  onStep,
}: {
  col: Column<T>;
  pinned: boolean;
  shown: boolean;
  onShown: (on: boolean) => void;
  onStep: (dir: -1 | 1) => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging, active } = useSortable({ id: col.key, disabled: pinned });
  const boxId = `col-${col.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("flex items-center gap-2 px-2 py-1", isDragging && "relative z-10 bg-tint")}
    >
      {pinned ? (
        <span className="size-5 shrink-0" aria-hidden />
      ) : (
        <button
          ref={setActivatorNodeRef}
          type="button"
          className="flex size-5 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-mute outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-act active:cursor-grabbing"
          aria-label={`Move ${headerText(col.header)}`}
          title={`Move ${headerText(col.header)}: drag, or use the arrow keys`}
          {...attributes}
          {...listeners}
          onKeyDown={(e) => {
            // Arrow keys alone move one step. Once Space has picked the row up, the drag library has the arrows.
            if (!active && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
              e.preventDefault();
              e.stopPropagation();
              onStep(e.key === "ArrowUp" ? -1 : 1);
              return;
            }
            listeners?.onKeyDown?.(e);
          }}
        >
          <GripVertical className="size-3.5" aria-hidden />
        </button>
      )}
      <Checkbox id={boxId} checked={shown} disabled={pinned} onCheckedChange={(v) => onShown(v === true)} />
      <label htmlFor={boxId} className={cn("flex-1 truncate", pinned ? "text-mute" : "cursor-pointer")}>
        {headerText(col.header)}
        {pinned ? <span className="ml-1 text-xs text-mute">always shown</span> : null}
      </label>
    </li>
  );
}
