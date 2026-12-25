import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { SpaceScreen } from "./detail";
import { Spaces, spacePath } from "./list";
import type { Item, Options, SpaceDetail, SpaceList, SpaceRow, Step } from "./types";

// Shaped exactly like the Rust core's answers (`boltctl spaces.list`, `spaces.get`, `spaces.options`).
const P = "/Users/me/projects/jobbing";
const P2 = "/Users/me/projects/design-system";

const row = (over: Partial<SpaceRow>): SpaceRow => ({
  id: `project:${P}`,
  name: "jobbing",
  kind: "project",
  saved: false,
  source: "",
  projects: [P],
  projectNames: ["jobbing"],
  project: P,
  items: 2,
  itemsTotal: 6,
  missing: 0,
  firstProblem: null,
  desktops: [0],
  folders: 1,
  signins: ["gh"],
  running: 0,
  ports: [],
  lastOpened: null,
  opens: 0,
  ...over,
});

const list: SpaceList = {
  available: true,
  reason: null,
  fix: null,
  file: "~/Library/Application Support/MacBolt/spaces.json",
  saved: 1,
  spaces: [
    row({ id: "s-launch-week", name: "Launch week", kind: "custom", saved: true, source: "spaces.json", projects: [P, P2], projectNames: ["jobbing", "design-system"], items: 3, itemsTotal: 3, desktops: [0, 2], signins: ["gh", "vercel"], running: 2, ports: [3330], lastOpened: "2026-12-23T17:28:00Z", opens: 4 }),
    row({}),
    row({ id: `project:${P2}`, name: "design-system", projects: [P2], projectNames: ["design-system"], project: P2, missing: 1, firstProblem: "The script dev is no longer in this project" }),
  ],
};

const signins = {
  signins: [
    { name: "gh", label: "GitHub", state: "signedIn", account: "octo", check: "gh auth status", fix: null },
    { name: "vercel", label: "Vercel", state: "signedOut", account: null, check: "vercel whoami", fix: "vercel login" },
    { name: "supabase", label: "Supabase", state: "notInstalled", account: null, check: "supabase projects list", fix: "brew install supabase/tap/supabase" },
  ],
};

const item = (over: Partial<Item>): Item => ({ id: "terminal", on: true, kind: "terminal", target: "", project: P, command: null, mode: null, setup: null, opens: null, app: null, desktop: 0, position: "", delay: 0, ...over });
const items: Item[] = [
  item({ id: "editor", kind: "app", target: "Zed", opens: "." }),
  item({ id: "dev", kind: "server", target: "pnpm:dev", desktop: 2 }),
  item({ id: "pulls", kind: "url", target: "https://github.com/me/jobbing/pulls", on: false }),
  item({ id: "docs", kind: "file", target: "docs/plan.md", project: P2 }),
];
const step = (i: Item, over: Partial<Step>): Step => ({
  id: i.id,
  on: i.on,
  kind: i.kind,
  label: i.id,
  target: i.target,
  project: i.project,
  projectName: i.project ? i.project.split("/").pop()! : null,
  desktop: i.desktop,
  position: "",
  delay: 0,
  state: i.on ? "ready" : "off",
  ready: true,
  problem: null,
  command: "",
  cwd: null,
  source: null,
  ...over,
});
const steps: Step[] = [
  step(items[0], { label: "Zed: jobbing", command: `open -a Zed ${P}` }),
  step(items[1], { label: "Start dev in jobbing", target: "dev", command: `cd ${P} && pnpm run dev`, cwd: "~/projects/jobbing", source: "package.json" }),
  step(items[2], { label: "github.com/me/jobbing/pulls", command: "open https://github.com/me/jobbing/pulls" }),
  step(items[3], { label: "plan.md", state: "missing", ready: false, problem: "~/projects/design-system/docs/plan.md is missing", command: `open ${P2}/docs/plan.md` }),
];

const detail: SpaceDetail = {
  available: true,
  space: { id: "s-launch-week", name: "Launch week", kind: "custom", projects: [P, P2], items, folders: ["/Users/me/Documents/notes"], signins: ["gh", "vercel"], created: "2026-12-20T09:00:00Z", updated: "2026-12-22T09:00:00Z" },
  saved: true,
  source: "spaces.json",
  file: "~/Library/Application Support/MacBolt/spaces.json",
  projectNames: ["jobbing", "design-system"],
  items: steps,
  plan: steps.filter((s) => s.on).map((s, i) => ({ ...s, step: i + 1, desktopNote: s.desktop === 2 ? "There is no Desktop 2 (this Mac has 1), so this opens on the current Desktop" : null })),
  access: [
    { folder: P, shown: "~/projects/jobbing", kind: "project", exists: true, known: true },
    { folder: P2, shown: "~/projects/design-system", kind: "project", exists: true, known: true },
    { folder: "/Users/me/Documents/notes", shown: "~/Documents/notes", kind: "folder", exists: true, known: true },
  ],
  signins: signins.signins.slice(0, 2) as SpaceDetail["signins"],
  running: [{ pid: 4242, command: "node", kind: "server", ports: [3330], cwd: "~/projects/jobbing", project: P, projectName: "jobbing" }],
  desktops: { count: 1, shortcuts: [] },
  terminalApp: "Ghostty",
  lastOpened: "2026-12-23T17:28:00Z",
  opens: 1,
  history: [{ id: "s-launch-week", name: "Launch week", at: "2026-12-23T17:28:00Z", steps: 3, failed: 1, partial: false }],
  opensByDay: [
    { day: "2026-12-22", opened: 0, withProblems: 0 },
    { day: "2026-12-23", opened: 0, withProblems: 1 },
  ],
};

const options: Options = {
  projects: [
    { project: P, projectName: "jobbing", shown: "~/projects/jobbing" },
    { project: P2, projectName: "design-system", shown: "~/projects/design-system" },
    { project: "/Users/me/projects/verdict", projectName: "verdict", shown: "~/projects/verdict" },
  ],
  scripts: { [P]: [{ id: "pnpm:dev", name: "dev", command: "pnpm run dev", source: "pnpm", file: "package.json", devServer: true }], [P2]: [] },
  savedCommands: [{ id: "Pull/Pull", group: "Pull", title: "Pull", command: "git pull", runnable: true }],
  setups: [{ id: "product-build", name: "Product build", runtime: "codex", model: "gpt-5", effort: null, permissionMode: null, addDirs: [] }],
  setupsFile: "~/Library/Application Support/MacBolt/setups.json",
  runtimes: [{ name: "Claude Code", command: "claude", installed: true }],
  apps: ["Finder", "Zed"],
  editor: "Zed",
  terminalApp: "Ghostty",
  signins: [
    { name: "gh", label: "GitHub" },
    { name: "vercel", label: "Vercel" },
    { name: "supabase", label: "Supabase" },
  ],
  desktops: { count: 1, shortcuts: [] },
  kinds: ["terminal", "session", "app", "url", "file", "folder", "server"],
};

const preview = { effect: "Does it.", command: "write spaces.json", cwd: null, destructive: false };
const answer = (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Done", id: "s-launch-week" } : { preview });
const context = { kind: "project" as const, id: P, name: "jobbing", projects: [P] };

describe("Spaces list", () => {
  beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

  it("shows named spaces and every project's own space, with what each one needs", async () => {
    renderScreen(<Spaces />, { mock: { "spaces.list": list, "spaces.signins": signins }, path: "/spaces", route: "/spaces" });
    expect(await screen.findByRole("link", { name: "Launch week" })).toBeInTheDocument();
    expect(screen.getByText("3 of 3")).toBeInTheDocument();
    expect(screen.getByText("2 running")).toBeInTheDocument();
    expect(screen.getByTitle("3330")).toHaveTextContent("1");
    expect(screen.getByText("Current, 2")).toBeInTheDocument();
    expect(await screen.findByText("1 not ready")).toBeInTheDocument();
    expect(screen.getByTitle("GitHub signed in, Vercel signed out")).toBeInTheDocument();
    expect(screen.getAllByTitle("GitHub signed in").length).toBe(2);
    // A space with something missing suggests fixing it instead of opening it.
    expect(screen.getByRole("button", { name: "Fix 1 missing" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Open" }).length).toBe(2);
    expect(screen.getByText("Named")).toBeInTheDocument();
    expect(screen.getAllByText("Project, default").length).toBe(2);
  });

  it("keeps the default spaces of worktrees behind their own chip", async () => {
    const tree = { ...list.spaces.find((s) => s.kind === "project")!, id: "project:/t/parser", name: "parser-tree", projects: ["/t/parser"], projectNames: ["parser-tree"], project: "/t/parser", worktree: true };
    renderScreen(<Spaces />, { mock: { "spaces.list": { ...list, spaces: [...list.spaces, tree] } }, path: "/spaces", route: "/spaces" });
    await screen.findByRole("link", { name: "Launch week" });
    expect(screen.queryByRole("link", { name: "parser-tree" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Worktrees/ }));
    expect(await screen.findByRole("link", { name: "parser-tree" })).toBeInTheDocument();
  });

  it("opens a space's detail screen from its name", async () => {
    renderScreen(<Spaces />, { mock: { "spaces.list": list }, path: "/spaces", route: "/spaces" });
    const link = await screen.findByRole("link", { name: "Launch week" });
    expect(link).toHaveAttribute("href", spacePath("s-launch-week"));
    await userEvent.click(link);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("leads to the default space of a project, with its path kept whole in the address", async () => {
    renderScreen(<Spaces />, { mock: { "spaces.list": list }, path: "/spaces", route: "/spaces" });
    // "jobbing" is a link twice over: the space, and the project in the Projects column.
    const hrefs = (await screen.findAllByRole("link", { name: "jobbing" })).map((l) => l.getAttribute("href"));
    expect(hrefs).toContain(`/spaces/${encodeURIComponent(`project:${P}`)}`);
    expect(hrefs).toContain(`/projects/${encodeURIComponent(P)}`);
  });

  it("opens a space through the launch guard and the preview", async () => {
    useUi.setState({ context });
    const { calls } = renderScreen(<Spaces />, { mock: { "spaces.list": list, "spaces.launch": answer }, path: "/spaces", route: "/spaces" });
    await userEvent.click((await screen.findAllByRole("button", { name: "Open" }))[0]);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "spaces.launch").length).toBe(2));
    const sent = calls.filter((c) => c.cmd === "spaces.launch");
    expect(sent[0].args.id).toBe("s-launch-week");
    expect(sent[0].args.confirm).toBeUndefined();
    expect(sent[1].args.confirm).toBe(true);
  });

  it("asks for a context before opening when none is set", async () => {
    const { calls } = renderScreen(<Spaces />, { mock: { "spaces.list": list, "spaces.launch": answer }, path: "/spaces", route: "/spaces" });
    await userEvent.click((await screen.findAllByRole("button", { name: "Open" }))[0]);
    expect(await screen.findByText("Which context should this run in?")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "spaces.launch")).toBe(false);
  });

  it("says what to do when there is nothing yet", async () => {
    renderScreen(<Spaces />, { mock: { "spaces.list": { ...list, saved: 0, spaces: [] } }, path: "/spaces", route: "/spaces" });
    expect(await screen.findByText("No named spaces yet")).toBeInTheDocument();
    expect(screen.getByText("No projects found")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New space" })).toBeInTheDocument();
  });

  it("says why saved spaces are unavailable and still lists project spaces", async () => {
    const broken = { ...list, available: false, reason: "Saved spaces could not be read: spaces.json is not valid JSON", fix: "Repair or remove ~/Library/Application Support/MacBolt/spaces.json", spaces: [row({})] };
    renderScreen(<Spaces />, { mock: { "spaces.list": broken }, path: "/spaces", route: "/spaces" });
    expect(await screen.findByText("Saved spaces could not be read: spaces.json is not valid JSON")).toBeInTheDocument();
    expect(screen.getByText(/Repair or remove/)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "jobbing" })[0]).toHaveAttribute("href", spacePath(`project:${P}`));
  });

  it("shows the error and a retry when the list cannot be read", async () => {
    renderScreen(<Spaces />, {
      mock: (cmd) => {
        if (cmd === "spaces.list") throw new Error("could not read the data folder");
        return {};
      },
      path: "/spaces",
      route: "/spaces",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("could not read the data folder");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("Space detail and editor", () => {
  beforeEach(() => useUi.setState({ context }));
  const mock = { "spaces.get": detail, "spaces.options": options, "spaces.signins": signins, "spaces.save": answer, "spaces.launch": answer, "spaces.delete": answer };
  const at = { path: spacePath("s-launch-week"), route: "/spaces/:id" };

  it("shows the space, what opens in order, and what is missing", async () => {
    const { calls } = renderScreen(<SpaceScreen />, { mock, ...at });
    expect(await screen.findByRole("heading", { name: "Launch week" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "spaces.get")!.args.id).toBe("s-launch-week");
    expect(screen.getByRole("link", { name: "Spaces" })).toHaveAttribute("href", "/spaces");
    expect(screen.getByLabelText("Space name")).toHaveValue("Launch week");
    const table = screen.getByRole("table", { name: "What opens" });
    expect(within(table).getAllByRole("row").length).toBe(5); // header and four items
    expect(within(table).getByText(`cd ${P} && pnpm run dev`)).toBeInTheDocument();
    expect(within(table).getByText("~/projects/design-system/docs/plan.md is missing")).toBeInTheDocument();
    expect(within(table).getByLabelText("Item 3 opens with the space")).not.toBeChecked();
    expect(screen.getByText("Saved")).toBeInTheDocument();
    // Starts, folder access and sign-ins, with live states.
    expect(screen.getAllByText("Running now").length).toBe(2); // the server's state and the section beside it
    expect(screen.getByText("~/Documents/notes")).toBeInTheDocument();
    expect(await screen.findByText("Signed out")).toBeInTheDocument();
    expect(screen.getByText("Fix with: vercel login")).toBeInTheDocument();
    expect(screen.getByText(/There is no Desktop 2/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open space" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("marks unsaved edits, holds back opening, and saves the edited space", async () => {
    const { calls } = renderScreen(<SpaceScreen />, { mock, ...at });
    await userEvent.click(await screen.findByLabelText("Item 3 opens with the space"));
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open space" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Move item 2 up" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "spaces.save").length).toBe(2));
    const sent = calls.filter((c) => c.cmd === "spaces.save")[1].args as { confirm: boolean; space: { id: string; items: Item[] } };
    expect(sent.confirm).toBe(true);
    expect(sent.space.id).toBe("s-launch-week");
    expect(sent.space.items.map((i) => i.id)).toEqual(["dev", "editor", "pulls", "docs"]);
    expect(sent.space.items.find((i) => i.id === "pulls")!.on).toBe(true);
  });

  it("adds and removes items and discards changes", async () => {
    renderScreen(<SpaceScreen />, { mock, ...at });
    const table = await screen.findByRole("table", { name: "What opens" });
    await userEvent.click(screen.getByRole("button", { name: "Add a session" }));
    expect(within(table).getAllByRole("row").length).toBe(6);
    expect(screen.getByLabelText("Target of item 5")).toHaveValue("Claude Code");
    expect(screen.getByLabelText("Session start of item 5")).toHaveValue("resume");
    // A setup brings its own agent tool with it.
    await userEvent.selectOptions(screen.getByLabelText("Setup of item 5"), "Product build");
    expect(screen.getByLabelText("Target of item 5")).toHaveValue("Codex");
    await userEvent.click(screen.getByRole("button", { name: "Remove item 1" }));
    expect(within(table).getAllByRole("row").length).toBe(5);
    await userEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(within(screen.getByRole("table", { name: "What opens" })).getAllByRole("row").length).toBe(5);
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
  });

  it("opens only the selected items", async () => {
    const { calls } = renderScreen(<SpaceScreen />, { mock, ...at });
    expect(await screen.findByRole("button", { name: "Open only selected" })).toBeDisabled();
    await userEvent.click(screen.getByLabelText("Select item 2"));
    await userEvent.click(screen.getByRole("button", { name: "Open only selected (1)" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "spaces.launch").length).toBe(2));
    expect(calls.find((c) => c.cmd === "spaces.launch")!.args.only).toEqual(["dev"]);
  });

  it("shows the exact command and waits for a yes before deleting", async () => {
    const del = { effect: "Deletes the space Launch week (4 items, 2 projects).", command: "remove “Launch week” from spaces.json", cwd: null, destructive: true };
    const { calls } = renderScreen(<SpaceScreen />, { mock: { ...mock, "spaces.delete": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview: del }) }, ...at });
    await userEvent.click(await screen.findByRole("button", { name: "Delete space" }));
    expect(await screen.findByText("remove “Launch week” from spaces.json")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "spaces.delete" && c.args.confirm)).toBe(false);
    await userEvent.click(screen.getAllByRole("button", { name: "Delete space" }).at(-1)!);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("starts a new space empty and saves it under the name given", async () => {
    const { calls } = renderScreen(<SpaceScreen />, { mock: { ...mock, "spaces.save": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, id: "s-site-writing" } : { preview }) }, path: "/spaces/new", route: "/spaces/:id" });
    expect(await screen.findByRole("heading", { name: "New space" })).toBeInTheDocument();
    expect(screen.getByText("Nothing opens yet")).toBeInTheDocument();
    expect(screen.getByText("Nothing is switched on")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "spaces.get")).toBe(false);
    expect(screen.getByRole("button", { name: "Open space" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Space name"), "Site writing");
    await userEvent.click(screen.getByRole("button", { name: "Add a terminal" }));
    await userEvent.click(screen.getByRole("button", { name: "Save space" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "spaces.save").length).toBe(2));
    const sent = calls.find((c) => c.cmd === "spaces.save")!.args.space as { id: string; name: string; projects: string[]; items: Item[] };
    expect(sent).toMatchObject({ id: "new", name: "Site writing", projects: [P] });
    expect(sent.items[0]).toMatchObject({ kind: "terminal", project: P, on: true });
    // It moves on to the saved space's own address and reads it from there.
    await waitFor(() => expect(calls.find((c) => c.cmd === "spaces.get")?.args.id).toBe("s-site-writing"));
  });

  it("says so when the space does not exist", async () => {
    renderScreen(<SpaceScreen />, {
      mock: (cmd) => {
        if (cmd === "spaces.get") throw new Error("There is no space with the id s-gone");
        return {};
      },
      path: spacePath("s-gone"),
      route: "/spaces/:id",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("There is no space with the id s-gone");
    expect(screen.getByRole("button", { name: "Go to Spaces" })).toBeInTheDocument();
  });
});
