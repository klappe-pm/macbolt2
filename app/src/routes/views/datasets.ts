import { rowsAt, type Dataset } from "@/lib/datasets";
import { fmt } from "@/components/bolt";
import { viewTo, type View } from "./types";

/**
 * A saved workspace as `workspaces.list` sends it (the `Workspace` struct in
 * `crates/bolt-core/src/domains/workspaces.rs`): the layout is the page's own JSON, kept as given.
 */
interface WorkspaceRow {
  id: string;
  name: string;
  layout: { screen?: unknown; context?: { kind?: unknown; id?: unknown; name?: unknown } | null } | null;
  created: string;
  updated: string;
}

/**
 * Where a workspace leads: the screen it opens on, else the space or project it narrows to. A workspace has
 * no record screen (the header's switcher holds them); choosing one there also restores the arrangement.
 */
export function workspaceTo(w: WorkspaceRow): string | undefined {
  const screen = w.layout?.screen;
  if (typeof screen === "string" && screen.startsWith("/")) return screen;
  const c = w.layout?.context;
  if (c && typeof c.id === "string" && c.id) {
    if (c.kind === "space") return `/spaces/${fmt.enc(c.id)}`;
    if (c.kind === "project") return `/projects/${fmt.enc(c.id)}`;
  }
  return undefined;
}

/** The views data a panel can show: the saved views themselves (or the four starters while none is saved). */
const define = <T,>(d: Dataset<T>): Dataset => d as unknown as Dataset;

export const datasets: Dataset[] = [
  define<View>({
    id: "views.list",
    domain: "views",
    title: "Views",
    about: "A saved page of panels over anything MacBolt collects, with when it was last changed.",
    cmd: "views.list",
    rows: rowsAt<View>("views"),
    rowKey: (v) => v.id,
    fields: [
      { key: "name", label: "View", kind: "text" },
      { key: "about", label: "About", kind: "text" },
      { key: "rows", label: "Rows", kind: "array", numeric: true },
      { key: "builtIn", label: "Starter", kind: "boolean", groupable: true },
      { key: "updated", label: "Updated", kind: "date" },
      { key: "created", label: "Created", kind: "date", secondary: true },
      { key: "id", label: "ID", kind: "id", mono: true, secondary: true },
    ],
    nameField: "name",
    dateField: "updated",
    detailTo: (v) => viewTo(v.id),
    listTo: "/views",
  }),
  define<WorkspaceRow>({
    id: "views.workspaces",
    domain: "views",
    title: "Workspaces",
    about: "A saved arrangement of the window: the context, sidebar, panel sizes, columns and the screen it opens on.",
    cmd: "workspaces.list",
    rows: rowsAt<WorkspaceRow>("workspaces"),
    rowKey: (w) => w.id,
    fields: [
      { key: "name", label: "Workspace", kind: "text" },
      { key: "layout.screen", label: "Opens on", kind: "text", mono: true },
      { key: "layout.context.name", label: "Context", kind: "text", groupable: true },
      { key: "layout.context.kind", label: "Context is a", kind: "enum", groupable: true, secondary: true },
      { key: "updated", label: "Updated", kind: "date" },
      { key: "created", label: "Created", kind: "date", secondary: true },
      { key: "id", label: "ID", kind: "id", mono: true, secondary: true },
    ],
    nameField: "name",
    dateField: "updated",
    detailTo: workspaceTo,
    // No list screen: the header's switcher shows them, and Settings lists workspaces.json with its Open button.
    listTo: "/settings",
  }),
];
