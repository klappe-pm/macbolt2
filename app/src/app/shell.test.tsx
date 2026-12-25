import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { Route, Routes, useLocation } from "react-router-dom";
import { renderScreen } from "@/test/render";
import { Page, resetPageFocusForTests } from "@/components/bolt/page";
import { Toaster } from "@/components/ui/sonner";
import { Palette, STARTER_VIEWS, Shell, paletteScore, paletteViews, parentFolder } from "./shell";
import { STARTER_IDS } from "@/routes/views/types";
import { useUi } from "@/lib/store";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));

const hits = {
  results: [
    {
      kind: "Pull request",
      title: "New parser",
      detail: "calc #7",
      to: "/pulls/me%2Fcalc%237",
    },
  ],
  total: 1,
};

describe("find", () => {
  it("matches the words shown, not the folder behind them", () => {
    expect(paletteScore("dsm-nav\nproject /p/shared-wt/dsm-nav", "shared")).toBe(0);
    expect(paletteScore("shared-components\nproject /p/x", "shared comp")).toBeGreaterThan(0);
    expect(paletteScore("To-dos\nscreen", "todos")).toBe(1);
  });

  it("lists what the core found, also when the typed text is not in the title, and opens it", async () => {
    const setOpen = vi.fn();
    const { calls } = renderScreen(<Palette open setOpen={setOpen} />, {
      mock: { "overview.search": hits },
      path: "/",
      route: "/",
    });
    await userEvent.type(screen.getByPlaceholderText(/Find anything/), "feat/branch");
    expect(await screen.findByText("New parser")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "overview.search").map((c) => c.args.q)).toContain("feat/branch");
    expect(calls.filter((c) => c.cmd === "overview.search").length).toBeLessThan(4);
    await userEvent.click(screen.getByText("New parser"));
    expect(setOpen).toHaveBeenCalledWith(false);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("still finds screens, and does not search for one letter", async () => {
    const { calls } = renderScreen(<Palette open setOpen={() => {}} />, {
      mock: { "overview.search": hits },
      path: "/",
      route: "/",
    });
    await userEvent.type(screen.getByPlaceholderText(/Find anything/), "d");
    await waitFor(() => expect(screen.getByText("Drift")).toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 300));
    expect(calls.some((c) => c.cmd === "overview.search")).toBe(false);
  });

  it("says when the core found more than it sent", async () => {
    renderScreen(<Palette open setOpen={() => {}} />, {
      mock: { "overview.search": { ...hits, total: 108 } },
      path: "/",
      route: "/",
    });
    await userEvent.type(screen.getByPlaceholderText(/Find anything/), "bolt");
    expect(await screen.findByText("Showing 1 of 108. Type more to narrow it.")).toBeInTheDocument();
  });

  it("tells apart projects that share a name by their folder", async () => {
    renderScreen(<Palette open setOpen={() => {}} />, {
      mock: {
        "overview.search": { results: [], total: 0 },
        "projects.list": {
          projects: [
            { id: "/Users/me/projects/active/resources", name: "resources", path: "/Users/me/projects/active/resources" },
            { id: "/Users/me/projects/resources", name: "resources", path: "/Users/me/projects/resources" },
            { id: "/Users/me/projects/calc", name: "calc", path: "/Users/me/projects/calc" },
          ],
        },
      },
      path: "/",
      route: "/",
    });
    // Once under "Open a project" and once under "Set the context".
    expect(await screen.findAllByText("~/projects/active")).toHaveLength(2);
    expect(screen.getAllByText("~/projects")).toHaveLength(2);
    expect(parentFolder("/Users/me/projects/calc")).toBe("~/projects");
    expect(parentFolder("/opt/x/")).toBe("/opt");
  });
});

describe("the header", () => {
  beforeEach(() =>
    useUi.setState({
      workspaceId: null,
      workspaceName: null,
      dirty: false,
      sidebarCollapsed: false,
      sidebarWidth: 200,
    }),
  );

  it("shows the workspace, the inspector button and the find box, and folds the workspace label to its icon under md", async () => {
    renderScreen(<Shell />, { path: "/today" });
    expect(screen.getByRole("button", { name: /Workspace: No workspace/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Inspect this screen" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Find anything" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Set a context/ })).toBeInTheDocument();
    // Under md the labels fold to icons so the band keeps one line at 390px.
    expect(screen.getByText("No workspace")).toHaveClass("max-md:hidden");
  });

  it("opens the Inspector with Command-I and from its button", async () => {
    renderScreen(<Shell />, { path: "/running" });
    await userEvent.keyboard("{Meta>}i{/Meta}");
    const heading = await screen.findByRole("heading", { name: "Inspector" });
    expect(heading).toBeInTheDocument();
    // Focus moves into the sheet, so the keyboard is not left on the page behind it.
    await waitFor(() => expect(heading).toHaveFocus());
    await userEvent.keyboard("{Meta>}i{/Meta}");
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Inspector" })).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Inspect this screen" }));
    expect(await screen.findByRole("heading", { name: "Inspector" })).toBeInTheDocument();
  });

  it("gives the sidebar its saved width and a resize handle", () => {
    useUi.setState({ sidebarWidth: 260 });
    const { container } = renderScreen(<Shell />, { path: "/today" });
    const aside = container.querySelector("aside");
    expect(aside).toHaveStyle({ width: "260px" });
    expect(aside).toHaveClass("relative");
    expect(screen.getByRole("separator", { name: "Resize the sidebar" })).toBeInTheDocument();
  });

  it("cycles the look: light, dark, then match the Mac", async () => {
    useUi.setState({ themeChoice: "light", theme: "light" });
    renderScreen(<Shell />, { path: "/today" });
    await userEvent.click(screen.getByRole("button", { name: "Use the dark look" }));
    expect(useUi.getState().themeChoice).toBe("dark");
    await userEvent.click(screen.getByRole("button", { name: "Match the Mac" }));
    expect(useUi.getState().themeChoice).toBe("system");
    expect(screen.getByRole("button", { name: "Use the light look" })).toHaveAttribute("title", "Use the light look");
  });

  it("lists the saved workspaces under Switch workspace in the palette", async () => {
    const mock = {
      "workspaces.list": {
        version: 1,
        workspaces: [{ id: "w1", name: "Morning review", layout: { screen: "/inbox" } }],
      },
    };
    renderScreen(<Palette open setOpen={() => {}} />, {
      mock,
      path: "/",
      route: "/",
    });
    expect(await screen.findByText("Switch workspace")).toBeInTheDocument();
    await userEvent.click(screen.getByText("Morning review"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
    expect(useUi.getState().workspaceName).toBe("Morning review");
  });

  it("asks before a palette switch loses unsaved changes to the loaded workspace", async () => {
    useUi.setState({ workspaceId: "w2", workspaceName: "Deploy day" });
    useUi.getState().toggleGroup("Live"); // dirty now
    renderScreen(<Shell />, {
      path: "/today",
      mock: {
        "workspaces.list": {
          version: 1,
          workspaces: [
            { id: "w1", name: "Morning review", layout: { screen: "/inbox" } },
            { id: "w2", name: "Deploy day", layout: {} },
          ],
        },
      },
    });
    await userEvent.keyboard("{Meta>}k{/Meta}");
    await userEvent.click(await screen.findByText("Morning review"));
    const dialog = await screen.findByRole("dialog", { name: "Switch to Morning review?" });
    expect(dialog).toHaveTextContent("Deploy day has unsaved changes");
    expect(useUi.getState().workspaceId).toBe("w2");
    await userEvent.click(within(dialog).getByRole("button", { name: "Switch without saving" }));
    await waitFor(() => expect(useUi.getState().workspaceId).toBe("w1"));
    expect(useUi.getState().closedGroups).toEqual([]);
  });
});

describe("a saved context", () => {
  beforeEach(() => useUi.setState({ context: null }));

  it("is cleared, and said so, when its project is no longer on this Mac", async () => {
    useUi.setState({ context: { kind: "project", id: "/p/gone", name: "gone", projects: ["/p/gone"] } });
    renderScreen(
      <>
        <Shell />
        <Toaster />
      </>,
      { path: "/today", mock: { "projects.list": { projects: [{ id: "/p/here", name: "here", path: "/p/here" }] } } },
    );
    await waitFor(() => expect(useUi.getState().context).toBeNull());
    expect(await screen.findByText("The context gone no longer exists; cleared.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Set a context/ })).toBeInTheDocument();
  });

  it("follows a space that was renamed or given more projects, without marking the workspace unsaved", async () => {
    useUi.setState({ dirty: false, context: { kind: "space", id: "s1", name: "Old", projects: ["/p/a"] } });
    renderScreen(<Shell />, {
      path: "/today",
      mock: { "spaces.list": { spaces: [{ id: "s1", name: "New", projects: ["/p/a", "/p/b"] }] } },
    });
    await waitFor(() => expect(useUi.getState().context?.projects).toEqual(["/p/a", "/p/b"]));
    expect(useUi.getState().context?.name).toBe("New");
    expect(useUi.getState().dirty).toBe(false);
    expect(await screen.findByRole("button", { name: /Context: New/ })).toBeInTheDocument();
  });

  it("says how many more the picker holds than it lists", async () => {
    const projects = Array.from({ length: 85 }, (_, i) => ({ id: `/p/p${i}`, name: `p${i}`, path: `/p/p${i}` }));
    renderScreen(<Shell />, { path: "/today", mock: { "projects.list": { projects } } });
    await userEvent.click(screen.getByRole("button", { name: /Set a context/ }));
    expect(await screen.findByText("5 more: type to find them.")).toBeInTheDocument();
  });

  it("stays while its own list has not answered", async () => {
    useUi.setState({ context: { kind: "space", id: "shop", name: "Shop", projects: ["/p/a", "/p/b"] } });
    renderScreen(<Shell />, {
      path: "/today",
      mock: (cmd) => {
        if (cmd === "spaces.list") throw new Error("could not read");
        if (cmd === "projects.list") return { projects: [] };
        return {};
      },
    });
    await screen.findByRole("button", { name: /Context: Shop/ });
    await new Promise((r) => setTimeout(r, 150));
    expect(useUi.getState().context?.id).toBe("shop");
  });
});

describe("the bell", () => {
  const notice = { id: "drift:1", kind: "Drift", title: "A rule file drifted", detail: "rules/safety.md", tone: "warn", to: "/drift" };
  const later = { id: "pr:7", kind: "Pull request", title: "Review asked: New parser", projectName: "calc", to: "/pulls/7" };

  afterEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (document as { hidden?: boolean }).hidden;
    vi.mocked(invoke).mockClear();
  });

  it("works from the keyboard, and puts a notice away for good or for a day", async () => {
    const { calls } = renderScreen(<Shell />, {
      path: "/today",
      mock: { "overview.notifications": { items: [notice], notes: [] }, "overview.dismiss": { done: true, ok: true } },
    });
    const bell = await screen.findByRole("button", { name: "1 things need you" });
    await userEvent.click(bell);
    const row = await screen.findByRole("link", { name: "A rule file drifted" });
    await waitFor(() => expect(row).toHaveFocus());
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Dismiss" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(calls.find((c) => c.cmd === "overview.dismiss")?.args).toEqual({ id: "drift:1" }));
    expect(screen.queryByTestId("elsewhere")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Snooze a day" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "overview.dismiss").at(-1)?.args).toEqual({ id: "drift:1", hours: 24 }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("link", { name: "A rule file drifted" })).not.toBeInTheDocument());
    expect(bell).toHaveFocus();
  });

  it("leaves the focus on the opened screen's heading after a row is picked", async () => {
    resetPageFocusForTests();
    renderScreen(
      <Routes>
        <Route element={<Shell />}>
          <Route path="/today" element={<Page title="Today">t</Page>} />
          <Route path="/drift" element={<Page title="Drift">d</Page>} />
        </Route>
      </Routes>,
      { path: "/today", mock: { "overview.notifications": { items: [notice], notes: [] } } },
    );
    await userEvent.click(await screen.findByRole("button", { name: "1 things need you" }));
    await userEvent.click(await screen.findByRole("link", { name: "A rule file drifted" }));
    const heading = await screen.findByRole("heading", { name: "Drift" });
    await new Promise((r) => setTimeout(r, 30));
    expect(heading).toHaveFocus();
  });

  it("hides Dismiss and Snooze for a notice with no id", async () => {
    renderScreen(<Shell />, { path: "/today", mock: { "overview.notifications": { items: [{ ...notice, id: "" }], notes: [] } } });
    await userEvent.click(await screen.findByRole("button", { name: "1 things need you" }));
    await screen.findByText("A rule file drifted");
    expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
  });

  it("tells macOS once about each new notice while the window is away, not about what was already there", async () => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    let items: Record<string, unknown>[] = [notice];
    renderScreen(<Shell />, {
      path: "/today",
      mock: { "overview.notifications": () => ({ items, notes: [] }), "overview.dismiss": { done: true, ok: true } },
    });
    await screen.findByRole("button", { name: "1 things need you" });
    expect(invoke).not.toHaveBeenCalled();
    items = [notice, later];
    // A change refreshes the overview, which brings the new notice in.
    await userEvent.click(screen.getByRole("button", { name: "1 things need you" }));
    await userEvent.click(await screen.findByRole("button", { name: "Snooze a day" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("notify", { title: "Review asked: New parser", body: "calc" }));
    await screen.findByRole("button", { name: "2 things need you" });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("stays quiet about what a slow source brings at startup", async () => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    let answer: Record<string, unknown> = { items: [notice], notes: [{ problem: "still reading" }] };
    renderScreen(<Shell />, {
      path: "/today",
      mock: { "overview.notifications": () => answer, "overview.dismiss": { done: true, ok: true } },
    });
    await screen.findByRole("button", { name: "1 things need you" }, { timeout: 15000 });
    answer = { items: [notice, later], notes: [] };
    // The partial answer asks again in a moment; that fuller answer only seeds what was already waiting.
    await screen.findByRole("button", { name: "2 things need you" }, { timeout: 15000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(invoke).not.toHaveBeenCalled();
  }, 60000);

  it("tells macOS again when a notice leaves and comes back", async () => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    let items: Record<string, unknown>[] = [later];
    renderScreen(<Shell />, {
      path: "/today",
      mock: { "overview.notifications": () => ({ items, notes: [] }), "overview.dismiss": { done: true, ok: true } },
    });
    const snooze = async (count: number) => {
      await userEvent.click(await screen.findByRole("button", { name: `${count} things need you` }, { timeout: 15000 }));
      await userEvent.click((await screen.findAllByRole("button", { name: "Snooze a day" }, { timeout: 15000 }))[0]);
      await userEvent.keyboard("{Escape}");
    };
    await screen.findByRole("button", { name: "1 things need you" }, { timeout: 15000 });
    items = [later, notice];
    await snooze(1);
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1), { timeout: 15000 });
    items = [later];
    await snooze(2);
    await screen.findByRole("button", { name: "1 things need you" }, { timeout: 15000 });
    items = [later, notice];
    await snooze(1);
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2), { timeout: 15000 });
    expect(invoke).toHaveBeenLastCalledWith("notify", { title: "A rule file drifted", body: "rules/safety.md" });
  }, 60000);
});

describe("the palette's actions and sub-screens", () => {
  const saved = {
    version: 1,
    workspaces: [
      { id: "w1", name: "Morning review", layout: { screen: "/inbox" } },
      { id: "w2", name: "Deploy day", layout: {} },
    ],
  };
  beforeEach(() => useUi.setState({ workspaceId: null, workspaceName: null, dirty: false, context: null, filterToContext: true }));

  it("switches to a workspace the search found, instead of opening a screen", async () => {
    const setOpen = vi.fn();
    renderScreen(<Palette open setOpen={setOpen} />, {
      path: "/",
      route: "/",
      mock: {
        "workspaces.list": saved,
        "overview.search": { results: [{ kind: "Workspace", title: "Morning review", detail: "Workspace", to: "/views?workspace=w1" }], total: 1 },
      },
    });
    await userEvent.type(screen.getByPlaceholderText(/Find anything/), "zzmorning");
    await userEvent.click(await screen.findByText("Morning review", { selector: "span" }));
    await waitFor(() => expect(useUi.getState().workspaceId).toBe("w1"));
    expect(setOpen).toHaveBeenCalledWith(false);
    // Its saved screen opens, as with the Switch workspace group.
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("offers the sub-screens: the Agents timeline, Reports sources, the Usage tabs", async () => {
    renderScreen(<Palette open setOpen={() => {}} />, { path: "/", route: "/" });
    await userEvent.type(screen.getByPlaceholderText(/Find anything/), "timeline");
    expect(await screen.findByText("Agents: Timeline")).toBeInTheDocument();
    await userEvent.clear(screen.getByPlaceholderText(/Find anything/));
    await userEvent.type(screen.getByPlaceholderText(/Find anything/), "sources");
    expect(await screen.findByText("Reports: Sources")).toBeInTheDocument();
    await userEvent.clear(screen.getByPlaceholderText(/Find anything/));
    await userEvent.type(screen.getByPlaceholderText(/Find anything/), "usage models");
    await userEvent.click(await screen.findByText("Usage: Models"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("deletes the current workspace through the same preview and confirm as the header", async () => {
    useUi.setState({ workspaceId: "w2", workspaceName: "Deploy day" });
    const { calls } = renderScreen(<Shell />, {
      path: "/today",
      mock: {
        "workspaces.list": saved,
        "workspaces.delete": (args: Record<string, unknown>) =>
          args.confirm ? { done: true, ok: true } : { preview: { effect: "Deletes the workspace “Deploy day”.", command: "workspaces.delete", destructive: true } },
      },
    });
    await userEvent.keyboard("{Meta>}k{/Meta}");
    await userEvent.click(await screen.findByText("Delete workspace…"));
    const dialog = await screen.findByRole("dialog", { name: "Delete?" });
    expect(dialog).toHaveTextContent("Deletes the workspace “Deploy day”.");
    expect(useUi.getState().workspaceId).toBe("w2");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "workspaces.delete")[1]?.args).toEqual({ id: "w2", confirm: true }));
    await waitFor(() => expect(useUi.getState().workspaceId).toBeNull());
  });

  it("has no current-workspace actions while none is loaded, but always Save as new", async () => {
    renderScreen(<Palette open setOpen={() => {}} />, { path: "/", route: "/", mock: { "workspaces.list": saved } });
    expect(await screen.findByText("Save as new workspace…")).toBeInTheDocument();
    expect(screen.queryByText("Delete workspace…")).not.toBeInTheDocument();
    expect(screen.queryByText("Save workspace")).not.toBeInTheDocument();
  });

  it("opens New view, the Inspector, the hook's tab, and toggles the theme", async () => {
    useUi.setState({ themeChoice: "light", theme: "light" });
    const onInspect = vi.fn();
    renderScreen(<Palette open setOpen={() => {}} onInspect={onInspect} />, { path: "/", route: "/" });
    await userEvent.click(screen.getByText("Open the Inspector"));
    expect(onInspect).toHaveBeenCalled();
    await userEvent.click(screen.getByText("Toggle theme"));
    expect(useUi.getState().themeChoice).toBe("dark");
    await userEvent.click(screen.getByText("Install the hook"));
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("New view goes to an empty view", async () => {
    renderScreen(
      <Routes>
        <Route path="/" element={<Palette open setOpen={() => {}} />} />
        <Route path="/views/new" element={<div data-testid="new-view" />} />
      </Routes>,
      { path: "/", route: "*" },
    );
    await userEvent.click(screen.getByText("New view"));
    expect(await screen.findByTestId("new-view")).toBeInTheDocument();
  });

  it("saves and duplicates the current workspace through the core", async () => {
    useUi.setState({ workspaceId: "w2", workspaceName: "Deploy day", dirty: true });
    const { calls } = renderScreen(<Shell />, {
      path: "/today",
      mock: { "workspaces.list": saved, "workspaces.save": { done: true, ok: true, workspace: { id: "w2", name: "Deploy day" } }, "workspaces.duplicate": { done: true, ok: true } },
    });
    await userEvent.keyboard("{Meta>}k{/Meta}");
    await userEvent.click(await screen.findByText("Save workspace"));
    await waitFor(() => expect(calls.find((c) => c.cmd === "workspaces.save")?.args).toMatchObject({ id: "w2", name: "Deploy day" }));
    await waitFor(() => expect(useUi.getState().dirty).toBe(false));
    await userEvent.keyboard("{Meta>}k{/Meta}");
    await userEvent.click(await screen.findByText("Duplicate workspace"));
    await waitFor(() => expect(calls.find((c) => c.cmd === "workspaces.duplicate")?.args.id).toBe("w2"));
  });

  it("Save as new opens the header menu with its name field ready", async () => {
    renderScreen(<Shell />, { path: "/today", mock: { "workspaces.list": saved } });
    await userEvent.keyboard("{Meta>}k{/Meta}");
    await userEvent.click(await screen.findByText("Save as new workspace…"));
    const field = await screen.findByLabelText("Name for the new workspace");
    await waitFor(() => expect(field).toHaveFocus());
  });

  it("says so when a workspace the search found is no longer saved", async () => {
    renderScreen(
      <>
        <Palette open setOpen={() => {}} />
        <Toaster />
      </>,
      {
      path: "/",
      route: "/",
      mock: {
        "workspaces.list": saved,
        "overview.search": { results: [{ kind: "Workspace", title: "Old desk", detail: "Workspace", to: "/views?workspace=w9" }], total: 1 },
      },
    },
    );
    await userEvent.type(screen.getByPlaceholderText(/Find anything/), "old desk");
    await userEvent.click(await screen.findByText("Old desk"));
    expect(await screen.findByText("The workspace Old desk is no longer saved.")).toBeInTheDocument();
    expect(screen.queryByTestId("elsewhere")).not.toBeInTheDocument();
  });

  it("Rename opens the header menu with the name field ready", async () => {
    useUi.setState({ workspaceId: "w2", workspaceName: "Deploy day" });
    renderScreen(<Shell />, { path: "/today", mock: { "workspaces.list": saved } });
    await userEvent.keyboard("{Meta>}k{/Meta}");
    await userEvent.click(await screen.findByText("Rename workspace…"));
    const field = await screen.findByLabelText("New name for Deploy day, the current workspace");
    await waitFor(() => expect(field).toHaveFocus());
  });
});

describe("the This context only switch", () => {
  const calc = { kind: "project" as const, id: "/p/calc", name: "calc", projects: ["/p/calc"] };

  it("is only there with a context set, and flips the same setting the tables read", async () => {
    useUi.setState({ context: null, filterToContext: true });
    const { unmount } = renderScreen(<Shell />, { path: "/today" });
    expect(screen.queryByRole("button", { name: "This context only" })).not.toBeInTheDocument();
    unmount();
    useUi.setState({ context: calc, filterToContext: true });
    renderScreen(<Shell />, { path: "/today", mock: { "projects.list": { projects: [{ id: "/p/calc", name: "calc" }] } } });
    const toggle = screen.getByRole("button", { name: "This context only" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    // Under md it folds to its icon, so the band keeps one line at 390px.
    expect(screen.getByText("This context only")).toHaveClass("max-md:hidden");
    await userEvent.click(toggle);
    expect(useUi.getState().filterToContext).toBe(false);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    useUi.setState({ context: null });
  });
});

describe("the palette's agents and views", () => {
  function Where() {
    const { pathname, search } = useLocation();
    return <div data-testid="where">{pathname + search}</div>;
  }
  const withWhere = (
    <>
      <Palette open setOpen={() => {}} />
      <Where />
    </>
  );

  it("Start an agent opens the Agents screen's start dialog", async () => {
    renderScreen(withWhere, { path: "/today" });
    await userEvent.type(screen.getByPlaceholderText(/Find anything/), "start an agent");
    await userEvent.click(await screen.findByText("Start an agent"));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/agents?start=1"));
  });

  it("lists the saved views and the starters, each opening its page", async () => {
    renderScreen(withWhere, { path: "/today", mock: { "views.list": { views: [{ id: "v-1", name: "Ship week", rows: [] }] } } });
    const group = (await screen.findByText("Ship week")).closest("[cmdk-group]") as HTMLElement;
    expect(within(group).getByText("Views")).toBeInTheDocument();
    expect(within(group).getByText("Drift and health")).toBeInTheDocument();
    await userEvent.click(within(group).getByText("Ship week"));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/views/v-1"));
  });

  it("lists each starter once, under the name the core gives while nothing is saved", () => {
    const views = paletteViews([{ id: "default-running", name: "Running now" }]);
    expect(views.map((v) => v.id)).toEqual(["default-agents", "default-costs", "default-drift", "default-running"]);
    expect(views.find((v) => v.id === "default-running")?.name).toBe("Running now");
    expect(paletteViews(undefined).every((v) => v.starter)).toBe(true);
  });

  it("lists the same starters the Views screen does", () => {
    expect(STARTER_VIEWS.map((v) => v.id)).toEqual(STARTER_IDS);
  });
});
