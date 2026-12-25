import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Bell, Check, ChevronDown, ChevronRight, Crosshair, Menu, Moon, PanelLeftClose, PanelLeftOpen, Search, Sun, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCall } from "@/lib/api";
import { useContextList, useContexts, type ActionDef } from "@/lib/actions";
import { useUi } from "@/lib/store";
import { NAV, ALL_ITEMS, type NavItem } from "./nav";
import { ActionButton, Tag, type Tone } from "@/components/bolt/primitives";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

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
const partial = (data: Notices | undefined) => !!data?.notes?.some((n) => n.problem === "still reading");

function useNotices() {
  return useCall<Notices>("overview.notifications", {}, { refetchInterval: (query) => (partial(query.state.data) ? 2500 : 60_000), retry: false });
}
/** The sidebar numbers. They come from the same sources as the notices, so they are read again when those fill in. */
function useCounts() {
  const reading = partial(useNotices().data);
  const counts = useCall<Record<string, number>>("overview.counts", {}, { refetchInterval: reading ? 2500 : 60_000, retry: false });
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

function SidebarNav({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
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
                {closed ? <ChevronRight className="size-3" aria-hidden /> : <ChevronDown className="size-3" aria-hidden />}
                {group.name}
              </button>
            )}
            {closed
              ? null
              : group.items.map((item, i) => {
                  // A sub-item belongs to the nearest item above it that is not a sub-item.
                  let parent: NavItem | undefined;
                  if (item.sub) for (let j = i - 1; j >= 0; j--) if (!group.items[j].sub) { parent = group.items[j]; break; }
                  const hasSubs = !item.sub && group.items[i + 1]?.sub;
                  const subsOpen = openSubs.includes(item.to);
                  if (item.sub && (collapsed || !parent || !openSubs.includes(parent.to))) return null;
                  const Icon = item.icon;
                  const subActive =
                    hasSubs && (collapsed || !subsOpen) && group.items.slice(i + 1).some((s, k) => s.sub && group.items.slice(i + 1, i + 1 + k).every((x) => x.sub) && pathname.startsWith(s.to));
                  // A plain class name, not NavLink's function: the tooltip around a collapsed item can only merge text.
                  const isActive = pathname === item.to || pathname.startsWith(`${item.to}/`);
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
                        lit ? "bg-act font-semibold text-act-on" : "hover:bg-secondary",
                      )}
                    >
                      {item.sub ? null : <Icon className="size-3.5 shrink-0 opacity-80" aria-hidden />}
                      {collapsed ? null : <span className="min-w-0 flex-1 truncate">{item.label}</span>}
                      {!collapsed && n ? <span className="text-xs opacity-70">{n}</span> : null}
                    </Link>
                  );
                  return (
                    <div key={item.to} className="relative">
                      {collapsed ? (
                        <Tooltip>
                          <TooltipTrigger asChild>{link}</TooltipTrigger>
                          <TooltipContent side="right">{item.label}</TooltipContent>
                        </Tooltip>
                      ) : (
                        link
                      )}
                      {hasSubs && !collapsed ? (
                        <button
                          className={cn("absolute right-1 rounded-sm p-0.5 hover:bg-foreground/15", onNavigate ? "top-1.5" : "top-1", lit ? "text-act-on" : "text-mute hover:text-foreground")}
                          aria-label={`${subsOpen ? "Hide" : "Show"} views under ${item.label}`}
                          aria-expanded={subsOpen}
                          onClick={() => toggleSub(item.to)}
                        >
                          {subsOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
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

function ContextFilter() {
  const context = useUi((s) => s.context);
  const setContext = useUi((s) => s.setContext);
  const { list: contexts, loading } = useContextList();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = contexts.filter((c) => !q || c.name.toLowerCase().includes(q.toLowerCase())).slice(0, 80);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className={cn(
            "flex h-7 max-w-[46vw] min-w-0 items-center gap-1.5 rounded-sm border px-2 text-left",
            context ? "border-go bg-go text-go-on" : "border-band-on/30 text-band-on/80 hover:border-band-on/60",
          )}
          aria-label={context ? `Context: ${context.name}. Change` : "Set a context"}
        >
          <Crosshair className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate font-semibold">{context ? context.name : "No context"}</span>
          {context ? <span className="hidden text-xs opacity-80 sm:inline">{context.kind === "space" ? "space" : "project"}</span> : null}
          <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 gap-0 rounded-md p-0">
        <div className="border-b border-hair p-2">
          <div className="mb-1 text-xs text-mute">
            The context is where launches run and what tables show. With none set, MacBolt asks before it starts anything.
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
              <X className="size-3.5" aria-hidden /> Clear the context (show everything)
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
                {context?.id === c.id && context.kind === c.kind ? <Check className="size-3.5 text-go" aria-hidden /> : null}
                <span className="truncate">{c.name}</span>
              </span>
              <span className="shrink-0 text-xs text-mute">{c.kind === "space" ? `Space · ${c.projects.length}` : "Project"}</span>
            </button>
          ))}
          {list.length === 0 ? <div className="px-3 py-2 text-mute">{loading ? "Reading your spaces and projects…" : q ? `Nothing matches “${q}”.` : "No spaces or projects found on this Mac."}</div> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function NotificationCenter() {
  const { data, isLoading, isError } = useNotices();
  const reading = isLoading || partial(data);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const items = data?.items ?? [];
  const groups = useMemo(() => {
    const m = new Map<string, Notice[]>();
    for (const n of items) m.set(n.kind, [...(m.get(n.kind) ?? []), n]);
    return [...m.entries()];
  }, [items]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className="relative flex size-7 items-center justify-center rounded-sm text-band-on hover:bg-band-on/15"
          aria-label={items.length ? `${items.length} things need you` : reading ? "Checking what needs you" : isError ? "What needs you could not be read" : "Nothing needs you"}
        >
          <Bell className="size-4" aria-hidden />
          {items.length ? (
            <span className="absolute -top-1 -right-1 min-w-4 rounded-full bg-act px-1 text-center text-[10px] leading-4 font-bold text-act-on">
              {items.length > 99 ? "99+" : items.length}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" onOpenAutoFocus={(e) => e.preventDefault()} className="w-[min(420px,94vw)] gap-0 rounded-md p-0">
        <div className="flex items-center justify-between border-b-2 border-rule px-3 py-1.5">
          <div className="text-[11px] font-extrabold tracking-[0.1em] uppercase">Needs you</div>
          <button
            className="text-xs underline"
            onClick={() => {
              setOpen(false);
              navigate("/inbox");
            }}
          >
            Open all {items.length || ""}
          </button>
        </div>
        <div className="max-h-[70vh] overflow-auto">
          {items.length === 0 ? (
            <div className="px-3 py-2 text-mute">{reading ? "Checking what needs you…" : isError ? "This could not be read. Open all to see why." : "Nothing is waiting on you."}</div>
          ) : (
            groups.map(([kind, list]) => (
              <div key={kind}>
                <div className="bg-tint px-3 py-0.5 text-[10px] font-bold tracking-[0.08em] text-mute uppercase">
                  {kind} · {list.length}
                </div>
                {list.slice(0, 6).map((n) => (
                  <div
                    key={n.id}
                    role="link"
                    tabIndex={0}
                    className="flex cursor-pointer items-center gap-2 border-b border-hair px-3 py-1.5 hover:bg-act-soft"
                    onClick={() => {
                      setOpen(false);
                      navigate(n.to);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        setOpen(false);
                        navigate(n.to);
                      }
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold">{n.title}</div>
                      <div className="truncate text-xs text-mute">{[n.projectName, n.detail].filter(Boolean).join(" · ")}</div>
                    </div>
                    {n.action ? <ActionButton action={n.action} /> : n.tone ? <Tag tone={n.tone}>{kind}</Tag> : null}
                  </div>
                ))}
                {list.length > 6 ? <div className="px-3 py-1 text-xs text-mute">and {list.length - 6} more in “Open all”</div> : null}
              </div>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const plainText = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "");
/**
 * Finds by the words that are shown. A value is "words", then a line break, then what makes it unique
 * (a folder path), which must not match: every worktree of a project has the project's name in its path.
 */
export function paletteScore(value: string, search: string): number {
  const words = value.split("\n")[0];
  const [v, q] = [plainText(words), plainText(search).trim()];
  if (!q || words.toLowerCase().includes(search.trim().toLowerCase())) return v.startsWith(q) ? 1 : 0.8;
  return q.split(/\s+/).every((w) => v.includes(w)) ? (v.startsWith(q) ? 1 : 0.6) : 0;
}

export function Palette({ open, setOpen }: { open: boolean; setOpen: (o: boolean) => void }) {
  const navigate = useNavigate();
  const contexts = useContexts();
  const setContext = useUi((s) => s.setContext);
  const [typed, setTyped] = useState("");
  const query = typed.trim();
  const q = useSettled(query);
  const search = useCall<{ results: SearchHit[]; total: number }>("overview.search", { q }, { enabled: open && q.length >= 2, placeholderData: keepPreviousData, staleTime: 30_000, retry: false });
  const hits = query.length >= 2 && q.length >= 2 ? (search.data?.results ?? []) : [];
  const searching = query.length >= 2 && (q !== query || search.isFetching);
  useEffect(() => {
    if (!open) setTyped("");
  }, [open]);
  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };
  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Find" description="Go to a screen, open a project or set the context">
      <Command filter={paletteScore}>
        <CommandInput placeholder="Find anything: a screen, project, session, pull request, to-do" value={typed} onValueChange={setTyped} />
        <CommandList>
          <CommandEmpty>{searching ? "Searching…" : search.isError ? "The search did not work. Screens and projects can still be found." : "Nothing matches."}</CommandEmpty>
          <CommandGroup heading="Screens">
            {ALL_ITEMS.map((i) => (
              <CommandItem key={i.to} value={`${i.label}\nscreen`} onSelect={() => go(i.to)}>
                <i.icon className="size-3.5" aria-hidden /> {i.label}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading="Open a project">
            {contexts
              .filter((c) => c.kind === "project")
              .map((c) => (
                <CommandItem key={c.id} value={`${c.name}\nproject ${c.id}`} onSelect={() => go(`/projects/${encodeURIComponent(c.id)}`)}>
                  {c.name}
                </CommandItem>
              ))}
          </CommandGroup>
          {hits.length ? (
            <CommandGroup heading={searching ? "Results · searching" : "Results"}>
              {hits.map((h, i) => (
                // The core already matched these, often on text that is not shown, so the typed text is part of
                // the value: the palette's own filter must not hide them.
                <CommandItem key={h.to + i} value={`${query}\n${i} ${h.to}`} onSelect={() => go(h.to)}>
                  <span className="w-14 shrink-0 text-xs text-mute sm:w-24">{h.kind}</span>
                  <span className="min-w-0 truncate">{h.title}</span>
                  <span className="ml-auto w-1/4 shrink-0 sm:w-2/5 truncate text-xs text-mute">{h.detail}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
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
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const theme = useUi((s) => s.theme);
  const setThemeChoice = useUi((s) => s.setThemeChoice);
  const [palette, setPalette] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const navigate = useNavigate();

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
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center gap-2 bg-band pr-3 pl-[84px] text-band-on max-md:pl-3"
      >
        <button className="flex size-7 items-center justify-center rounded-sm hover:bg-band-on/15 md:hidden" aria-label="Open the menu" onClick={() => setDrawer(true)}>
          <Menu className="size-4" aria-hidden />
        </button>
        <button className="shrink-0 rounded-sm" aria-label="MacBolt: go to Today" onClick={() => navigate("/today")}>
          <img src="/icon.png" alt="" className="size-6" />
        </button>
        <button
          className="hidden size-7 items-center justify-center rounded-sm hover:bg-band-on/15 md:flex"
          aria-label={collapsed ? "Show the sidebar" : "Hide the sidebar"}
          onClick={toggleSidebar}
        >
          {collapsed ? <PanelLeftOpen className="size-4" aria-hidden /> : <PanelLeftClose className="size-4" aria-hidden />}
        </button>
        <ContextFilter />
        <div className="flex-1" data-tauri-drag-region />
        <button
          className="flex h-7 items-center gap-2 rounded-sm border border-band-on/30 px-2 text-band-on/80 hover:border-band-on/60 md:w-72"
          onClick={() => setPalette(true)}
          aria-label="Find anything"
        >
          <Search className="size-3.5" aria-hidden />
          <span className="hidden min-w-0 flex-1 truncate text-left md:inline">Find anything</span>
          <kbd className="hidden font-mono text-[11px] opacity-70 md:inline">⌘K</kbd>
        </button>
        <button
          className="flex size-7 items-center justify-center rounded-sm hover:bg-band-on/15"
          aria-label={theme === "dark" ? "Use the light look" : "Use the dark look"}
          onClick={() => setThemeChoice(theme === "dark" ? "light" : "dark")}
        >
          {theme === "dark" ? <Sun className="size-4" aria-hidden /> : <Moon className="size-4" aria-hidden />}
        </button>
        <NotificationCenter />
      </header>
      <div className="flex min-h-0 flex-1">
        <aside
          className={cn(
            "hidden shrink-0 flex-col border-r-2 border-rule bg-tint transition-[width] duration-150 ease-out md:flex",
            collapsed ? "w-11" : "w-[200px]",
          )}
        >
          <SidebarNav collapsed={collapsed} />
        </aside>
        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent side="left" className="flex w-64 flex-col bg-tint p-0 pt-10" onOpenAutoFocus={(e) => e.preventDefault()}>
          <SheetTitle className="sr-only">Sections</SheetTitle>
          <SidebarNav collapsed={false} onNavigate={() => setDrawer(false)} />
        </SheetContent>
      </Sheet>
      <Palette open={palette} setOpen={setPalette} />
    </div>
  );
}
