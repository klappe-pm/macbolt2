import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRoutes } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { fmt } from "@/components/bolt";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { datasets, routes } from "./index";
import { sourceSuggested, whenText, withoutFrontMatter } from "./parts";
import type { ReportDetail, ReportRow, ReportSource, ReportsList } from "./types";

function Reports() {
  return useRoutes(routes);
}

// ── Mock answers, shaped like `reports.list` and `reports.get` ─────────────

const cmd: ReportRow = {
  id: "/Users/me/projects/shop/docs/reports/2026-12-03-shop-list-all-branches.md",
  kind: "Command report",
  title: "2026-12-03 shop list-all-branches",
  project: "/Users/me/projects/shop",
  projectName: "shop",
  when: "2026-12-03T00:00:00-07:00",
  size: 338,
  path: "~/projects/shop/docs/reports/2026-12-03-shop-list-all-branches.md",
  format: "markdown",
  producer: "MacBolt command library",
};
const state: ReportRow = {
  id: "/Users/me/agent-runtime-config/workbench/control-plane/data/projects.json",
  kind: "Control plane state",
  title: "projects.json",
  project: "/Users/me/agent-runtime-config",
  projectName: "agent-runtime-config",
  when: "2026-12-01T11:00:35-07:00",
  size: 17266,
  path: "~/agent-runtime-config/workbench/control-plane/data/projects.json",
  format: "json",
  producer: "Control plane generators",
};
const sandbox: ReportRow = {
  id: "/Users/me/.local/state/source-save/sessions.jsonl",
  kind: "Sandbox log",
  title: "sessions.jsonl",
  project: null,
  projectName: null,
  when: "2026-12-24T09:00:00-07:00",
  size: 512,
  path: "~/.local/state/source-save/sessions.jsonl",
  format: "jsonl",
  producer: "hooks/session-sandbox-log-session-end.sh",
};

const ok = (kind: string, files: number, producer: string): ReportSource => ({
  kind, where: "<project>/docs/reports", pattern: "*.md", also: null, producer, files, state: "ok", note: null, fix: null,
});
const notDeployed: ReportSource = {
  kind: "Daily drift report",
  where: "~/agent-runtime-config/local/drift/daily",
  pattern: "<cycle>/*.{json,jsonl,md}",
  also: null,
  producer: "hooks/daily-drift-session-start.sh",
  files: 0,
  state: "not deployed",
  note: "The hook that writes this (daily-drift-session-start.sh) is declared in hooks/hooks.json but not registered in ~/.claude/settings.json.",
  fix: "Deliver the hook with a configuration sync (Configuration → Hooks), then start a session.",
};
const ownHook: ReportSource = {
  ...notDeployed,
  kind: "Agent events",
  where: "~/Library/Application Support/MacBolt/events",
  producer: "MacBolt hook forwarder",
  note: "MacBolt's hook is not registered.",
  fix: "Install MacBolt's hook from Agents → Hooks.",
};
const empty: ReportSource = {
  kind: "GitHub settings report",
  where: "<project>/docs/reports",
  pattern: "*.md",
  also: null,
  producer: "scripts/github-settings.sh report",
  files: 0,
  state: "empty",
  note: "Nothing is written until scripts/github-settings.sh report runs as a command marked as a report.",
  fix: "Add scripts/github-settings.sh report to the command library marked as a report and run it in the agent-runtime-config project.",
};

const list: ReportsList = {
  reports: [sandbox, cmd, state],
  sources: [
    ok("Command report", 1, "MacBolt command library"),
    notDeployed,
    { ...ok("Sandbox log", 1, "hooks/session-sandbox-log-session-end.sh"), where: "~/.local/state/source-save/sessions.jsonl", pattern: null },
    ok("Control plane state", 1, "Control plane generators"),
    empty,
  ],
  total: 3,
  notes: [],
};

const mdDetail: ReportDetail = {
  ...cmd,
  text: "---\ntitle: 2026-12-03 shop list-all-branches\ndate-created: 2026-12-03\nproject: shop\n---\n\n# List all branches\n\nProject shop, branch main.\n\n```sh\ngit branch -a\n```\n",
  truncated: false,
  lines: 12,
  frontMatter: { title: "2026-12-03 shop list-all-branches", "date-created": "2026-12-03", project: "shop" },
};
const jsonlDetail: ReportDetail = {
  ...sandbox,
  text: '{"at":"2026-12-24T09:00:00Z","runtime":"claude","sandboxed":true}\n{"at":"2026-12-24T10:00:00Z","runtime":"codex","project":"/p/shop"}\nnot json\n',
  truncated: false,
  lines: 3,
  frontMatter: {},
  rows: [
    { at: "2026-12-24T09:00:00Z", runtime: "claude", sandboxed: true },
    { at: "2026-12-24T10:00:00Z", runtime: "codex", project: "/p/shop" },
    "not json",
  ],
};

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("Reports list", () => {
  it("lists every report with name first, Open second, and one value per cell", async () => {
    renderScreen(<Reports />, { path: "/reports", mock: { "reports.list": list } });
    const row = (await screen.findByRole("link", { name: cmd.title })).closest("tr")!;
    expect(within(row).getByRole("link", { name: cmd.title })).toHaveAttribute("href", `/reports/${fmt.enc(cmd.id)}`);
    expect(within(row).getByRole("button", { name: `Open ${cmd.title}` })).toHaveTextContent("Open");
    expect(within(row).getByText("Command report")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "shop" })).toHaveAttribute("href", `/projects/${fmt.enc(cmd.project!)}`);
    expect(within(row).getByText("338 B")).toBeInTheDocument();
    expect(within(row).getByText(cmd.path)).toBeInTheDocument();
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers.slice(0, 2)).toEqual(["Title", "Suggested"]);
    for (const h of ["Kind", "Project", "When", "Size", "Producer", "Path"]) expect(headers).toContain(h);
    expect(screen.getByText("A report is a file. These are read from disk each time; nothing here is sent anywhere.")).toBeInTheDocument();
  });

  it("opens a report's record when its row is clicked", async () => {
    const { calls } = renderScreen(<Reports />, { path: "/reports", mock: { "reports.list": list, "reports.get": mdDetail } });
    await userEvent.click(await screen.findByText("Control plane generators"));
    await waitFor(() => expect(calls.some((c) => c.cmd === "reports.get")).toBe(true));
    expect(calls.find((c) => c.cmd === "reports.get")?.args).toEqual({ path: state.id });
  });

  it("filters by kind with counts, every kind offered, and a kind with no files says why and what to do", async () => {
    renderScreen(<Reports />, { path: "/reports", mock: { "reports.list": list } });
    const chips = await screen.findByRole("group", { name: "Kind" });
    expect(within(chips).getByRole("button", { pressed: true })).toHaveTextContent("All kinds3");
    expect(within(chips).getByRole("button", { name: /Daily drift report\s*0/ })).toBeInTheDocument();
    await userEvent.click(within(chips).getByRole("button", { name: /Command report/ }));
    expect(screen.getByRole("link", { name: cmd.title })).toBeInTheDocument();
    expect(screen.queryByText("projects.json")).not.toBeInTheDocument();
    await userEvent.click(within(chips).getByRole("button", { name: /Daily drift report/ }));
    expect(await screen.findByText("No daily drift report files: the hook that writes them is not deployed")).toBeInTheDocument();
    expect(screen.getByText(/declared in hooks\/hooks.json but not registered/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deliver hook Daily drift report" })).toBeInTheDocument();
  });

  it("filters to the header context", async () => {
    useUi.setState({ context: { kind: "project", id: "/Users/me/projects/shop", name: "shop", projects: ["/Users/me/projects/shop"] }, filterToContext: true });
    renderScreen(<Reports />, { path: "/reports", mock: { "reports.list": list } });
    expect(await screen.findByRole("link", { name: cmd.title })).toBeInTheDocument();
    expect(screen.queryByText("projects.json")).not.toBeInTheDocument();
  });

  it("groups the list by project behind a switch kept in the address, one section per project, newest first", async () => {
    const older: ReportRow = { ...cmd, id: `${cmd.id}.old`, title: "Older shop report", when: "2026-11-02T00:00:00-07:00", path: `${cmd.path}.old` };
    renderScreen(<Reports />, { path: "/reports", mock: { "reports.list": { ...list, reports: [older, ...list.reports] } } });
    const toggle = await screen.findByRole("switch", { name: "Group by project" });
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    // The switch reads its state from the address only, so checked means the address says group=project (the next test opens it from there).
    await waitFor(() => expect(screen.getByRole("switch", { name: "Group by project" })).toBeChecked());
    // Projects by name, then the reports of no project.
    const titles = ["agent-runtime-config", "shop", "Not tied to a project"];
    for (const t of titles) expect(screen.getByRole("heading", { name: t })).toBeInTheDocument();
    const order = screen.getAllByRole("heading").map((h) => h.textContent).filter((t) => titles.includes(t ?? ""));
    expect(order).toEqual(titles);
    // The shop section: its own table, newest first, without a Project column.
    const shop = screen.getByRole("heading", { name: "shop" }).closest("section")!;
    const links = within(shop).getAllByRole("link").map((a) => a.textContent).filter((t) => t === cmd.title || t === "Older shop report");
    expect(links).toEqual([cmd.title, "Older shop report"]);
    expect(within(shop).getByText("2 reports · newest first")).toBeInTheDocument();
    expect(within(shop).queryByRole("columnheader", { name: "Project" })).toBeNull();
  });

  it("keeps the grouping with the kind picked, and leaves out a project with none of that kind", async () => {
    renderScreen(<Reports />, { path: `/reports?group=project&kind=${encodeURIComponent("Command report")}`, mock: { "reports.list": list } });
    expect(await screen.findByRole("switch", { name: "Group by project" })).toBeChecked();
    expect(await screen.findByRole("heading", { name: "shop" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "agent-runtime-config" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Not tied to a project" })).toBeNull();
  });

  it("groups only the projects in the header context", async () => {
    useUi.setState({ context: { kind: "project", id: "/Users/me/projects/shop", name: "shop", projects: ["/Users/me/projects/shop"] }, filterToContext: true });
    renderScreen(<Reports />, { path: "/reports?group=project", mock: { "reports.list": list } });
    expect(await screen.findByRole("heading", { name: "shop" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "agent-runtime-config" })).toBeNull();
    expect(screen.getByText("Showing shop only · 1 report in other projects hidden by the header's context")).toBeInTheDocument();
  });

  it("says, grouped too, when not every file found is listed", async () => {
    renderScreen(<Reports />, { path: "/reports?group=project", mock: { "reports.list": { ...list, total: list.reports.length + 5 } } });
    expect(await screen.findByText(`${list.reports.length} of ${list.reports.length + 5} files listed`)).toBeInTheDocument();
  });

  it("says the context hid them when no report of the kind is in the context's projects", async () => {
    useUi.setState({ context: { kind: "project", id: "/p/blog", name: "blog", projects: ["/p/blog"] }, filterToContext: true });
    renderScreen(<Reports />, { path: `/reports?group=project&kind=${encodeURIComponent("Command report")}`, mock: { "reports.list": list } });
    expect(await screen.findByText("No reports in blog")).toBeInTheDocument();
    expect(screen.getByText("1 report is in other projects; the header's context hides them.")).toBeInTheDocument();
  });

  it("says plainly when there are no reports at all", async () => {
    renderScreen(<Reports />, { path: "/reports", mock: { "reports.list": { ...list, reports: [], total: 0 } } });
    expect(await screen.findByText("No reports on this Mac yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Commands" })).toBeInTheDocument();
  });

  it("shows a problem with a retry when the list fails", async () => {
    renderScreen(<Reports />, {
      path: "/reports",
      mock: (c) => {
        if (c === "reports.list") throw new Error("disk went away");
        return {};
      },
    });
    expect(await screen.findByText("The report folders could not be read")).toBeInTheDocument();
    expect(screen.getByText("disk went away")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("names what the core could not read in full", async () => {
    renderScreen(<Reports />, { path: "/reports", mock: { "reports.list": { ...list, notes: [{ source: "Sandbox log", problem: "The folder is a link and was not read." }] } } });
    expect(await screen.findByText("The folder is a link and was not read.")).toBeInTheDocument();
  });
});

describe("Reports sources", () => {
  it("lists every kind with its state in words and the fix that leads to the right screen", async () => {
    renderScreen(<Reports />, { path: "/reports?view=sources", mock: { "reports.list": { ...list, sources: [...list.sources, ownHook] } } });
    const drift = (await screen.findByRole("link", { name: "Daily drift report" })).closest("tr")!;
    expect(within(drift).getByText("Not deployed")).toBeInTheDocument();
    expect(within(drift).getByText("0")).toBeInTheDocument();
    expect(within(drift).getByText(notDeployed.where)).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Also" })).not.toBeInTheDocument();
    expect(within(drift).getByText(notDeployed.fix!)).toBeInTheDocument();
    expect(within(drift).getByRole("link", { name: "Daily drift report" })).toHaveAttribute("href", "/reports?kind=Daily%20drift%20report");

    const gh = screen.getByRole("link", { name: "GitHub settings report" }).closest("tr")!;
    expect(within(gh).getByText("Empty")).toBeInTheDocument();
    const okRow = screen.getByRole("link", { name: "Command report" }).closest("tr")!;
    expect(within(okRow).getByText("Has files")).toBeInTheDocument();
    expect(within(okRow).getByRole("button", { name: "Show files Command report" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent).slice(0, 2)).toEqual(["Kind", "Suggested"]);
    // A governance hook is delivered from Configuration → Hooks; the button names it.
    expect(within(drift).getByRole("button", { name: "Deliver hook Daily drift report" })).toBeInTheDocument();
  });

  it("sends a governance hook to Configuration → Hooks, MacBolt's own to Agents, and a command report to Commands", async () => {
    const where: string[] = [];
    renderScreen(<Reports />, { path: "/reports?view=sources", mock: { "reports.list": { ...list, sources: [notDeployed, ownHook, empty] } } });
    for (const s of [notDeployed, ownHook, empty]) where.push(sourceSuggested(s).to!);
    expect(where).toEqual(["/config/hooks", "/agents?view=hooks", "/commands"]);
    expect(await screen.findByRole("button", { name: "Install hook Agent events" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Commands GitHub settings report" })).toBeInTheDocument();
  });
});

describe("Report record", () => {
  it("renders Markdown without its front matter and shows the front matter as fields with their source", async () => {
    const { calls } = renderScreen(<Reports />, { path: `/reports/${fmt.enc(cmd.id)}`, mock: { "reports.get": mdDetail } });
    expect(await screen.findByRole("heading", { level: 1, name: cmd.title })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "reports.get")?.args).toEqual({ path: cmd.id });
    expect(screen.getByRole("heading", { name: "List all branches" })).toBeInTheDocument();
    expect(screen.getByText("git branch -a")).toBeInTheDocument();
    expect(screen.queryByText(/^---/)).not.toBeInTheDocument();
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(crumbs).getByRole("link", { name: "Reports" })).toHaveAttribute("href", "/reports");
    expect(screen.getByRole("rowheader", { name: "date-created" })).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "Written" })).toBeInTheDocument();
    expect(screen.getByText("date-created in the front matter")).toBeInTheDocument();
    for (const h of ["Kind", "Project", "Size", "Format", "Producer", "Path"]) expect(screen.getByRole("rowheader", { name: h })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "shop" })[0]).toHaveAttribute("href", `/projects/${fmt.enc(cmd.project!)}`);
  });

  it("shows JSON lines as a table of their keys, with the raw lines behind a toggle", async () => {
    renderScreen(<Reports />, { path: `/reports/${fmt.enc(sandbox.id)}`, mock: { "reports.get": jsonlDetail } });
    expect(await screen.findByRole("columnheader", { name: "runtime" })).toBeInTheDocument();
    for (const h of ["Line", "at", "sandboxed", "project"]) expect(screen.getByRole("columnheader", { name: h })).toBeInTheDocument();
    expect(screen.getByText("codex")).toBeInTheDocument();
    expect(screen.getByText("not json")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show raw" }));
    expect(await screen.findByLabelText("File text")).toHaveTextContent('{"at":"2026-12-24T10:00:00Z","runtime":"codex"');
    expect(screen.queryByRole("columnheader", { name: "runtime" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show table" }));
    expect(await screen.findByRole("columnheader", { name: "runtime" })).toBeInTheDocument();
  });

  it("shows a plain text log without its terminal codes", async () => {
    const log: ReportDetail = { ...cmd, id: "/Users/me/x/launch.log", title: "launch.log", path: "~/x/launch.log", format: "text", text: "ready in 147ms\n\u001b[?25h\u001b[32mdone\u001b[0m\n", truncated: false, lines: 2, frontMatter: {} };
    renderScreen(<Reports />, { path: `/reports/${fmt.enc(log.id)}`, mock: { "reports.get": log } });
    const text = await screen.findByLabelText("File text");
    expect(text.textContent).toBe("ready in 147ms\ndone\n");
  });

  it("says when only part of the file is shown", async () => {
    renderScreen(<Reports />, { path: `/reports/${fmt.enc(sandbox.id)}`, mock: { "reports.get": { ...jsonlDetail, lines: 900 } } });
    expect(await screen.findByText("Showing the last 3 of 900 lines. Open it in the editor for the rest.")).toBeInTheDocument();
  });

  it("opens the file in the editor and shows it in Finder through their own commands", async () => {
    const { calls } = renderScreen(<Reports />, {
      path: `/reports/${fmt.enc(cmd.id)}`,
      mock: { "reports.get": mdDetail, "reports.open": { done: true, ok: true }, "reports.reveal": { done: true, ok: true } },
    });
    await screen.findByRole("heading", { level: 1, name: cmd.title });
    const header = screen.getByRole("banner");
    await userEvent.click(within(header).getByRole("button", { name: `Open in editor ${cmd.title}` }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "reports.open")?.args).toMatchObject({ path: cmd.id }));
    await userEvent.click(within(header).getByRole("button", { name: `Show in Finder ${cmd.title}` }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "reports.reveal")?.args).toMatchObject({ path: cmd.id }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows a problem when the core refuses a path it does not list", async () => {
    renderScreen(<Reports />, {
      path: `/reports/${fmt.enc("/etc/passwd")}`,
      mock: (c) => {
        if (c === "reports.get") throw new Error("MacBolt only reads reports it lists.");
        return {};
      },
    });
    expect(await screen.findByText("This report could not be read")).toBeInTheDocument();
    expect(screen.getByText("MacBolt only reads reports it lists.")).toBeInTheDocument();
  });
});

describe("Reports datasets and helpers", () => {
  it("describes the files and the sources, each row leading to its screen", () => {
    const files = datasets.find((d) => d.id === "reports.files")!;
    expect(files.rows(list)).toHaveLength(3);
    expect(files.dateField).toBe("when");
    expect(files.projectField).toBe("project");
    expect(files.detailTo?.(cmd as never)).toBe(`/reports/${fmt.enc(cmd.id)}`);
    const sources = datasets.find((d) => d.id === "reports.sources")!;
    expect(sources.rows(list)).toHaveLength(5);
    expect(sources.tone?.(notDeployed as never)).toBe("warn");
    expect(sources.detailTo?.(notDeployed as never)).toBe("/reports?kind=Daily%20drift%20report");
  });

  it("shows a front matter day as a day, not as midnight", () => {
    expect(whenText("2026-12-03T00:00:00-07:00")).not.toMatch(/12:00|00:00/);
    expect(whenText("2026-12-03T00:00:00-07:00")).toMatch(/2026/);
    expect(whenText("2026-12-24T16:00:32-07:00")).toBe(fmt.dateTime("2026-12-24T16:00:32-07:00"));
  });

  it("strips only a leading front matter block", () => {
    expect(withoutFrontMatter("---\na: 1\n---\n\n# Hi\n")).toBe("# Hi\n");
    expect(withoutFrontMatter("# Hi\n---\nx")).toBe("# Hi\n---\nx");
    expect(withoutFrontMatter("---\nnever closed")).toBe("---\nnever closed");
  });
});
