import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowDown, ArrowUp, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { inContext, useUi } from "@/lib/store";
import { Empty, type Tone } from "./primitives";
import type { ActionDef } from "@/lib/actions";
import { Button } from "@/components/ui/button";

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

/**
 * The ruled table used on every list screen: short headers, one value per cell, sideways scrolling with
 * the first column pinned, sorting, search, and a click on a row opens its detail screen.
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
}) {
  const navigate = useNavigate();
  const context = useUi((s) => s.context);
  const filterToContext = useUi((s) => s.filterToContext);
  const setFilterToContext = useUi((s) => s.setFilterToContext);
  const [sorting, setSorting] = useState<{ id: string; desc: boolean }[]>(
    initialSort ? [{ id: initialSort.key, desc: !!initialSort.desc }] : [],
  );
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);

  const scoped = useMemo(
    () => (projectOf ? rows.filter((r) => inContext(projectOf(r), context, filterToContext)) : rows),
    [rows, projectOf, context, filterToContext],
  );
  const hiddenByContext = rows.length - scoped.length;
  const columns = useMemo(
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
    const col = s ? columns.find((c) => c.key === s.id) : undefined;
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
  }, [filtered, sorting, columns]);
  const visible = all.slice(0, shown);
  const showSearch = searchable ?? rows.length > 12;

  return (
    <div className="min-w-0">
      {showSearch || hiddenByContext > 0 ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-hair px-4 py-1">
          {showSearch ? (
            <label className="flex items-center gap-1.5 text-mute">
              <Search className="size-3.5" aria-hidden />
              <input
                className="w-52 bg-transparent py-0.5 text-foreground outline-none placeholder:text-mute"
                placeholder={`Filter ${scoped.length} rows`}
                aria-label="Filter rows"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setShown(PAGE);
                }}
              />
            </label>
          ) : null}
          {query ? <span className="text-xs text-mute">{filtered.length} match</span> : null}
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
          <table className="w-max min-w-full border-collapse">
            <thead>
              <tr>
                {columns.map((col, i) => {
                  const sorted = sorting[0]?.id === col.key ? (sorting[0].desc ? "desc" : "asc") : false;
                  const canSort = !col.plain && !!col.value;
                  return (
                    <th
                      key={col.key}
                      scope="col"
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      className={cn(
                        "border-b border-rule bg-tint px-2.5 py-1 text-left text-[10px] font-bold tracking-[0.08em] whitespace-nowrap uppercase",
                        i === 0 && "sticky left-0 z-10 pl-4",
                        col.align === "right" && "text-right",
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
                      ) : (
                        col.header
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const t = tone?.(row) ?? "none";
                const to = rowTo?.(row);
                const clickable = !!onRowClick || !!to;
                const go = () => {
                  if (onRowClick) onRowClick(row);
                  else if (to) navigate(to);
                };
                return (
                  <tr
                    key={rowKey(row)}
                    tabIndex={clickable ? 0 : undefined}
                    onClick={clickable ? go : undefined}
                    onKeyDown={clickable ? (e) => e.key === "Enter" && e.target === e.currentTarget && go() : undefined}
                    className={cn("group border-b border-hair", ROW_TONE[t], clickable && "cursor-pointer hover:bg-act-soft")}
                  >
                    {columns.map((col, i) => {
                      const v = col.value?.(row);
                      const drawn = col.cell ? col.cell(row) : v == null || v === "" ? <span className="text-mute/60">–</span> : String(v);
                      return (
                        <td
                          key={col.key}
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
