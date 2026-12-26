import type { LucideIcon } from "lucide-react";
import {
  Activity, AppWindow, Bell, Blocks, Bot, Boxes, CalendarDays, Clock, Cloud, Database, FileText, FolderGit2, GitBranch,
  GitPullRequest, Globe, History, KeyRound, LayoutDashboard, LayoutList, ListChecks, MessageSquareText, Network, Play, Puzzle,
  RefreshCw, Settings, SlidersHorizontal, Sun, Target, TerminalSquare, TriangleAlert, Wallet, Waypoints, Wrench,
} from "lucide-react";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shown indented under the item before it, hidden until its parent is opened. */
  sub?: boolean;
  /** Key into the counts from `overview.counts`. */
  count?: string;
}
export interface NavGroup {
  name: string;
  items: NavItem[];
}

/** The whole sidebar. Paths here are the contract: each domain's routes use these exact paths. */
export const NAV: NavGroup[] = [
  {
    name: "Work",
    items: [
      { to: "/today", label: "Today", icon: Sun },
      { to: "/yesterday", label: "Yesterday", icon: History, sub: true },
      { to: "/plan", label: "Plan", icon: Target, sub: true },
      { to: "/beads", label: "Beads", icon: Waypoints, sub: true },
      { to: "/todos", label: "To-dos", icon: ListChecks, sub: true, count: "todos" },
      { to: "/calendar", label: "Calendar", icon: CalendarDays, sub: true },
      { to: "/inbox", label: "Needs you", icon: Bell, count: "inbox" },
      { to: "/views", label: "Views", icon: LayoutDashboard, count: "views" },
      { to: "/spaces", label: "Spaces", icon: AppWindow, count: "spaces" },
      { to: "/projects", label: "Projects", icon: FolderGit2, count: "projects" },
      { to: "/sessions", label: "Sessions", icon: MessageSquareText, count: "sessions" },
      { to: "/prompts", label: "Prompt history", icon: Clock },
    ],
  },
  {
    name: "Live",
    items: [
      { to: "/running", label: "Running", icon: Play, count: "running" },
      { to: "/containers", label: "Containers", icon: Boxes, count: "containers" },
      { to: "/jobs", label: "Background jobs", icon: Wrench, count: "jobs" },
    ],
  },
  {
    name: "Changes",
    items: [
      { to: "/pulls", label: "Pull requests", icon: GitPullRequest, count: "pulls" },
      { to: "/repos", label: "Repositories", icon: GitBranch, count: "repos" },
      { to: "/drift", label: "Drift", icon: TriangleAlert, count: "drift" },
    ],
  },
  {
    name: "Agent runtime",
    items: [
      { to: "/agents", label: "Agents", icon: Bot, count: "agents" },
      { to: "/config", label: "Configuration", icon: SlidersHorizontal },
      { to: "/setups", label: "Session setups", icon: LayoutList, count: "setups" },
      { to: "/usage", label: "Usage and costs", icon: Wallet },
      { to: "/components", label: "Design system", icon: Puzzle },
      { to: "/dependencies", label: "Dependencies", icon: Network },
      { to: "/updates", label: "Component updates", icon: RefreshCw },
    ],
  },
  {
    name: "Connections",
    items: [
      { to: "/accounts", label: "Accounts", icon: KeyRound },
      { to: "/vercel", label: "Vercel", icon: Cloud },
      { to: "/supabase", label: "Supabase", icon: Database },
      { to: "/dns", label: "Domains and DNS", icon: Globe },
    ],
  },
  {
    name: "Library",
    items: [
      { to: "/commands", label: "Commands", icon: TerminalSquare },
      { to: "/reports", label: "Reports", icon: FileText, count: "reports" },
      { to: "/activity", label: "Activity", icon: Activity },
      { to: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

export const ALL_ITEMS = NAV.flatMap((g) => g.items);

/**
 * Tabs and lists inside a screen that the palette can open straight away. Not part of `NAV`: the sidebar does not draw
 * them and the registry makes no route of them, since each is an address its screen already handles.
 */
export const SUB_SCREENS: NavItem[] = [
  { to: "/agents?view=timeline", label: "Agents: Timeline", icon: Bot },
  { to: "/agents?view=hooks", label: "Agents: Hooks", icon: Bot },
  { to: "/reports?view=sources", label: "Reports: Sources", icon: FileText },
  { to: "/usage?tab=days", label: "Usage: Days", icon: Wallet },
  { to: "/usage?tab=models", label: "Usage: Models", icon: Wallet },
  { to: "/usage?tab=projects", label: "Usage: Projects", icon: Wallet },
  { to: "/usage/sessions", label: "Usage: Sessions", icon: Wallet },
  { to: "/usage/requests", label: "Usage: Requests", icon: Wallet },
  { to: "/usage?tab=prices", label: "Usage: Prices", icon: Wallet },
  { to: "/usage?tab=counting", label: "Usage: How counted", icon: Wallet },
];
export { Blocks };
