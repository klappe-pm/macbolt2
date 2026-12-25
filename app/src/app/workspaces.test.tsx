import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { renderScreen } from "@/test/render";
import { useUi, DEFAULT_LAYOUT, layoutOf } from "@/lib/store";
import { WorkspaceSwitcher, cleanLayout, savedId } from "./workspaces";

const saved = {
  version: 1,
  workspaces: [
    {
      id: "w1",
      name: "Morning review",
      layout: {
        sidebarCollapsed: true,
        sidebarWidth: 300,
        screen: "/inbox",
        closedGroups: ["Library"],
      },
      created: "2026-12-24T08:00:00Z",
      updated: "2026-12-24T08:00:00Z",
    },
    { id: "w2", name: "Deploy day", layout: { sidebarWidth: 180 } },
  ],
  last: "w1",
};

/** What a hand-edited workspaces.json can hold: a width out of range, keys that are not layout, keys that collide with store actions. */
const bad = {
  version: 1,
  workspaces: [
    {
      id: "bad",
      name: "Bad",
      layout: { sidebarWidth: 5000, toggleSidebar: "boom", theme: "zzz", closedGroups: "Library", context: { kind: "project", id: "/p/x" }, screen: "javascript:alert(1)" },
    },
  ],
};

const preview = (effect: string) => ({ preview: { effect, command: "boltctl workspaces.… ", destructive: true } });

beforeEach(() =>
  useUi.setState({
    ...DEFAULT_LAYOUT,
    workspaceId: null,
    workspaceName: null,
    dirty: false,
  }),
);

describe("a saved layout", () => {
  it("comes through key by key, with the right shape or the default, and the width within the handle's limits", () => {
    const clean = cleanLayout(bad.workspaces[0].layout);
    expect(clean).toEqual({ ...DEFAULT_LAYOUT, sidebarWidth: 420, screen: undefined });
    expect("toggleSidebar" in clean).toBe(false);
    expect("theme" in clean).toBe(false);
    expect(cleanLayout({ sidebarWidth: 12 }).sidebarWidth).toBe(140);
    expect(cleanLayout(null)).toEqual({ ...DEFAULT_LAYOUT, screen: undefined });
    expect(cleanLayout({ context: { kind: "space", id: "shop", name: "Shop", projects: ["/p/a", 7] } }).context).toEqual({ kind: "space", id: "shop", name: "Shop", projects: ["/p/a"] });
    expect(cleanLayout({ splits: { "/running": { a: 30, b: "x" } }, tables: { t: { order: ["a"], widths: { a: 120 } } } })).toMatchObject({
      splits: { "/running": { a: 30 } },
      tables: { t: { order: ["a"], widths: { a: 120 } } },
    });
    expect(cleanLayout(saved.workspaces[0].layout)).toMatchObject({ sidebarCollapsed: true, sidebarWidth: 300, screen: "/inbox", closedGroups: ["Library"] });
  });

  it("knows every key the store saves, so a new Layout key cannot be dropped on a switch unnoticed", () => {
    expect(Object.keys(cleanLayout({})).sort()).toEqual(Object.keys(layoutOf(useUi.getState())).sort());
  });
});

describe("the workspace switcher", () => {
  it("lists the saved workspaces with the help line", async () => {
    renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": saved } });
    await userEvent.click(screen.getByRole("button", { name: /Workspace: No workspace/ }));
    expect(await screen.findByText("Morning review")).toBeInTheDocument();
    expect(screen.getByText("Deploy day")).toBeInTheDocument();
    expect(screen.getByText(/A workspace is how this window is arranged/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  it("switching applies the layout and opens the workspace's screen", async () => {
    renderScreen(<WorkspaceSwitcher />, {
      mock: { "workspaces.list": saved },
      path: "/today",
      route: "/today",
    });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Morning review" }));
    const s = useUi.getState();
    expect(s.workspaceId).toBe("w1");
    expect(s.workspaceName).toBe("Morning review");
    expect(s.sidebarCollapsed).toBe(true);
    expect(s.sidebarWidth).toBe(300);
    expect(s.closedGroups).toEqual(["Library"]);
    expect(s.dirty).toBe(false);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("switching to a hand-edited workspace cannot break the store", async () => {
    renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": bad }, path: "/today", route: "/today" });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Bad" }));
    const s = useUi.getState();
    expect(s.workspaceId).toBe("bad");
    expect(s.sidebarWidth).toBe(420);
    expect(s.closedGroups).toEqual([]);
    expect(s.context).toBeNull();
    expect(typeof s.toggleSidebar).toBe("function");
    expect(s.theme === "light" || s.theme === "dark").toBe(true);
    s.toggleSidebar();
    expect(useUi.getState().sidebarCollapsed).toBe(true);
    // No screen was named that starts with "/", so the window stays where it is.
    expect(screen.queryByTestId("elsewhere")).not.toBeInTheDocument();
  });

  it("Save sends the current arrangement under the loaded workspace and marks it saved", async () => {
    useUi.setState({
      workspaceId: "w1",
      workspaceName: "Morning review",
      sidebarWidth: 240,
    });
    useUi.getState().toggleGroup("Live"); // dirty now
    expect(useUi.getState().dirty).toBe(true);
    // The core answers a preview first; the page then confirms, and only the confirmed call writes.
    const { calls } = renderScreen(<WorkspaceSwitcher />, {
      mock: {
        "workspaces.list": saved,
        "workspaces.save": (args: Record<string, unknown>) =>
          args.confirm
            ? { done: true, ok: true, message: "Saved Morning review", workspace: { id: "w1", name: "Morning review" } }
            : { preview: { effect: "Saves the workspace “Morning review”.", command: "boltctl workspaces.save …", destructive: false }, workspace: { id: "w1" } },
      },
      path: "/running",
      route: "/running",
    });
    expect(screen.getByTestId("workspace-dirty")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", {
        name: /Workspace: Morning review, with unsaved changes/,
      }),
    );
    await userEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "workspaces.save")).toHaveLength(2));
    const [first, save] = calls.filter((c) => c.cmd === "workspaces.save");
    expect(first.args.confirm).toBeUndefined();
    expect(save.args.confirm).toBe(true);
    expect(save.args.id).toBe("w1");
    expect(save.args.name).toBe("Morning review");
    const layout = save.args.layout as {
      sidebarWidth: number;
      closedGroups: string[];
      screen: string;
    };
    expect(layout.sidebarWidth).toBe(240);
    expect(layout.closedGroups).toEqual(["Live"]);
    expect(layout.screen).toBe("/running");
    await waitFor(() => expect(useUi.getState().dirty).toBe(false));
  });

  it("Save as new workspace sends no id and takes the id the core answers with", async () => {
    const { calls } = renderScreen(<WorkspaceSwitcher />, {
      mock: {
        "workspaces.list": saved,
        "workspaces.save": {
          done: true,
          ok: true,
          workspace: { id: "w9", name: "Evening" },
        },
      },
      path: "/today",
      route: "/today",
    });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    const submit = await screen.findByRole("button", { name: "Save as new workspace" });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute("title", "Type a name first");
    await userEvent.type(screen.getByLabelText("Name for the new workspace"), "Evening");
    expect(submit).toBeEnabled();
    expect(submit).not.toHaveAttribute("title");
    await userEvent.click(submit);
    await waitFor(() => expect(calls.some((c) => c.cmd === "workspaces.save")).toBe(true));
    const save = calls.find((c) => c.cmd === "workspaces.save")!;
    expect(save.args.id).toBeUndefined();
    expect(save.args.name).toBe("Evening");
    await waitFor(() => expect(useUi.getState().workspaceId).toBe("w9"));
    expect(useUi.getState().workspaceName).toBe("Evening");
  });

  it("keeps the typed name when the core refuses the save", async () => {
    renderScreen(<WorkspaceSwitcher />, {
      mock: {
        "workspaces.list": saved,
        "workspaces.save": { done: true, ok: false, message: "There is already a workspace named Deploy day." },
      },
    });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.type(await screen.findByLabelText("Name for the new workspace"), "Deploy day");
    await userEvent.click(screen.getByRole("button", { name: "Save as new workspace" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByLabelText("Name for the new workspace")).toHaveValue("Deploy day");
    expect(useUi.getState().workspaceId).toBeNull();
  });

  it("a workspace's options offer Rename, Duplicate and Delete; Duplicate goes through the core", async () => {
    const { calls } = renderScreen(<WorkspaceSwitcher />, {
      mock: {
        "workspaces.list": saved,
        "workspaces.duplicate": { done: true, ok: true },
      },
    });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Options for Deploy day" }));
    expect(screen.getByRole("button", { name: "Rename" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "workspaces.duplicate")?.args.id).toBe("w2"));
  });

  it("renaming the current workspace changes the header name but does not call the arrangement saved", async () => {
    useUi.setState({ workspaceId: "w2", workspaceName: "Deploy day", dirty: true });
    renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": saved, "workspaces.rename": { done: true, ok: true } } });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Options for Deploy day" }));
    const input = screen.getByLabelText("New name for Deploy day");
    await userEvent.clear(input);
    await userEvent.type(input, "Release day");
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(useUi.getState().workspaceName).toBe("Release day"));
    expect(useUi.getState().workspaceId).toBe("w2");
    expect(useUi.getState().dirty).toBe(true);
  });

  it("Delete asks first, with the command, and only the confirmed call deletes", async () => {
    useUi.setState({ workspaceId: "w2", workspaceName: "Deploy day", sidebarWidth: 180 });
    const { calls } = renderScreen(<WorkspaceSwitcher />, {
      mock: {
        "workspaces.list": saved,
        "workspaces.delete": (args: Record<string, unknown>) => (args.confirm ? { done: true, ok: true } : preview("Deletes the workspace “Deploy day”.")),
      },
    });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Options for Deploy day" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete?" });
    expect(dialog).toHaveTextContent("Deletes the workspace “Deploy day”.");
    expect(calls.filter((c) => c.cmd === "workspaces.delete")).toHaveLength(1);
    expect(useUi.getState().workspaceId).toBe("w2");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "workspaces.delete")).toHaveLength(2));
    expect(calls.filter((c) => c.cmd === "workspaces.delete")[1].args).toEqual({ id: "w2", confirm: true });
    // The window keeps its arrangement, but under no workspace.
    await waitFor(() => expect(useUi.getState().workspaceId).toBeNull());
    expect(useUi.getState().workspaceName).toBeNull();
    expect(useUi.getState().sidebarWidth).toBe(180);
  });

  it("says when there is nothing saved yet", async () => {
    renderScreen(<WorkspaceSwitcher />, {
      mock: { "workspaces.list": { version: 1, workspaces: [] } },
    });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    expect(await screen.findByText(/No saved workspaces yet/)).toBeInTheDocument();
  });

  it("says when the loaded workspace was deleted elsewhere, and offers Save as new instead of Save", async () => {
    useUi.setState({ workspaceId: "gone", workspaceName: "Gone", dirty: true });
    renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": saved } });
    const trigger = await screen.findByRole("button", { name: /Workspace: No workspace \(Gone was deleted\)/ });
    expect(trigger).toHaveAccessibleName(/Save as new or switch/);
    expect(screen.queryByTestId("workspace-dirty")).not.toBeInTheDocument();
    await userEvent.click(trigger);
    expect(await screen.findByText(/Gone was deleted; save the arrangement as a new one below/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save as new workspace" })).toBeInTheDocument();
  });

  it("saves the screen with its filters", async () => {
    useUi.setState({ workspaceId: "w1", workspaceName: "Morning review" });
    useUi.getState().toggleGroup("Live");
    const { calls } = renderScreen(<WorkspaceSwitcher />, {
      mock: {
        "workspaces.list": saved,
        "workspaces.save": (args: Record<string, unknown>) =>
          args.confirm ? { done: true, ok: true, workspace: { id: "w1" } } : { ...preview("Saves the workspace."), workspace: { id: "w1" } },
      },
      path: "/drift?state=missing",
      route: "/drift",
    });
    await userEvent.click(screen.getByRole("button", { name: /Workspace: Morning review/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "workspaces.save").length).toBeGreaterThan(0));
    const layout = calls.filter((c) => c.cmd === "workspaces.save").at(-1)!.args.layout as { screen: string };
    expect(layout.screen).toBe("/drift?state=missing");
  });

  it("says the unsaved state in words, not only with a dot", async () => {
    useUi.setState({ workspaceId: "w1", workspaceName: "Morning review" });
    useUi.getState().toggleGroup("Live");
    renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": saved } });
    const button = await screen.findByRole("button", { name: /with unsaved changes/ });
    expect(within(button).getByText("unsaved")).toBeInTheDocument();
  });

  it("does not call the workspace unsaved when the sidebar width did not change", () => {
    useUi.setState({ workspaceId: "w1", workspaceName: "Morning review", sidebarWidth: 200, dirty: false });
    const { setSidebarWidth } = useUi.getState();
    setSidebarWidth(200);
    expect(useUi.getState().dirty).toBe(false);
    useUi.setState({ sidebarWidth: 420 });
    setSidebarWidth(900);
    expect(useUi.getState().dirty).toBe(false);
    setSidebarWidth(300);
    expect(useUi.getState()).toMatchObject({ sidebarWidth: 300, dirty: true });
  });

  it("names the file and the fix when the workspaces cannot be read", async () => {
    renderScreen(<WorkspaceSwitcher />, {
      mock: (cmd) => {
        if (cmd === "workspaces.list") throw new Error("/d/ui/workspaces.json is not valid JSON: EOF while parsing a list at line 2 column 0");
        return {};
      },
    });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    expect(await screen.findByText(/workspaces\.json is not valid JSON/)).toBeInTheDocument();
    expect(screen.getByText(/Fix or remove that file/)).toBeInTheDocument();
    expect(screen.queryByText(/Saving one will try again/)).not.toBeInTheDocument();
  });

  it("reads the saved id from either shape of answer", () => {
    expect(savedId({ done: true, workspace: { id: "a" } })).toBe("a");
    expect(savedId({ done: true, id: "b" })).toBe("b");
    expect(savedId({ done: true })).toBeUndefined();
  });
});

describe("switching away from unsaved changes", () => {
  const dirtyMorning = () => {
    useUi.setState({ workspaceId: "w1", workspaceName: "Morning review", sidebarWidth: 300 });
    useUi.getState().toggleGroup("Live"); // dirty now
  };

  it("asks first, and Cancel keeps everything as it was", async () => {
    dirtyMorning();
    const { calls } = renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": saved } });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Deploy day" }));
    const dialog = await screen.findByRole("dialog", { name: "Switch to Deploy day?" });
    expect(dialog).toHaveTextContent("Morning review has unsaved changes");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const s = useUi.getState();
    expect(s.workspaceId).toBe("w1");
    expect(s.closedGroups).toEqual(["Live"]);
    expect(s.dirty).toBe(true);
    expect(calls.some((c) => c.cmd === "workspaces.save")).toBe(false);
  });

  it("can switch without saving", async () => {
    dirtyMorning();
    renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": saved } });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Deploy day" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Switch without saving" }));
    await waitFor(() => expect(useUi.getState().workspaceId).toBe("w2"));
    const s = useUi.getState();
    expect(s.sidebarWidth).toBe(180);
    expect(s.closedGroups).toEqual([]);
    expect(s.dirty).toBe(false);
  });

  it("can save to the current workspace and then switch", async () => {
    dirtyMorning();
    const { calls } = renderScreen(<WorkspaceSwitcher />, {
      mock: { "workspaces.list": saved, "workspaces.save": { done: true, ok: true, workspace: { id: "w1", name: "Morning review" } } },
      path: "/running",
      route: "/running",
    });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Deploy day" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Save and switch" }));
    await waitFor(() => expect(useUi.getState().workspaceId).toBe("w2"));
    const save = calls.find((c) => c.cmd === "workspaces.save")!;
    expect(save.args.id).toBe("w1");
    expect((save.args.layout as { closedGroups: string[]; screen: string }).closedGroups).toEqual(["Live"]);
    expect((save.args.layout as { screen: string }).screen).toBe("/running");
    expect(useUi.getState().sidebarWidth).toBe(180);
  });

  it("picking the loaded workspace again offers Save, which keeps the window as it is, or Discard, which goes back to the saved arrangement", async () => {
    dirtyMorning();
    const { calls } = renderScreen(<WorkspaceSwitcher />, {
      mock: { "workspaces.list": saved, "workspaces.save": { done: true, ok: true, workspace: { id: "w1", name: "Morning review" } } },
    });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Morning review" }));
    let dialog = await screen.findByRole("dialog", { name: "Back to Morning review as saved?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "workspaces.save")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // Saved, not reverted: the list's stale copy of w1 (closedGroups empty) was not applied over the new arrangement.
    let s = useUi.getState();
    expect(s.workspaceId).toBe("w1");
    expect(s.closedGroups).toEqual(["Live"]);
    expect(s.dirty).toBe(false);
    useUi.getState().toggleGroup("Changes"); // dirty again
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Morning review" }));
    dialog = await screen.findByRole("dialog", { name: "Back to Morning review as saved?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Discard changes" }));
    s = useUi.getState();
    expect(s.closedGroups).toEqual(["Library"]);
    expect(s.dirty).toBe(false);
    expect(calls.filter((c) => c.cmd === "workspaces.save")).toHaveLength(1);
  });

  it("asks when the loaded workspace was deleted elsewhere: it can be saved as a new one first", async () => {
    useUi.setState({ workspaceId: "gone", workspaceName: "Gone", dirty: true });
    const { calls } = renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": saved } });
    await screen.findByRole("button", { name: /Gone was deleted/ });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Deploy day" }));
    const dialog = await screen.findByRole("dialog", { name: "Switch to Deploy day?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Switch anyway" }));
    await waitFor(() => expect(useUi.getState().workspaceId).toBe("w2"));
    expect(calls.some((c) => c.cmd === "workspaces.save")).toBe(false);
  });

  it("asks when no workspace is loaded and the arrangement changed: Cancel keeps it, Switch anyway drops it", async () => {
    useUi.getState().toggleGroup("Live"); // dirty, with no workspace to save to
    renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": saved } });
    await userEvent.click(screen.getByRole("button", { name: /Workspace: No workspace/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Deploy day" }));
    let dialog = await screen.findByRole("dialog", { name: "Switch to Deploy day?" });
    expect(dialog).toHaveTextContent("not saved as a workspace");
    expect(within(dialog).getByRole("button", { name: "Save as a workspace first" })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(useUi.getState().workspaceId).toBe(null);
    expect(useUi.getState().closedGroups).toEqual(["Live"]);
    await userEvent.click(screen.getByRole("button", { name: /Workspace: No workspace/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Deploy day" }));
    dialog = await screen.findByRole("dialog", { name: "Switch to Deploy day?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Switch anyway" }));
    await waitFor(() => expect(useUi.getState().workspaceId).toBe("w2"));
    expect(useUi.getState().closedGroups).toEqual([]);
  });

  it("with no workspace loaded, Save as a workspace first opens the menu on the name field for a new one", async () => {
    useUi.getState().toggleGroup("Live");
    renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": saved } });
    await userEvent.click(screen.getByRole("button", { name: /Workspace: No workspace/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Deploy day" }));
    const dialog = await screen.findByRole("dialog", { name: "Switch to Deploy day?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Save as a workspace first" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name for the new workspace" })).toHaveFocus());
    expect(useUi.getState().workspaceId).toBe(null);
    expect(useUi.getState().closedGroups).toEqual(["Live"]);
  });

  it("does not ask when nothing changed", async () => {
    renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": saved } });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Switch to Deploy day" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(useUi.getState().workspaceId).toBe("w2");
  });
});

describe("the current workspace in the open menu", () => {
  it("has Rename, Duplicate and Delete one click away, through the same actions as each row's options", async () => {
    useUi.setState({ workspaceId: "w2", workspaceName: "Deploy day", sidebarWidth: 180 });
    const { calls } = renderScreen(<WorkspaceSwitcher />, {
      mock: {
        "workspaces.list": saved,
        "workspaces.duplicate": { done: true, ok: true },
        "workspaces.rename": { done: true, ok: true },
        "workspaces.delete": (args: Record<string, unknown>) => (args.confirm ? { done: true, ok: true } : preview("Deletes the workspace “Deploy day”.")),
      },
    });
    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    const strip = await screen.findByRole("group", { name: "Manage Deploy day" });
    expect(within(strip).getByRole("button", { name: "Rename Deploy day" })).toBeDisabled();
    await userEvent.click(within(strip).getByRole("button", { name: "Duplicate Deploy day" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "workspaces.duplicate")?.args.id).toBe("w2"));

    await userEvent.click(screen.getByRole("button", { name: /Workspace:/ }));
    const again = await screen.findByRole("group", { name: "Manage Deploy day" });
    const input = within(again).getByLabelText("New name for Deploy day, the current workspace");
    await userEvent.clear(input);
    await userEvent.type(input, "Release day");
    await userEvent.click(within(again).getByRole("button", { name: "Rename Deploy day" }));
    await waitFor(() => expect(useUi.getState().workspaceName).toBe("Release day"));
    expect(calls.find((c) => c.cmd === "workspaces.rename")?.args).toEqual({ id: "w2", name: "Release day" });

    const strip3 = await screen.findByRole("group", { name: "Manage Release day" });
    await userEvent.click(within(strip3).getByRole("button", { name: "Delete Release day" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete?" });
    expect(useUi.getState().workspaceId).toBe("w2");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(useUi.getState().workspaceId).toBeNull());
    expect(useUi.getState().sidebarWidth).toBe(180);
  });

  it("is not there without a loaded workspace", async () => {
    renderScreen(<WorkspaceSwitcher />, { mock: { "workspaces.list": saved } });
    await userEvent.click(screen.getByRole("button", { name: /Workspace: No workspace/ }));
    expect(await screen.findByText("Deploy day")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /Manage/ })).not.toBeInTheDocument();
  });
});
