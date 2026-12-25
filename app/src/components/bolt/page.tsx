import { useEffect, useRef, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { cn } from "@/lib/utils";
import { Actions, Go } from "./primitives";
import { Source } from "./source";
import { ResizableGroup, ResizableHandle, ResizablePanel, useMediaQuery } from "./resizable";
import type { ActionDef } from "@/lib/actions";

export interface TabDef {
  /** A path, or a path with a query ("/projects?state=all") for views that differ only by a filter. */
  to: string;
  label: string;
  count?: number;
}

/** The tab for an address: the one whose query matches, else the one on the same path without a query. */
export function activeTab(tabs: TabDef[], pathname: string, search: string): TabDef | undefined {
  const here = new URLSearchParams(search);
  const plain = (path: string) => {
    try {
      return decodeURI(path);
    } catch {
      return path;
    }
  };
  const same = tabs.map((t) => ({ t, url: new URL(t.to, "http://macbolt") })).filter(({ url }) => plain(url.pathname) === plain(pathname));
  const byQuery = same.find(({ url }) => url.search && [...url.searchParams].every(([k, v]) => here.get(k) === v));
  return (byQuery ?? same.find(({ url }) => !url.search))?.t;
}

/** The last route whose heading took focus, so a screen that mounts twice on one route focuses once. */
let lastFocusedPath: string | null = null;

/** Test helper: forgets which route last took focus. */
export function resetPageFocusForTests() {
  lastFocusedPath = null;
}

/** A screen: title, one line saying what it is for, optional tabs and actions, then the content. */
export function Page({
  title,
  sub,
  tabs,
  actions,
  crumbs,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  tabs?: TabDef[];
  actions?: ActionDef[];
  /** For detail screens: the way back. */
  crumbs?: { to: string; label: string }[];
  children: ReactNode;
}) {
  const { pathname, search } = useLocation();
  const active = tabs?.length ? activeTab(tabs, pathname, search) : undefined;
  const h1 = useRef<HTMLHeadingElement>(null);
  // The window's title names the screen. Read from the heading, since the title can be made of parts.
  useEffect(() => {
    const text = h1.current?.textContent?.trim();
    if (text) document.title = `${text} · MacBolt 2`;
  });
  // On a new route the heading takes focus, so a screen reader announces the screen. A filter that only
  // changes the query, or a title that fills in with data, leaves the focus where it is.
  useEffect(() => {
    if (lastFocusedPath === pathname) return;
    lastFocusedPath = pathname;
    h1.current?.focus({ preventScroll: true });
  }, [pathname]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-b-2 border-rule">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-2.5 pb-2 max-md:gap-y-0.5">
          {crumbs?.length ? (
              <nav aria-label="Breadcrumb" className="basis-full sm:-mb-1 text-xs text-mute">
                {crumbs.map((c) => (
                  <span key={c.to}>
                    <Go to={c.to}>{c.label}</Go>
                    <span className="mx-1" aria-hidden>
                      /
                    </span>
                  </span>
                ))}
              </nav>
            ) : null}
          <h1 ref={h1} tabIndex={-1} className="min-w-0 text-[17px] leading-tight font-extrabold text-balance break-words outline-none max-md:flex-1">
            {title}
          </h1>
          {sub ? <p className="min-w-0 flex-1 basis-64 text-mute max-md:order-last max-md:line-clamp-2 max-md:basis-full">{sub}</p> : <div className="flex-1 max-md:hidden" />}
          {/* On a phone two or more buttons get their own line, so they cannot squeeze the title. */}
          {actions?.length ? <span className={cn("[&>span]:flex-wrap", actions.length > 1 && "max-md:order-last max-md:basis-full")}><Actions actions={actions} /></span> : null}
        </div>
        {tabs?.length ? (
          <nav className="flex gap-0 overflow-x-auto px-4" aria-label="Views">
            {tabs.map((t) => (
              <Link
                key={t.to}
                to={t.to}
                aria-current={t === active ? "page" : undefined}
                className={cn(
                  "rounded-t-sm px-3 py-1 font-semibold whitespace-nowrap",
                  t === active ? "bg-rule text-background" : "text-mute hover:bg-tint hover:text-foreground",
                )}
              >
                {t.label}
                {t.count != null ? <span className="ml-1.5 font-normal opacity-70">{t.count}</span> : null}
              </Link>
            ))}
          </nav>
        ) : null}
      </header>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </div>
  );
}

/** A ruled block inside a page: small caps title, a note on the right, then a table or content. */
export function Section({
  title,
  note,
  actions,
  children,
  className,
}: {
  title: string;
  note?: ReactNode;
  actions?: ActionDef[];
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("min-w-0", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 border-b-2 border-rule px-4 pt-4 pb-1">
        <h2 className="text-[11px] font-extrabold tracking-[0.1em] uppercase">{title}</h2>
        <div className="flex min-w-0 items-center gap-2 text-xs text-mute">
          {note}
          {actions?.length ? <Actions actions={actions} /> : null}
        </div>
      </div>
      {children}
    </section>
  );
}

/**
 * Main content with a narrower column beside it. From 1280px the rule between them drags, and the
 * sizes are saved in the store under `id` (the screen's path when not given), so a workspace keeps
 * them. Under 1280px the side column drops below the main one, as before.
 */
/** The side column's 30% default, as the group goes back to it when a workspace holds nothing for this screen. */
const SPLIT_DEFAULT = { "split-main": 70, "split-side": 30 };

export function Split({ main, side, id }: { main: ReactNode; side: ReactNode; id?: string }) {
  const { pathname } = useLocation();
  const wide = useMediaQuery("(min-width: 1280px)");
  if (!wide) {
    return (
      <div className="grid min-h-full grid-cols-1">
        <div className="min-w-0">{main}</div>
        <div className="min-w-0 border-t-2 border-rule">{side}</div>
      </div>
    );
  }
  return (
    <ResizableGroup id={id ?? pathname} orientation="horizontal" className="min-h-full" resetLayout={SPLIT_DEFAULT}>
      <ResizablePanel id="split-main" minSize="360px">
        {main}
      </ResizablePanel>
      <ResizableHandle label="Resize the side column" />
      <ResizablePanel id="split-side" defaultSize="30%" minSize="340px">
        {side}
      </ResizablePanel>
    </ResizableGroup>
  );
}

export interface FieldRow {
  /** Only needed when two rows have the same field name. */
  key?: string;
  field: string;
  value: ReactNode;
  /** Where the value comes from: a file path or a command. */
  source?: ReactNode;
  action?: ActionDef;
}

/**
 * Field, value, where it comes from, and the action that changes it. The detail-screen staple.
 * With room to spare every table has the same four columns, so they line up from one section to the next.
 */
export function FieldTable({ rows }: { rows: FieldRow[] }) {
  const hasSource = rows.some((r) => r.source);
  const hasAction = rows.some((r) => r.action);
  return (
    <div className="@container overflow-x-auto">
      <table className="w-full border-collapse @max-2xl:block @3xl:table-fixed">
        <colgroup className="hidden @3xl:table-column-group">
          <col className="w-48" />
          <col />
          <col className="w-[32%]" />
          <col className="w-52" />
        </colgroup>
        <tbody className="@max-2xl:block">
          {rows.map((r) => (
            <tr
              key={r.key ?? r.field}
              // In a narrow column or on a phone the source goes under the value instead of squeezing it.
              className="border-b border-hair @max-2xl:grid @max-2xl:grid-cols-[8.5rem_minmax(0,1fr)_auto] @max-2xl:py-0.5"
            >
              <th scope="row" className="w-44 px-4 py-1 text-left align-top font-normal whitespace-nowrap text-mute @max-2xl:w-auto @max-2xl:pr-2 @max-2xl:break-words @max-2xl:whitespace-normal @3xl:whitespace-normal">
                {r.field}
              </th>
              <td className="px-2 py-1 align-top font-semibold break-words @max-2xl:min-w-0">{r.value}</td>
              <td className={cn("px-2 py-1 align-top font-mono text-xs whitespace-nowrap text-mute @max-2xl:col-span-2 @max-2xl:col-start-2 @max-2xl:row-start-2 @max-2xl:pt-0 @max-2xl:break-all @max-2xl:whitespace-normal @max-2xl:empty:hidden @3xl:break-all @3xl:whitespace-normal", !hasSource && "hidden @3xl:table-cell")}>{typeof r.source === "string" ? <Source value={r.source} /> : r.source}</td>
              <td className={cn("px-4 py-1 text-right align-top whitespace-nowrap @max-2xl:col-start-3 @max-2xl:row-start-1", !hasAction && "hidden @3xl:table-cell")}>{r.action ? <Actions actions={[r.action]} /> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
