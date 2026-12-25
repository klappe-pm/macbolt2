import type { Dataset } from "@/lib/datasets";
import { rowsAt } from "@/lib/datasets";
import * as fmt from "@/lib/format";
import { accountPath, type OpeningRow, type Signin, type SpaceRow } from "./types";

/**
 * The spaces data a panel can show. Only commands that answer without arguments are datasets: the
 * sub-tables of `spaces.get {id}` (items, plan, access, running, history) belong to one space's screen,
 * and `spaces.options` offers pickers (scripts are a map by project), not rows.
 */
/** Types a dataset on its own row shape; the registry keeps the plain `Dataset`. */
const define = <T,>(d: Dataset<T>): Dataset => d as unknown as Dataset;

export const datasets: Dataset[] = [
  define<SpaceRow>({
    id: "spaces.list",
    domain: "spaces",
    title: "Spaces",
    about: "A named space or a project's default space: what it opens, what is running in it, and when it was last opened.",
    cmd: "spaces.list",
    rows: rowsAt<SpaceRow>("spaces"),
    rowKey: (r) => r.id,
    fields: [
      { key: "name", label: "Space", kind: "text" },
      { key: "kind", label: "Kind", kind: "enum", groupable: true },
      { key: "saved", label: "Saved", kind: "boolean", groupable: true },
      { key: "source", label: "Source", kind: "enum", groupable: true, secondary: true },
      { key: "projectNames", label: "Projects", kind: "array" },
      { key: "project", label: "Project", kind: "path", mono: true, secondary: true },
      { key: "worktree", label: "Worktree", kind: "boolean", groupable: true, secondary: true },
      { key: "items", label: "Opens", kind: "number", numeric: true },
      { key: "itemsTotal", label: "Items", kind: "number", numeric: true },
      { key: "missing", label: "Missing", kind: "number", numeric: true },
      { key: "firstProblem", label: "Problem", kind: "text", secondary: true },
      { key: "desktops", label: "Desktops", kind: "array", secondary: true },
      { key: "folders", label: "Folders", kind: "number", numeric: true, secondary: true },
      { key: "signins", label: "Sign-ins", kind: "array" },
      { key: "running", label: "Running", kind: "number", numeric: true },
      { key: "ports", label: "Ports", kind: "array", mono: true },
      { key: "lastOpened", label: "Last opened", kind: "date" },
      { key: "opens", label: "Times opened", kind: "number", numeric: true },
    ],
    nameField: "name",
    projectField: "project",
    dateField: "lastOpened",
    tone: (r) => (r.missing > 0 ? "warn" : r.running > 0 ? "go" : undefined),
    detailTo: (r) => `/spaces/${fmt.enc(r.id)}`,
    listTo: "/spaces",
  }),
  define<OpeningRow>({
    id: "spaces.openings",
    domain: "spaces",
    title: "Space openings",
    about: "One opening of a space from MacBolt: when, how many steps, how many went wrong, and whether only selected items were opened.",
    cmd: "spaces.openings",
    args: { days: 30 },
    rows: rowsAt<OpeningRow>("openings"),
    rowKey: (r) => `${r.id}@${r.at}`,
    fields: [
      { key: "name", label: "Space", kind: "text", groupable: true },
      { key: "at", label: "Opened", kind: "date" },
      { key: "steps", label: "Things", kind: "number", numeric: true },
      { key: "failed", label: "Problems", kind: "number", numeric: true },
      { key: "partial", label: "Selected only", kind: "boolean", groupable: true },
      { key: "projectName", label: "Project", kind: "text", groupable: true },
      { key: "project", label: "Project path", kind: "path", mono: true, secondary: true },
      { key: "results", label: "Steps kept", kind: "array", secondary: true },
      { key: "deleted", label: "Space deleted", kind: "boolean", groupable: true, secondary: true },
    ],
    nameField: "name",
    projectField: "project",
    dateField: "at",
    tone: (r) => (r.failed > 0 ? "warn" : undefined),
    detailTo: (r) => (r.to ? `${r.to}?opening=${encodeURIComponent(r.at)}` : undefined),
    listTo: "/spaces",
  }),
  define<Signin>({
    id: "spaces.signins",
    domain: "spaces",
    title: "Command-line sign-ins",
    about: "Whether the GitHub, Vercel and Supabase command-line tools are installed and signed in, with the command that checked.",
    cmd: "spaces.signins",
    rows: rowsAt<Signin>("signins"),
    rowKey: (r) => r.name,
    fields: [
      { key: "label", label: "Service", kind: "text" },
      { key: "name", label: "Tool", kind: "id", mono: true, secondary: true },
      { key: "state", label: "State", kind: "enum", groupable: true },
      { key: "account", label: "Account", kind: "text" },
      { key: "check", label: "Checked with", kind: "text", mono: true },
      { key: "fix", label: "Fix", kind: "text", mono: true },
    ],
    nameField: "label",
    tone: (r) => (r.state === "signedIn" ? "go" : r.state === "signedOut" || r.state === "notInstalled" ? "warn" : undefined),
    detailTo: (r) => accountPath(r.name),
    listTo: "/accounts",
    slow: true,
  }),
];
