import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Bot,
  Crosshair,
  Filter,
  LayoutDashboard,
  Menu,
  Plug,
  Plus,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  SearchCode,
  Sun,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useCall } from "@/lib/api";
import { useContextList, useContexts, useRunAction, type ActionDef } from "@/lib/actions";
import { useUi, type WorkContext } from "@/lib/store";
import { NAV, ALL_ITEMS, SUB_SCREENS, type NavItem } from "./nav";
import { WorkspacePaletteActions, WorkspacePaletteGroup, WorkspaceSwitcher, useSwitchTo, workspaceIdOf } from "./workspaces";
import { Inspector } from "./inspector";
import { BackForward } from "./back-forward";
import { START as START_AGENT } from "@/routes/agents/start";
import { SidebarResizeHandle } from "./sidebar-resize";
import { ActionButton, ScreenBoundary, Tag, type Tone } from "@/components/bolt/primitives";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/** One thing that needs the operator. Comes from `overview.notifications`. */
export interface Notice {
  id: string;
  /** "Session waiting", "Pull request", "Drift", "To-do", "Job failed", "Renewal"... */
  kind: string;
  title: string;
  detail?: string;
  project?: string;
  projectName?: string;
  tone?: Tone;
  /** The screen with the full record. */
  to: string;
  when?: string;
  action?: ActionDef;
}

interface Notices {
  items: Notice[];
  /** Sources left out of the answer. "still reading" means a fuller answer is seconds away. */
  notes?: { problem: string }[];
}
const partial = (data: Notices | undefined) =>
  !!data?.notes?.some((n) => n.problem === "still reading");

function useNotices() {
  return useCall<Notices>(
    "overview.notifications",
    {},
    {
      refetchInterval: (query) => (partial(query.state.data) ? 2500 : 60_000),
      // Keeps counting while the window is hidden, so a new item can be told to macOS.
      refetchIntervalInBackground: true,
      retry: false,
    },
  );
}
/** The sidebar numbers. They come from the same sources as the notices, so they are read again when those fill in. */
function useCounts() {
  const reading = partial(useNotices().data);
  const counts = useCall<Record<string, number>>(
    "overview.counts",
    {},
    { refetchInterval: reading ? 2500 : 60_000, retry: false },
  );
  const was = useRef(reading);
  const { refetch } = counts;
  useEffect(() => {
    if (was.current && !reading) void refetch();
    was.current = reading;
  }, [reading, refetch]);
  return counts;
}

/** One hit of `overview.search`. */
interface SearchHit {
  kind: string;
  title: string;
  detail: string;
  to: string;
}

/** The value, once it has stopped changing for a moment. */
function useSettled(value: string, ms = 200) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

function SidebarNav({
  collapsed,
  onNavigate,
}: {
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const closedGroups = useUi((s) => s.closedGroups);
  const openSubs = useUi((s) => s.openSubs);
  const toggleGroup = useUi((s) => s.toggleGroup);
  const toggleSub = useUi((s) => s.toggleSub);
  const counts = useCounts().data ?? {};
  const { pathname } = useLocation();

  return (
    <nav aria-label="Sections" className="flex-1 overflow-y-auto px-2 pb-3">
      {NAV.map((group) => {
        const closed = closedGroups.includes(group.name) && !collapsed;
        return (
          <div key={group.name}>
            {collapsed ? (
              <div className="mx-1 my-2 border-t border-hair" aria-hidden />
            ) : (
              <button
                className="flex w-full items-center gap-1 px-1.5 pt-3 pb-0.5 text-[10px] font-bold tracking-[0.1em] text-mute uppercase hover:text-foreground"
                aria-expanded={!closed}
                onClick={() => toggleGroup(group.name)}
              >
                {closed ? (
                  <ChevronRight className="size-3" aria-hidden />
                ) : (
                  <ChevronDown className="size-3" aria-hidden />
                )}
                {group.name}
              </button>
            )}
            {closed
              ? null
              : group.items.map((item, i) => {
                  // A sub-item belongs to the nearest item above it that is not a sub-item.
                  let parent: NavItem | undefined;
                  if (item.sub)
                    for (let j = i - 1; j >= 0; j--)
                      if (!group.items[j].sub) {
                        parent = group.items[j];
                        break;
                      }
                  const hasSubs = !item.sub && group.items[i + 1]?.sub;
                  const subsOpen = openSubs.includes(item.to);
                  if (
                    item.sub &&
                    (collapsed || !parent || !openSubs.includes(parent.to))
                  )
                    return null;
                  const Icon = item.icon;
                  const subActive =
                    hasSubs &&
                    (collapsed || !subsOpen) &&
                    group.items
                      .slice(i + 1)
                      .some(
                        (s, k) =>
                          s.sub &&
                          group.items
                            .slice(i + 1, i + 1 + k)
                            .every((x) => x.sub) &&
                          pathname.startsWith(s.to),
                      );
                  // A plain class name, not NavLink's function: the tooltip around a collapsed item can only merge text.
                  const isActive =
                    pathname === item.to || pathname.startsWith(`${item.to}/`);
                  const lit = isActive || subActive;
                  const n = item.count ? counts[item.count] : undefined;
                  const link = (
                    <Link
                      to={item.to}
                      onClick={onNavigate}
                      aria-label={collapsed ? item.label : undefined}
                      aria-current={isActive ? "page" : undefined}
                      className={cn(
                        "flex items-center gap-2 rounded-sm px-1.5 py-[3px]",
                        onNavigate && "py-1.5",
                        item.sub && "pl-7 text-[12.5px]",
                        collapsed && "justify-center px-0 py-1.5",
                        lit
                          ? "bg-act font-semibold text-act-on"
                          : "hover:bg-secondary",
                      )}
                    >
                      {item.sub ? null : (
                        <Icon
                          className="size-3.5 shrink-0 opacity-80"
                          aria-hidden
                        />
                      )}
                      {collapsed ? null : (
                        <span className="min-w-0 flex-1 truncate">
                          {item.label}
                        </span>
                      )}
                      {!collapsed && n ? (
                        <span className="text-xs opacity-70">{n}</span>
                      ) : null}
                    </Link>
                  );
                  return (
                    <div key={item.to} className="relative">
                      {collapsed ? (
                        <Tooltip>
                          <TooltipTrigger asChild>{link}</TooltipTrigger>
                          <TooltipContent side="right">
                            {item.label}
                          </TooltipContent>
                        </Tooltip>
                      ) : (
                        link
                      )}
                      {hasSubs && !collapsed ? (
                        <button
                          className={cn(
                            "absolute right-1 rounded-sm p-0.5 hover:bg-foreground/15",
                            onNavigate ? "top-1.5" : "top-1",
                            lit
                              ? "text-act-on"
                              : "text-mute hover:text-foreground",
                          )}
                          aria-label={`${subsOpen ? "Hide" : "Show"} views under ${item.label}`}
                          aria-expanded={subsOpen}
                          onClick={() => toggleSub(item.to)}
                        >
                          {subsOpen ? (
                            <ChevronDown className="size-3.5" />
                          ) : (
                            <ChevronRight className="size-3.5" />
                          )}
                        </button>
                      ) : null}
                    </div>
                  );
                })}
          </div>
        );
      })}
    </nav>
  );
}

/** How many spaces and projects the context picker lists before it asks for typing. */
const CONTEXT_ROWS = 80;

/** The folder a project sits in, with the home folder as ~: tells apart projects that share a name. */
export function parentFolder(path: string): string {
  const parent = path.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";
  return parent.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
}

/** Names that more than one project has. */
function sharedProjectNames(contexts: WorkContext[]): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const c of contexts) {
    if (c.kind !== "project") continue;
    if (seen.has(c.name)) twice.add(c.name);
    seen.add(c.name);
  }
  return twice;
}

function ContextFilter() {
  const context = useUi((s) => s.context);
  const setContext = useUi((s) => s.setContext);
  const { list: contexts, loading, ready } = useContextList();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  // A saved context whose project or space is gone is cleared, once its own list has answered
  // (a list that failed to read says nothing about what exists).
  useEffect(() => {
    if (!context) return;
    const answered = context.kind === "space" ? ready.spaces : ready.projects;
    if (!answered) return;
    const fresh = contexts.find((c) => c.kind === context.kind && c.id === context.id);
    if (fresh) {
      // Renamed, or its projects changed: keep the saved copy in step. Not a change the operator made, so not dirty.
      const same =
        fresh.name === context.name &&
        fresh.projects.length === context.projects.length &&
        fresh.projects.every((p, i) => p === context.projects[i]);
      if (!same) useUi.setState({ context: fresh });
      return;
    }
    setContext(null);
    toast.message(`The context ${context.name} no longer exists; cleared.`);
  }, [context, contexts, ready, setContext]);
  const matches = contexts.filter((c) => !q || c.name.toLowerCase().includes(q.toLowerCase()));
  const list = matches.slice(0, CONTEXT_ROWS);
  const twins = sharedProjectNames(contexts);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className={cn(
            "flex h-7 max-w-[46vw] min-w-0 items-center gap-1.5 rounded-sm border px-2 text-left",
            // With a context set, the "This context only" switch sits beside it: the name gives up the room on a phone.
            context
              ? "border-go bg-go text-go-on max-md:max-w-[26vw]"
              : "border-band-on/30 text-band-on/80 hover:border-band-on/60 max-md:max-w-[34vw]",
          )}
          aria-label={
            context ? `Context: ${context.name}. Change` : "Set a context"
          }
        >
          <Crosshair className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate font-semibold">
            {context ? context.name : "No context"}
          </span>
          {context ? (
            <span className="hidden text-xs opacity-80 sm:inline">
              {context.kind === "space" ? "space" : "project"}
            </span>
          ) : null}
          <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 gap-0 rounded-md p-0">
        <div className="border-b border-hair p-2">
          <div className="mb-1 text-xs text-mute">
            The context is where launches run and what tables show. With none
            set, MacBolt asks before it starts anything.
          </div>
          <input
            autoFocus
            className="w-full rounded-sm border border-hair bg-background px-2 py-1 outline-none focus:border-act"
            placeholder="Find a space or project"
            aria-label="Find a space or project"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="max-h-72 overflow-auto">
          {context ? (
            <button
              className="flex w-full items-center gap-2 border-b border-hair px-3 py-1.5 text-left hover:bg-tint"
              onClick={() => {
                setContext(null);
                setOpen(false);
              }}
            >
              <X className="size-3.5" aria-hidden /> Clear the context (show
              everything)
            </button>
          ) : null}
          {list.map((c) => (
            <button
              key={c.kind + c.id}
              className="flex w-full items-center justify-between gap-2 border-b border-hair px-3 py-1.5 text-left last:border-0 hover:bg-act-soft"
              onClick={() => {
                setContext(c);
                setOpen(false);
                setQ("");
              }}
            >
              <span className="flex min-w-0 items-center gap-1.5 font-semibold">
                {context?.id === c.id && context.kind === c.kind ? (
                  <Check className="size-3.5 text-go" aria-hidden />
                ) : null}
                <span className="truncate">{c.name}</span>
                {c.kind === "project" && twins.has(c.name) ? (
                  <span className="truncate text-xs font-normal text-mute">{parentFolder(c.id)}</span>
                ) : null}
              </span>
              <span className="shrink-0 text-xs text-mute">
                {c.kind === "space"
                  ? `Space · ${c.projects.length}`
                  : "Project"}
              </span>
            </button>
          ))}
          {matches.length > list.length ? (
            <div className="px-3 py-2 text-xs text-mute">
              {matches.length - list.length} more: type to find them.
            </div>
          ) : null}
          {list.length === 0 ? (
            <div className="px-3 py-2 text-mute">
              {loading
                ? "Reading your spaces and projects…"
                : q
                  ? `Nothing matches “${q}”.`
                  : "No spaces or projects found on this Mac."}
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The "This context only" switch beside the context picker, shown while a context is set. It is the same setting each
 * table's own line flips (`filterToContext`): on, tables and panels show only the context's rows.
 */
export function ContextOnlyToggle() {
  const context = useUi((s) => s.context);
  const on = useUi((s) => s.filterToContext);
  const setOn = useUi((s) => s.setFilterToContext);
  if (!context) return null;
  const label = on ? `Showing only ${context.name}. Show everything` : `Showing everything. Show only ${context.name}`;
  return (
    <button
      className={cn(
        "flex h-7 shrink-0 items-center gap-1 rounded-sm border px-2 text-xs font-semibold max-md:size-7 max-md:justify-center max-md:px-0",
        on ? "border-band-on/60 bg-band-on/15 text-band-on" : "border-band-on/30 text-band-on/70 hover:border-band-on/60",
      )}
      aria-pressed={on}
      aria-label="This context only"
      title={label}
      onClick={() => setOn(!on)}
    >
      <Filter className="size-3.5" aria-hidden />
      <span className="max-md:hidden">This context only</span>
    </button>
  );
}

/** The window is out of sight: hidden, or another app has the focus. */
const windowAway = () =>
  typeof document !== "undefined" &&
  (document.hidden || (typeof document.hasFocus === "function" && !document.hasFocus()));

/**
 * Tells macOS about each new thing that needs the operator while the window is hidden or not in front.
 * Every answer up to and including the first complete one only seeds what is known, so starting the app
 * is quiet even when a slow source fills in late. An id is forgotten once an answer with every source in
 * it no longer has it, so a session that waits again, or a snoozed notice that comes back, is news again.
 * Only in the app: the browser preview has no `notify` command and skips it.
 */
function useNativeNotices(items: Notice[], stillReading: boolean, answered: boolean, everySource: boolean) {
  const seen = useRef(new Set<string>());
  const seeded = useRef(false);
  useEffect(() => {
    if (!answered) return;
    if (!seeded.current) {
      // Seed while the answer is filling in: nothing that was already waiting is news.
      for (const n of items) seen.current.add(n.id);
      if (!stillReading) seeded.current = true;
      return;
    }
    const fresh = items.filter((n) => !seen.current.has(n.id));
    // An answer that left a source out says nothing about that source's notices, so only a whole one forgets.
    if (everySource && !stillReading) seen.current = new Set(items.map((n) => n.id));
    else for (const n of fresh) seen.current.add(n.id);
    if (!fresh.length || !windowAway() || !("__TAURI_INTERNALS__" in window)) return;
    void import("@tauri-apps/api/core").then(({ invoke }) => {
      for (const n of fresh)
        void invoke("notify", {
          title: n.title,
          body: [n.projectName, n.detail].filter(Boolean).join(" · ") || n.kind,
        }).catch(() => {});
    });
  }, [items, stillReading, answered, everySource]);
}

/** Puts a notice away: for good, or for a day. Hidden when the row has no id to name. */
function dismissActions(n: Notice): ActionDef[] {
  if (!n.id) return [];
  return [
    { label: "Dismiss", kind: "change", cmd: "overview.dismiss", args: { id: n.id }, refresh: ["overview"] },
    { label: "Snooze a day", kind: "change", cmd: "overview.dismiss", args: { id: n.id, hours: 24 }, refresh: ["overview"] },
  ];
}

function NotificationCenter() {
  const { data, isLoading, isError } = useNotices();
  const reading = isLoading || partial(data);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const navigated = useRef(false);
  const items = useMemo(() => data?.items ?? [], [data]);
  useNativeNotices(items, partial(data), !!data, !data?.notes?.length);
  const groups = useMemo(() => {
    const m = new Map<string, Notice[]>();
    for (const n of items) m.set(n.kind, [...(m.get(n.kind) ?? []), n]);
    return [...m.entries()];
  }, [items]);
  const go = (to: string) => {
    navigated.current = true;
    setOpen(false);
    navigate(to);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className="relative flex size-7 items-center justify-center rounded-sm text-band-on hover:bg-band-on/15"
          aria-label={
            items.length
              ? `${items.length} things need you`
              : reading
                ? "Checking what needs you"
                : isError
                  ? "What needs you could not be read"
                  : "Nothing needs you"
          }
        >
          <Bell className="size-4" aria-hidden />
          {items.length ? (
            <span className="absolute -top-1 -right-1 min-w-4 rounded-full bg-act px-1 text-center text-[10px] leading-4 font-bold text-act-on">
              {items.length > 99 ? "99+" : items.length}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        // Focus lands on the first row, so the arrow of attention follows the click. With no rows,
        // the library's own choice (the first button) stands. Escape closes and returns focus to the bell.
        onOpenAutoFocus={(e) => {
          const first = listRef.current?.querySelector<HTMLElement>('[role="link"]');
          if (first) {
            e.preventDefault();
            first.focus();
          }
        }}
        // After a row opened its screen, the new screen's heading keeps the focus; the bell takes it
        // back only when the popover was simply closed.
        onCloseAutoFocus={(e) => {
          if (navigated.current) {
            navigated.current = false;
            e.preventDefault();
          }
        }}
        className="w-[min(420px,94vw)] gap-0 rounded-md p-0"
      >
        <div className="flex items-center justify-between border-b-2 border-rule px-3 py-1.5">
          <div className="text-[11px] font-extrabold tracking-[0.1em] uppercase">
            Needs you
          </div>
          <button className="text-xs underline" onClick={() => go("/inbox")}>
            Open all {items.length || ""}
          </button>
        </div>
        <div ref={listRef} className="max-h-[70vh] overflow-auto" role="list" aria-label="Needs you">
          {items.length === 0 ? (
            <div className="px-3 py-2 text-mute">
              {reading
                ? "Checking what needs you…"
                : isError
                  ? "This could not be read. Open all to see why."
                  : "Nothing is waiting on you."}
            </div>
          ) : (
            groups.map(([kind, list]) => (
              <div key={kind}>
                <div className="bg-tint px-3 py-0.5 text-[10px] font-bold tracking-[0.08em] text-mute uppercase">
                  {kind} · {list.length}
                </div>
                {list.slice(0, 6).map((n) => (
                  <div key={n.id} role="listitem" className="border-b border-hair">
                    <div
                      role="link"
                      tabIndex={0}
                      aria-label={n.title}
                      className="flex cursor-pointer items-center gap-2 px-3 pt-1.5 hover:bg-act-soft focus-visible:bg-act-soft focus-visible:outline-none"
                      onClick={() => go(n.to)}
                      onKeyDown={(e) => {
                        // Only the row itself: Enter on a button inside it is that button's.
                        if (e.key === "Enter" && e.target === e.currentTarget) go(n.to);
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold">{n.title}</div>
                        <div className="truncate text-xs text-mute">
                          {[n.projectName, n.detail].filter(Boolean).join(" · ")}
                        </div>
                      </div>
                      {n.action ? (
                        <ActionButton action={n.action} />
                      ) : n.tone ? (
                        <Tag tone={n.tone}>{kind}</Tag>
                      ) : null}
                    </div>
                    {dismissActions(n).length ? (
                      <div className="flex justify-end gap-1 px-3 pb-1.5">
                        {dismissActions(n).map((a) => (
                          <ActionButton key={a.label} action={a} />
                        ))}
                      </div>
                    ) : (
                      <div className="pb-1.5" />
                    )}
                  </div>
                ))}
                {list.length > 6 ? (
                  <div className="px-3 py-1 text-xs text-mute">
                    and {list.length - 6} more in “Open all”
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const plainText = (s: string) =>
  s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "");

/** The starters MacBolt ships, by id. `views.list` names them only while nothing is saved; the palette lists them always. */
export const STARTER_VIEWS: { id: string; name: string }[] = [
  { id: "default-agents", name: "Agents at a glance" },
  { id: "default-costs", name: "Costs" },
  { id: "default-drift", name: "Drift and health" },
  { id: "default-running", name: "Running" },
];

/** The saved views, then the starters the answer does not already hold. Each opens `/views/<id>`. */
export function paletteViews(listed: { id: string; name: string }[] | undefined): { id: string; name: string; starter: boolean }[] {
  const answered = (listed ?? []).filter((v) => typeof v.id === "string" && typeof v.name === "string");
  const starterIds = new Set(STARTER_VIEWS.map((v) => v.id));
  return [
    ...answered.filter((v) => !starterIds.has(v.id)).map((v) => ({ id: v.id, name: v.name, starter: false })),
    ...STARTER_VIEWS.map((v) => ({ ...v, name: answered.find((x) => x.id === v.id)?.name ?? v.name, starter: true })),
  ];
}

/** The palette's "Views" group: every saved view and starter, each opening its page. */
function PaletteViews({ open, onPick }: { open: boolean; onPick: (to: string) => void }) {
  const q = useCall<{ views: { id: string; name: string }[] }>("views.list", {}, { enabled: open, staleTime: 30_000, retry: false });
  const views = paletteViews(q.data?.views);
  return (
    <CommandGroup heading="Views">
      {views.map((v) => (
        <CommandItem key={v.id} value={`${v.name}\nview ${v.id}`} onSelect={() => onPick(`/views/${encodeURIComponent(v.id)}`)}>
          <LayoutDashboard className="size-3.5" aria-hidden /> {v.name}
          {v.starter ? <span className="ml-auto text-xs text-mute">starter</span> : null}
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

/**
 * Finds by the words that are shown. A value is "words", then a line break, then what makes it unique
 * (a folder path), which must not match: every worktree of a project has the project's name in its path.
 */
export function paletteScore(value: string, search: string): number {
  const words = value.split("\n")[0];
  const [v, q] = [plainText(words), plainText(search).trim()];
  if (!q || words.toLowerCase().includes(search.trim().toLowerCase()))
    return v.startsWith(q) ? 1 : 0.8;
  return q.split(/\s+/).every((w) => v.includes(w))
    ? v.startsWith(q)
      ? 1
      : 0.6
    : 0;
}

export function Palette({
  open,
  setOpen,
  onInspect,
}: {
  open: boolean;
  setOpen: (o: boolean) => void;
  /** Opens the Inspector. Without it the palette offers no "Open the Inspector". */
  onInspect?: () => void;
}) {
  const navigate = useNavigate();
  const run = useRunAction();
  const switchTo = useSwitchTo();
  const themeChoice = useUi((s) => s.themeChoice);
  const setThemeChoice = useUi((s) => s.setThemeChoice);
  const nextTheme = themeChoice === "light" ? "dark" : themeChoice === "dark" ? "system" : "light";
  const nextThemeLabel = { light: "Use the light look", dark: "Use the dark look", system: "Match the Mac" }[nextTheme];
  const contexts = useContexts();
  const setContext = useUi((s) => s.setContext);
  const [typed, setTyped] = useState("");
  const query = typed.trim();
  const q = useSettled(query);
  const search = useCall<{ results: SearchHit[]; total: number }>(
    "overview.search",
    { q },
    {
      enabled: open && q.length >= 2,
      placeholderData: keepPreviousData,
      staleTime: 30_000,
      retry: false,
    },
  );
  const hits =
    query.length >= 2 && q.length >= 2 ? (search.data?.results ?? []) : [];
  const searching = query.length >= 2 && (q !== query || search.isFetching);
  const total = search.data?.total ?? 0;
  const twins = useMemo(() => sharedProjectNames(contexts), [contexts]);
  useEffect(() => {
    if (!open) setTyped("");
  }, [open]);
  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };
  /** A nav action from the palette goes through the same runner as a button on a screen. */
  const goAction = (action: ActionDef) => {
    setOpen(false);
    void run(action);
  };
  /** A search hit. A workspace is not a screen: picking it switches to it, as the "Switch workspace" group does. */
  const pick = (h: SearchHit) => {
    const id = h.kind === "Workspace" ? workspaceIdOf(h.to) : undefined;
    if (!id) return go(h.to);
    setOpen(false);
    if (!switchTo(id)) toast.message(`The workspace ${h.title} is no longer saved.`);
  };
  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title="Find"
      description="Go to a screen, open a project, switch the workspace or set the context"
    >
      <Command filter={paletteScore}>
        <CommandInput
          placeholder="Find anything: a screen, project, session, pull request, to-do"
          value={typed}
          onValueChange={setTyped}
        />
        <CommandList>
          <CommandEmpty>
            {searching
              ? "Searching…"
              : search.isError
                ? "The search did not work. Screens and projects can still be found."
                : "Nothing matches."}
          </CommandEmpty>
          <CommandGroup heading="Screens">
            {ALL_ITEMS.map((i) => (
              <CommandItem
                key={i.to}
                value={`${i.label}\nscreen`}
                onSelect={() => go(i.to)}
              >
                <i.icon className="size-3.5" aria-hidden /> {i.label}
              </CommandItem>
            ))}
            {SUB_SCREENS.map((i) => (
              <CommandItem
                key={i.to}
                value={`${i.label}\nscreen ${i.to}`}
                onSelect={() => go(i.to)}
              >
                <i.icon className="size-3.5" aria-hidden /> {i.label}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading="Open a project">
            {contexts
              .filter((c) => c.kind === "project")
              .map((c) => (
                <CommandItem
                  key={c.id}
                  value={`${c.name}\nproject ${c.id}`}
                  onSelect={() => go(`/projects/${encodeURIComponent(c.id)}`)}
                >
                  {c.name}
                  {twins.has(c.name) ? (
                    <span className="ml-auto truncate text-xs text-mute">{parentFolder(c.id)}</span>
                  ) : null}
                </CommandItem>
              ))}
          </CommandGroup>
          {hits.length ? (
            <CommandGroup
              heading={searching ? "Results · searching" : "Results"}
            >
              {hits.map((h, i) => (
                // The core already matched these, often on text that is not shown, so the typed text is part of
                // the value: the palette's own filter must not hide them.
                <CommandItem
                  key={h.to + i}
                  value={`${query}\n${i} ${h.to}`}
                  onSelect={() => pick(h)}
                >
                  <span className="w-14 shrink-0 text-xs text-mute sm:w-24">
                    {h.kind}
                  </span>
                  <span className="min-w-0 truncate">{h.title}</span>
                  <span className="ml-auto w-1/4 shrink-0 sm:w-2/5 truncate text-xs text-mute">
                    {h.detail}
                  </span>
                </CommandItem>
              ))}
              {!searching && total > hits.length ? (
                <div className="px-2 py-1.5 text-xs text-mute" data-testid="search-more">
                  Showing {hits.length} of {total}. Type more to narrow it.
                </div>
              ) : null}
            </CommandGroup>
          ) : null}
          <PaletteViews open={open} onPick={go} />
          <WorkspacePaletteGroup onPicked={() => setOpen(false)} />
          <CommandGroup heading="Actions">
            <WorkspacePaletteActions onPicked={() => setOpen(false)} />
            <CommandItem value={"Start an agent\naction agents start"} onSelect={() => goAction(START_AGENT)}>
              <Bot className="size-3.5" aria-hidden /> Start an agent
            </CommandItem>
            <CommandItem
              value={"New view\naction view"}
              onSelect={() => goAction({ label: "New view", kind: "nav", to: "/views/new" })}
            >
              <Plus className="size-3.5" aria-hidden /> New view
            </CommandItem>
            {onInspect ? (
              <CommandItem
                value={"Open the Inspector\naction inspect"}
                onSelect={() => {
                  setOpen(false);
                  onInspect();
                }}
              >
                <SearchCode className="size-3.5" aria-hidden /> Open the Inspector
                <kbd className="ml-auto font-mono text-[11px] text-mute">⌘I</kbd>
              </CommandItem>
            ) : null}
            <CommandItem
              value={`Toggle theme: ${nextThemeLabel}\naction theme`}
              onSelect={() => {
                setOpen(false);
                setThemeChoice(nextTheme);
              }}
            >
              <Sun className="size-3.5" aria-hidden /> Toggle theme
              <span className="ml-auto text-xs text-mute">{nextThemeLabel}</span>
            </CommandItem>
            <CommandItem
              value={"Install the hook\naction agents hooks"}
              onSelect={() => goAction({ label: "Install the hook", kind: "nav", to: "/agents?view=hooks" })}
            >
              <Plug className="size-3.5" aria-hidden /> Install the hook
              <span className="ml-auto text-xs text-mute">Agents: Hooks</span>
            </CommandItem>
          </CommandGroup>
          <CommandGroup heading="Set the context">
            {contexts.map((c) => (
              <CommandItem
                key={c.kind + c.id}
                value={`${c.name}\ncontext ${c.kind} ${c.id}`}
                onSelect={() => {
                  setContext(c);
                  setOpen(false);
                }}
              >
                <Crosshair className="size-3.5" aria-hidden /> {c.name}
                {c.kind === "project" && twins.has(c.name) ? (
                  <span className="truncate text-xs text-mute">{parentFolder(c.id)}</span>
                ) : null}
                <span className="ml-auto text-xs text-mute">{c.kind}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}

/** The window: header band, collapsible sidebar, and the current screen. */
export function Shell() {
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const sidebarWidth = useUi((s) => s.sidebarWidth);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const themeChoice = useUi((s) => s.themeChoice);
  const setThemeChoice = useUi((s) => s.setThemeChoice);
  const [palette, setPalette] = useState(false);
  const [inspector, setInspector] = useState(false);
  const [drawer, setDrawer] = useState(false);
  // A panel's "Inspect this panel" opens the Inspector on that panel's calls.
  const inspectRequest = useUi((s) => s.inspect);
  useEffect(() => {
    if (inspectRequest) setInspector(true);
  }, [inspectRequest]);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // The button cycles light → dark → match the Mac, and names the next one.
  const nextTheme = themeChoice === "light" ? "dark" : themeChoice === "dark" ? "system" : "light";
  const nextThemeLabel = { light: "Use the light look", dark: "Use the dark look", system: "Match the Mac" }[nextTheme];
  const ThemeIcon = themeChoice === "light" ? Sun : themeChoice === "dark" ? Moon : Monitor;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((o) => !o);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        toggleSidebar();
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "i"
      ) {
        e.preventDefault();
        setInspector((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center gap-2 bg-band pr-3 pl-[84px] text-band-on max-md:gap-1 max-md:pl-2 max-md:pr-2"
      >
        <button
          className="flex size-7 items-center justify-center rounded-sm hover:bg-band-on/15 md:hidden"
          aria-label="Open the menu"
          onClick={() => setDrawer(true)}
        >
          <Menu className="size-4" aria-hidden />
        </button>
        <button
          className="shrink-0 rounded-sm"
          aria-label="MacBolt: go to Today"
          onClick={() => navigate("/today")}
        >
          <img src="/icon.png" alt="" className="size-6" />
        </button>
        <button
          className="hidden size-7 items-center justify-center rounded-sm hover:bg-band-on/15 md:flex"
          aria-label={collapsed ? "Show the sidebar" : "Hide the sidebar"}
          onClick={toggleSidebar}
        >
          {collapsed ? (
            <PanelLeftOpen className="size-4" aria-hidden />
          ) : (
            <PanelLeftClose className="size-4" aria-hidden />
          )}
        </button>
        <BackForward />
        <ContextFilter />
        <ContextOnlyToggle />
        <WorkspaceSwitcher />
        <div className="flex-1" data-tauri-drag-region />
        <button
          className="flex h-7 items-center gap-2 rounded-sm border border-band-on/30 px-2 text-band-on/80 hover:border-band-on/60 md:w-72"
          onClick={() => setPalette(true)}
          aria-label="Find anything"
        >
          <Search className="size-3.5" aria-hidden />
          <span className="hidden min-w-0 flex-1 truncate text-left md:inline">
            Find anything
          </span>
          <kbd className="hidden font-mono text-[11px] opacity-70 md:inline">
            ⌘K
          </kbd>
        </button>
        <button
          className="flex size-7 items-center justify-center rounded-sm hover:bg-band-on/15"
          aria-label="Inspect this screen"
          aria-pressed={inspector}
          title="Inspect this screen (⌘I)"
          onClick={() => setInspector((o) => !o)}
        >
          <SearchCode className="size-4" aria-hidden />
        </button>
        <button
          className="flex size-7 items-center justify-center rounded-sm hover:bg-band-on/15"
          aria-label={nextThemeLabel}
          title={nextThemeLabel}
          onClick={() => setThemeChoice(nextTheme)}
        >
          <ThemeIcon className="size-4" aria-hidden />
        </button>
        <NotificationCenter />
      </header>
      <div className="flex min-h-0 flex-1">
        <aside
          className={cn(
            "relative hidden shrink-0 flex-col border-r-2 border-rule bg-tint transition-[width] duration-150 ease-out md:flex",
            collapsed && "w-11",
          )}
          style={collapsed ? undefined : { width: sidebarWidth }}
        >
          <SidebarNav collapsed={collapsed} />
          {collapsed ? null : <SidebarResizeHandle />}
        </aside>
        <main className="min-w-0 flex-1">
          {/* Moving to another screen clears a caught fault. */}
          <ScreenBoundary resetKey={pathname}>
            <Outlet />
          </ScreenBoundary>
        </main>
      </div>
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent
          side="left"
          className="flex w-64 flex-col bg-tint p-0 pt-10"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <SheetTitle className="sr-only">Sections</SheetTitle>
          <SidebarNav collapsed={false} onNavigate={() => setDrawer(false)} />
        </SheetContent>
      </Sheet>
      <Palette open={palette} setOpen={setPalette} onInspect={() => setInspector(true)} />
      <Inspector open={inspector} setOpen={setInspector} />
    </div>
  );
}
