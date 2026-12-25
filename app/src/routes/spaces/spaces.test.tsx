import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { datasets } from "./datasets";
import { SpaceScreen } from "./detail";
import { Spaces, spacePath } from "./list";
import { activityDayPath, localDay, type Item, type Options, type SpaceDetail, type SpaceList, type SpaceRow, type Step } from "./types";

// Shaped exactly like the Rust core's answers (`boltctl spaces.list`, `spaces.get`, `spaces.options`, `spaces.openings`).
const P = "/Users/me/projects/jobbing";
const P2 = "/Users/me/projects/design-system";
// Yesterday at this hour, so the Activity link is inside its 30-day window whenever the test runs.
const OPENED_AT = new Date(Date.now() - 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
const dayBefore = (iso: string) => localDay(new Date(new Date(iso).getTime() - 86_400_000).toISOString());
/** The links on screen that lead to the given address. */
const linksTo = (href: string, root: HTMLElement = document.body) => within(root).getAllByRole("link").filter((l) => l.getAttribute("href") === href);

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
  processes: [],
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
    row({
      id: "s-launch-week",
      name: "Launch week",
      kind: "custom",
      saved: true,
      source: "spaces.json",
      projects: [P, P2],
      projectNames: ["jobbing", "design-system"],
      items: 3,
      itemsTotal: 3,
      desktops: [0, 2],
      signins: ["gh", "vercel"],
      running: 2,
      ports: [3330],
      processes: [
        { pid: 4242, command: "node", kind: "server", ports: [3330] },
        { pid: 4243, command: "claude", kind: "agent", ports: [] },
      ],
      lastOpened: OPENED_AT,
      opens: 4,
    }),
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
  cachedAt: "2026-12-24T09:00:00Z",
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
  sourcePath: null,
  runningPid: null,
  ...over,
});
const steps: Step[] = [
  step(items[0], { label: "Zed: jobbing", command: `open -a Zed ${P}` }),
  step(items[1], { label: "Start dev in jobbing", target: "dev", command: `cd ${P} && pnpm run dev`, cwd: "~/projects/jobbing", source: "package.json", sourcePath: `${P}/package.json`, runningPid: 4242 }),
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
  desktopsSource: "defaults export com.apple.spaces · defaults export com.apple.symbolichotkeys",
  terminalApp: "Ghostty",
  settingsFile: "~/Library/Application Support/MacBolt/settings.json",
  lastOpened: OPENED_AT,
  opens: 1,
  history: [
    {
      id: "s-launch-week",
      name: "Launch week",
      at: OPENED_AT,
      steps: 3,
      failed: 1,
      partial: false,
      results: [
        { id: "editor", label: "Zed: jobbing", ok: true, skipped: false, message: "Opened" },
        { id: "dev", label: "Start dev in jobbing", ok: true, skipped: true, message: "Left as it is: already running on :3330" },
        { id: "docs", label: "plan.md", ok: false, skipped: true, message: "~/projects/design-system/docs/plan.md is missing" },
      ],
    },
  ],
  opensByDay: [
    { day: dayBefore(OPENED_AT), opened: 0, withProblems: 0 },
    { day: localDay(OPENED_AT), opened: 0, withProblems: 1 },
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

const openings = {
  available: true,
  file: list.file,
  days: 30,
  openings: [{ ...detail.history[0], project: P, projectName: "jobbing", to: "/spaces/s-launch-week" }],
};

const preview = { effect: "Does it.", command: "write spaces.json", cwd: null, destructive: false };
const answer = (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Done", id: "s-launch-week" } : { preview });
const context = { kind: "project" as const, id: P, name: "jobbing", projects: [P] };
const activityDay = `/activity?kind=Space&day=${localDay(OPENED_AT)}`;

describe("Spaces datasets", () => {
  it("each has a unique id, a name field among its fields, and pulls rows from an answer shaped like the core's", () => {
    const ids = datasets.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of datasets) {
      expect(d.id.startsWith("spaces.")).toBe(true);
      expect(d.fields.map((f) => f.key)).toContain(d.nameField);
      expect(d.listTo.startsWith("/")).toBe(true);
    }
    const spaces = datasets.find((d) => d.id === "spaces.list")!;
    const rows = spaces.rows(list);
    expect(rows.length).toBe(3);
    expect(spaces.detailTo!(rows[0])).toBe(spacePath("s-launch-week"));
    expect(spaces.tone!(rows[0])).toBe("go");
    expect(spaces.tone!(rows[2])).toBe("warn");
    const signed = datasets.find((d) => d.id === "spaces.signins")!;
    expect(signed.rows(signins).length).toBe(3);
    expect(signed.detailTo!(signed.rows(signins)[0])).toBe("/accounts/github");
    const opened = datasets.find((d) => d.id === "spaces.openings")!;
    const o = opened.rows(openings);
    expect(o.length).toBe(1);
    expect(opened.detailTo!(o[0])).toBe(`/spaces/s-launch-week?opening=${encodeURIComponent(OPENED_AT)}`);
    expect(opened.dateField).toBe("at");
  });
});

describe("Spaces list", () => {
  beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

  it("shows named spaces and every project's own space, with what each one needs", async () => {
    renderScreen(<Spaces />, { mock: { "spaces.list": list, "spaces.signins": signins }, path: "/spaces", route: "/spaces" });
    expect(await screen.findByRole("link", { name: "Launch week" })).toBeInTheDocument();
    // Each sign-in is a word on screen, not a count in a tooltip, and leads to its account.
    expect(await screen.findByRole("link", { name: "Vercel signed out" })).toHaveAttribute("href", "/accounts/vercel");
    expect(screen.getAllByRole("link", { name: "GitHub signed in" })[0]).toHaveAttribute("href", "/accounts/github");
    expect(screen.getByText("Current, 2")).toBeInTheDocument();
    // A space with something missing suggests fixing it, says what is missing, and the button lands on the items.
    expect(screen.getByRole("button", { name: "Fix 1 missing design-system" })).toHaveTextContent("Fix 1 missing");
    expect(screen.getByText("The script dev is no longer in this project")).toBeInTheDocument();
    // Each Open names its space for a screen reader.
    expect(screen.getAllByRole("button", { name: /^Open / }).map((b) => b.getAttribute("aria-label"))).toEqual(["Open Launch week", "Open jobbing"]);
    expect(screen.getByText("Named")).toBeInTheDocument();
    expect(screen.getAllByText("Project, default").length).toBe(2);
    expect(screen.getByText(/sign-ins checked/)).toBeInTheDocument();
  });

  it("leads from every count to the rows behind it", async () => {
    renderScreen(<Spaces />, { mock: { "spaces.list": list, "spaces.signins": signins }, path: "/spaces", route: "/spaces" });
    await screen.findByRole("link", { name: "Launch week" });
    const launch = screen.getByRole("link", { name: "Launch week" }).closest("tr")!;
    // Opens → the What opens table of the space; running → its Running now; a port → the process behind it.
    expect(within(launch).getByRole("link", { name: "3" })).toHaveAttribute("href", `${spacePath("s-launch-week")}#what-opens`);
    expect(within(launch).getByRole("link", { name: "2 running" })).toHaveAttribute("href", `${spacePath("s-launch-week")}#running-now`);
    expect(within(launch).getByRole("link", { name: ":3330" })).toHaveAttribute("href", "/running/4242");
    // Last opened → that day in Activity; every project of the space is its own link.
    expect(linksTo(activityDay, launch).length).toBe(1);
    expect(within(launch).getByRole("link", { name: "design-system" })).toHaveAttribute("href", `/projects/${encodeURIComponent(P2)}`);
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

  it("shows a two-project space when the header context is its second project", async () => {
    useUi.setState({ context: { kind: "project", id: P2, name: "design-system", projects: [P2] } });
    renderScreen(<Spaces />, { mock: { "spaces.list": list }, path: "/spaces", route: "/spaces" });
    expect(await screen.findByRole("link", { name: "Launch week" })).toBeInTheDocument();
    // jobbing's own default space is out of this context; its name stays only as a project link of Launch week.
    expect(screen.getAllByRole("link", { name: "jobbing" }).map((l) => l.getAttribute("href"))).toEqual([`/projects/${encodeURIComponent(P)}`]);
  });

  it("opens a space through the launch guard and the preview", async () => {
    useUi.setState({ context });
    const { calls } = renderScreen(<Spaces />, { mock: { "spaces.list": list, "spaces.launch": answer }, path: "/spaces", route: "/spaces" });
    await userEvent.click(await screen.findByRole("button", { name: "Open Launch week" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "spaces.launch").length).toBe(2));
    const sent = calls.filter((c) => c.cmd === "spaces.launch");
    expect(sent[0].args.id).toBe("s-launch-week");
    expect(sent[0].args.confirm).toBeUndefined();
    expect(sent[1].args.confirm).toBe(true);
  });

  it("sends back what the preview said would start, so a space changed since is refused", async () => {
    useUi.setState({ context });
    const expect_ = ['["dev","npm run dev",false]'];
    const launch = (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview: { effect: "Opens 1 thing.", command: "1. npm run dev", destructive: false }, expect: expect_ });
    const { calls } = renderScreen(<Spaces />, { mock: { "spaces.list": list, "spaces.launch": launch }, path: "/spaces", route: "/spaces" });
    await userEvent.click(await screen.findByRole("button", { name: "Open Launch week" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "spaces.launch").length).toBe(2));
    const sent = calls.filter((c) => c.cmd === "spaces.launch");
    expect(sent[0].args.expect).toBeUndefined();
    expect(sent[1].args).toMatchObject({ confirm: true, expect: expect_ });
  });

  it("opens in the space's own project when the header has no context", async () => {
    const { calls } = renderScreen(<Spaces />, { mock: { "spaces.list": list, "spaces.launch": answer }, path: "/spaces", route: "/spaces" });
    await userEvent.click(await screen.findByRole("button", { name: "Open Launch week" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "spaces.launch")).toBe(true));
    expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument();
    expect((calls.find((c) => c.cmd === "spaces.launch")!.args.context as { id: string }).id).toBe(P);
  });

  it("offers to save what is running as a space, only for a project with something running", async () => {
    const { calls } = renderScreen(<Spaces />, {
      mock: { "spaces.list": { ...list, spaces: [list.spaces[1], { ...list.spaces[1], id: `project:${P2}`, name: "design-system", projects: [P2], projectNames: ["design-system"], project: P2, running: 1 }] }, "spaces.capture": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, id: "s-now" } : { preview }) },
      path: "/spaces",
      route: "/spaces",
    });
    const pick = await screen.findByLabelText("Project to capture");
    expect(within(pick).getAllByRole("option").map((o) => o.textContent)).toEqual(["design-system (1 running)"]);
    expect(screen.getByRole("button", { name: "Save as space" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Name for the captured space"), "Now");
    await userEvent.click(screen.getByRole("button", { name: "Save as space" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "spaces.capture").length).toBe(2));
    expect(calls.find((c) => c.cmd === "spaces.capture")!.args).toMatchObject({ name: "Now", project: P2 });
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("says what to do when there is nothing yet", async () => {
    renderScreen(<Spaces />, { mock: { "spaces.list": { ...list, saved: 0, spaces: [] } }, path: "/spaces", route: "/spaces" });
    expect(await screen.findByText("No named spaces yet")).toBeInTheDocument();
    expect(screen.getByText("No projects found")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "New space" }).length).toBe(2); // the page button and the empty state's
    expect(screen.getByText(/nothing to capture/)).toBeInTheDocument();
  });

  it("says why saved spaces are unavailable, what still works, and offers the file", async () => {
    const broken = { ...list, available: false, reason: "Saved spaces could not be read: spaces.json is not valid JSON", fix: "Repair or remove ~/Library/Application Support/MacBolt/spaces.json", spaces: [row({})] };
    renderScreen(<Spaces />, { mock: { "spaces.list": broken }, path: "/spaces", route: "/spaces" });
    expect(await screen.findByText("Saved spaces could not be read: spaces.json is not valid JSON")).toBeInTheDocument();
    expect(screen.getByText(/repair the file to save, open or change any space/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open the file" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "jobbing" })[0]).toHaveAttribute("href", spacePath(`project:${P}`));
  });

  it("says when the sign-ins could not be checked and offers to check again", async () => {
    const { calls } = renderScreen(<Spaces />, {
      mock: (cmd) => {
        if (cmd === "spaces.list") return list;
        if (cmd === "spaces.signins") throw new Error("gh took too long");
        return {};
      },
      path: "/spaces",
      route: "/spaces",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Sign-ins could not be checked: gh took too long");
    await userEvent.click(screen.getByRole("button", { name: "Check sign-ins again" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "spaces.signins" && c.args.refresh === true)).toBe(true));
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

  it("stops everything running in the space after naming it", async () => {
    const stopPreview = { effect: "Stops 1 program running in Launch week: node on :3330. Windows, pages and terminals stay open.", command: "kill -TERM 4242", cwd: null, destructive: true };
    const { calls } = renderScreen(<SpaceScreen />, { mock: { ...mock, "spaces.stop": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Stopped node on :3330 for Launch week" } : { preview: stopPreview }) }, ...at });
    await userEvent.click(await screen.findByRole("button", { name: "Stop space" }));
    expect(await screen.findByText(stopPreview.command)).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "spaces.stop" && c.args.confirm).length).toBe(0);
    await userEvent.click(screen.getAllByRole("button", { name: "Stop space" }).at(-1)!);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "spaces.stop" && c.args.confirm && c.args.id === "s-launch-week").length).toBe(1));
  });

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
    // The file a command came from opens in the editor.
    expect(within(table).getByRole("button", { name: "Open package.json" })).toBeInTheDocument();
    expect(screen.getByText("Saved")).toBeInTheDocument();
    // Starts, folder access and sign-ins, with live states: the running step is matched by the core, and leads to the process.
    expect(screen.getByRole("link", { name: "Running now" })).toHaveAttribute("href", "/running/4242");
    expect(screen.getByRole("button", { name: "See process Start dev in jobbing" })).toBeInTheDocument();
    expect(screen.getByText("~/Documents/notes")).toBeInTheDocument();
    expect(await screen.findByText("Signed out")).toBeInTheDocument();
    // One value per cell: the check command in Detail, the account in its own column, the fix on the button.
    expect(screen.getByText("Checked with vercel whoami")).toBeInTheDocument();
    expect(screen.getByText("octo")).toBeInTheDocument();
    expect(screen.queryByText(/checked with gh auth status/)).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in Vercel" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Vercel" })).toHaveAttribute("href", "/accounts/vercel");
    expect(screen.getByRole("link", { name: "GitHub" })).toHaveAttribute("href", "/accounts/github");
    expect(screen.getByText(/There is no Desktop 2/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open space" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("says where each stored value comes from", async () => {
    renderScreen(<SpaceScreen />, { mock, ...at });
    await screen.findByRole("heading", { name: "Launch week" });
    expect(screen.getAllByText("~/Library/Application Support/MacBolt/spaces.json · name").length).toBe(1);
    expect(screen.getByText("defaults export com.apple.symbolichotkeys")).toBeInTheDocument();
    expect(screen.getByText("~/Library/Application Support/MacBolt/settings.json · terminalApp")).toBeInTheDocument();
    // The stored file opens in the editor.
    expect(screen.getAllByRole("button", { name: "Open spaces.json" }).length).toBeGreaterThan(0);
    // The last opening (in the fields and in the history) leads to its day in Activity.
    expect(linksTo(activityDay).length).toBe(2);
  });

  it("tells a computed default space apart from a saved one", async () => {
    const plain: SpaceDetail = { ...detail, space: { ...detail.space, id: `project:${P}`, name: "jobbing", kind: "project", projects: [P], created: null, updated: null }, saved: false, source: "", history: [], opens: 0, lastOpened: null };
    renderScreen(<SpaceScreen />, { mock: { ...mock, "spaces.get": plain }, path: spacePath(`project:${P}`), route: "/spaces/:id" });
    await screen.findByRole("heading", { name: "jobbing" });
    expect(screen.getAllByText("Computed from the project folder").length).toBeGreaterThan(2);
    expect(screen.queryByText(/spaces.json · name/)).not.toBeInTheDocument();
    expect(screen.getByText("Project space, default")).toBeInTheDocument();
    expect(screen.getByText("Default, nothing saved")).toBeInTheDocument();
  });

  it("keeps the editor open when a switch in the setup table is toggled", async () => {
    renderScreen(<SpaceScreen />, { mock, ...at });
    await userEvent.click(await screen.findByLabelText("This space expects Supabase to be signed in"));
    expect(screen.queryByTestId("elsewhere")).not.toBeInTheDocument();
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Start dev in jobbing starts with the space"));
    expect(screen.queryByTestId("elsewhere")).not.toBeInTheDocument();
    // A copy is made from what is stored, so it waits for the save.
    expect(screen.getByRole("button", { name: "Duplicate" })).toBeDisabled();
  });

  it("marks unsaved edits, holds back opening, and saves the edited space", async () => {
    const { calls } = renderScreen(<SpaceScreen />, { mock, ...at });
    await userEvent.click(await screen.findByLabelText("Item 3 opens with the space"));
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open space" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Move item 2 up" }));
    // Focus follows the moved row: it is first now, so its Down button has it.
    expect(screen.getByRole("button", { name: "Move item 1 down" })).toHaveFocus();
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

  it("does not call a value missing while the choices are still being read", async () => {
    renderScreen(<SpaceScreen />, {
      mock: (cmd) => {
        if (cmd === "spaces.options") return new Promise(() => undefined); // never answers
        return (mock as Record<string, unknown>)[cmd] ?? {};
      },
      ...at,
    });
    const target = await screen.findByLabelText(/Target of item 2/);
    expect(within(target).getByRole("option", { name: "pnpm:dev" })).toBeInTheDocument();
    expect(screen.queryByText(/not found/)).not.toBeInTheDocument();
  });

  it("shows the problem and a retry when the editor's choices cannot be read", async () => {
    renderScreen(<SpaceScreen />, {
      mock: (cmd) => {
        if (cmd === "spaces.options") throw new Error("setups.json is not valid JSON");
        return (mock as Record<string, unknown>)[cmd] ?? {};
      },
      ...at,
    });
    expect(await screen.findByText("The choices for the editor could not be read", undefined, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByText("setups.json is not valid JSON")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Target of item 2")).getByRole("option", { name: "pnpm:dev (not found)" })).toBeInTheDocument();
  });

  it("opens only the selected items", async () => {
    const { calls } = renderScreen(<SpaceScreen />, { mock, ...at });
    expect(await screen.findByRole("button", { name: "Open only selected" })).toBeDisabled();
    await userEvent.click(screen.getByLabelText("Select item 2"));
    await userEvent.click(screen.getByRole("button", { name: "Open only selected (1)" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "spaces.launch").length).toBe(2));
    expect(calls.find((c) => c.cmd === "spaces.launch")!.args.only).toEqual(["dev"]);
  });

  it("leads from an opening's counts to how each step went, and from its time to Activity", async () => {
    renderScreen(<SpaceScreen />, { mock, ...at });
    await screen.findByRole("heading", { name: "Launch week" });
    const openingTo = `${spacePath("s-launch-week")}?opening=${encodeURIComponent(OPENED_AT)}`;
    const history = screen.getByText("Every opening").closest("section")!;
    expect(within(history).getByRole("link", { name: "1" })).toHaveAttribute("href", openingTo);
    expect(linksTo(activityDay, history).length).toBe(1);
    await userEvent.click(within(history).getByRole("link", { name: "1" }));
    expect(await screen.findByText(/Opening on/)).toBeInTheDocument();
    expect(screen.getByText("Left as it was")).toBeInTheDocument();
    expect(screen.getByText("Skipped")).toBeInTheDocument();
    expect(screen.getByText("Left as it is: already running on :3330")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show every opening" })).toBeInTheDocument();
  });

  it("says when an opening's steps were not kept", async () => {
    const old = { ...detail, history: [{ ...detail.history[0], results: [] }] };
    renderScreen(<SpaceScreen />, { mock: { ...mock, "spaces.get": old }, path: `${spacePath("s-launch-week")}?opening=${encodeURIComponent(OPENED_AT)}`, route: "/spaces/:id" });
    expect(await screen.findByText("The steps of this opening were not kept")).toBeInTheDocument();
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
    expect(screen.getAllByText("Not saved yet").length).toBeGreaterThan(1);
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

  it("says when the saved file is broken and this default space cannot be saved or opened", async () => {
    const plain: SpaceDetail = { ...detail, available: false, reason: "Saved spaces could not be read: spaces.json is not valid JSON", fix: "Repair or remove ~/Library/Application Support/MacBolt/spaces.json", space: { ...detail.space, id: `project:${P}`, name: "jobbing", kind: "project", projects: [P] }, saved: false, source: "" };
    renderScreen(<SpaceScreen />, { mock: { ...mock, "spaces.get": plain }, path: spacePath(`project:${P}`), route: "/spaces/:id" });
    expect(await screen.findByText("Saved spaces could not be read: spaces.json is not valid JSON")).toBeInTheDocument();
    expect(screen.getByText(/can be seen but not saved or opened/)).toBeInTheDocument();
  });
});

describe("Spaces regressions", () => {
  beforeEach(() => useUi.setState({ context }));
  const mock = { "spaces.get": detail, "spaces.options": options, "spaces.signins": signins, "spaces.save": answer, "spaces.launch": answer, "spaces.delete": answer };
  const at = { path: spacePath("s-launch-week"), route: "/spaces/:id" };

  it("links an opening to Activity by calendar day, the way Activity counts its range", () => {
    const now = new Date(2026, 11, 24, 9, 0);
    // 13.5 days ago, but on the 14th calendar day back: outside the default 14 days.
    expect(activityDayPath(new Date(2026, 11, 10, 20, 0).toISOString(), now)).toBe("/activity?kind=Space&day=2026-12-10&days=30");
    expect(activityDayPath(new Date(2026, 11, 11, 20, 0).toISOString(), now)).toBe("/activity?kind=Space&day=2026-12-11");
    // The 30th calendar day back is outside even the 30-day range.
    expect(activityDayPath(new Date(2026, 10, 24, 20, 0).toISOString(), now)).toBeUndefined();
    expect(activityDayPath(new Date(2026, 10, 25, 20, 0).toISOString(), now)).toBe("/activity?kind=Space&day=2026-11-25&days=30");
    // Today's bar works before noon, and a bare day is taken as the local day it names.
    expect(activityDayPath("2026-12-24", now)).toBe("/activity?kind=Space&day=2026-12-24");
    expect(activityDayPath("2026-12-25", now)).toBeUndefined();
  });

  it("does not link an opening of a deleted space to a page that no longer exists", () => {
    const opened = datasets.find((d) => d.id === "spaces.openings")!;
    const [gone] = opened.rows({ ...openings, openings: [{ ...openings.openings[0], to: null, deleted: true }] });
    expect(opened.detailTo!(gone)).toBeUndefined();
  });

  it("does not show named spaces as empty when spaces.json cannot be read", async () => {
    const broken = { ...list, available: false, reason: "Saved spaces could not be read: spaces.json is not valid JSON", fix: "Repair or remove the file", spaces: [row({})] };
    renderScreen(<Spaces />, { mock: { "spaces.list": broken }, path: "/spaces", route: "/spaces" });
    expect(await screen.findByText("Named spaces cannot be read until spaces.json is repaired")).toBeInTheDocument();
    expect(screen.queryByText("No named spaces yet")).not.toBeInTheDocument();
    expect(screen.queryByText(/0 saved in/)).not.toBeInTheDocument();
    // New space stays in sight, held back with the reason.
    expect(screen.queryByRole("link", { name: "New space" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /New space/ })).toBeDisabled();
  });

  it("reads an id with a literal %XX in it as it is", async () => {
    for (const id of [`project:/Users/me/projects/a%20b`, `project:/Users/me/projects/x%2Fy`]) {
      const { calls, unmount } = renderScreen(<SpaceScreen />, { mock, path: spacePath(id), route: "/spaces/:id" });
      await waitFor(() => expect(calls.find((c) => c.cmd === "spaces.get")?.args.id).toBe(id));
      unmount();
    }
  });

  it("keeps what was typed into a new space when the work context changes", async () => {
    renderScreen(<SpaceScreen />, { mock, path: "/spaces/new", route: "/spaces/:id" });
    await userEvent.type(await screen.findByLabelText("Space name"), "Site writing");
    act(() => useUi.setState({ context: { kind: "project", id: P2, name: "design-system", projects: [P2] } }));
    expect(screen.getByLabelText("Space name")).toHaveValue("Site writing");
  });

  it("does not offer to open spaces.json before it exists", async () => {
    const plain: SpaceDetail = { ...detail, space: { ...detail.space, id: `project:${P}`, name: "jobbing", kind: "project", projects: [P], created: null, updated: null }, saved: false, source: "", history: [], opens: 0, lastOpened: null, storeExists: false };
    renderScreen(<SpaceScreen />, { mock: { ...mock, "spaces.get": plain }, path: spacePath(`project:${P}`), route: "/spaces/:id" });
    await screen.findByRole("heading", { name: "jobbing" });
    expect(screen.getByText("spaces.json, once a space is opened")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open spaces.json" })).not.toBeInTheDocument();
  });

  it("says a project added but not saved is not checked yet, and offers a folder in the Finder", async () => {
    renderScreen(<SpaceScreen />, { mock, ...at });
    await screen.findByRole("heading", { name: "Launch week" });
    await waitFor(() => expect(screen.getByLabelText("Add a project")).not.toBeDisabled());
    await userEvent.selectOptions(screen.getByLabelText("Add a project"), "/Users/me/projects/verdict");
    const cell = screen.getAllByText("~/projects/verdict").find((e) => e.closest("tr"))!;
    expect(within(cell.closest("tr")!).getByText("Save to check")).toBeInTheDocument();
    expect(within(cell.closest("tr")!).queryByText("Given to sessions")).not.toBeInTheDocument();
    const notes = screen.getAllByText("~/Documents/notes").find((e) => e.closest("tr"))!;
    expect(within(notes.closest("tr")!).getByRole("button", { name: "Show in Finder ~/Documents/notes" })).toBeInTheDocument();
  });

  it("moves focus to the next row's Remove button after a removal, and to the Add bar when none are left", async () => {
    renderScreen(<SpaceScreen />, { mock, ...at });
    await screen.findByRole("table", { name: "What opens" });
    await userEvent.click(screen.getByRole("button", { name: "Remove item 1" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove item 1" })).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "Remove item 3" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove item 2" })).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "Remove item 2" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove item 1" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Add a terminal" })).toHaveFocus());
    // A removed project or folder sends the focus to the control that adds one.
    await userEvent.click(screen.getByRole("button", { name: "Remove folder /Users/me/Documents/notes" }));
    await waitFor(() => expect(screen.getByLabelText("Folder to give sessions access to")).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "Remove design-system from the space" }));
    await waitFor(() => expect(screen.getByLabelText("Add a project")).toHaveFocus());
  });
});

describe("Set as context on a space", () => {
  const mock = { "spaces.get": detail, "spaces.options": options, "spaces.signins": signins, "spaces.list": list };
  const at = { path: spacePath("s-launch-week"), route: "/spaces/:id" };

  it("makes the space the header's context in one click, then offers to clear it", async () => {
    useUi.setState({ context: null });
    renderScreen(<SpaceScreen />, { mock, ...at });
    const set = await screen.findByRole("button", { name: "Set as context Launch week" });
    await waitFor(() => expect(set).toBeEnabled());
    await userEvent.click(set);
    await waitFor(() => expect(useUi.getState().context).toEqual({ kind: "space", id: "s-launch-week", name: "Launch week", projects: [P, P2] }));
    await userEvent.click(await screen.findByRole("button", { name: "Clear context Launch week" }));
    await waitFor(() => expect(useUi.getState().context).toBeNull());
  });
});

describe("Set as context on a project's own space", () => {
  it("sets that project, which is how the context list holds it", async () => {
    useUi.setState({ context: null });
    const own: SpaceDetail = { ...detail, space: { ...detail.space, id: `project:${P}`, name: "jobbing", kind: "project", projects: [P] } };
    renderScreen(<SpaceScreen />, {
      mock: { "spaces.get": own, "spaces.options": options, "spaces.signins": signins, "spaces.list": list, "projects.list": { projects: [{ id: P, name: "jobbing" }] } },
      path: spacePath(`project:${P}`),
      route: "/spaces/:id",
    });
    const set = await screen.findByRole("button", { name: "Set as context jobbing" });
    await userEvent.click(set);
    await waitFor(() => expect(useUi.getState().context).toEqual({ kind: "project", id: P, name: "jobbing", projects: [P] }));
  });
});

describe("setting the context from a row", () => {
  beforeEach(() => useUi.setState({ context: null, filterToContext: false }));
  const projects = { projects: [{ id: P, name: "jobbing", path: P }] };

  it("sets a named space as the context in one click, and a project's own space as that project", async () => {
    renderScreen(<Spaces />, { mock: { "spaces.list": list, "projects.list": projects }, path: "/spaces", route: "/spaces" });
    await screen.findByRole("link", { name: "Launch week" });
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers.slice(0, 3)).toEqual(["Space", "Suggested", "Context"]);
    await userEvent.click(await screen.findByRole("button", { name: "Set as context Launch week" }));
    await waitFor(() => expect(useUi.getState().context).toMatchObject({ kind: "space", id: "s-launch-week" }));
    expect(screen.getByRole("link", { name: "Launch week" })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Set as context jobbing" }));
    await waitFor(() => expect(useUi.getState().context).toMatchObject({ kind: "project", id: P }));
    await userEvent.click(await screen.findByRole("button", { name: "Clear context jobbing" }));
    await waitFor(() => expect(useUi.getState().context).toBeNull());
  });
});
