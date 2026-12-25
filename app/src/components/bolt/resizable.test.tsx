import { useState, type MutableRefObject } from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupImperativeHandle, GroupProps } from "react-resizable-panels";
import { DEFAULT_LAYOUT, useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { SidebarResizeHandle } from "@/app/sidebar-resize";
import { Split } from "./page";
import { ResizableGroup, ResizableHandle, ResizablePanel } from "./resizable";

// The real library renders; this only lets a test reach the props the wrapper hands to Group and
// watch the imperative setLayout calls the wrapper makes.
const groupProps = vi.hoisted(() => ({ current: null as GroupProps | null }));
const setLayout = vi.hoisted(() => vi.fn());
vi.mock("react-resizable-panels", async (importOriginal) => {
  const real = await importOriginal<typeof import("react-resizable-panels")>();
  const Group = (props: GroupProps) => {
    groupProps.current = props;
    const groupRef = (handle: GroupImperativeHandle | null) => {
      const target = props.groupRef as MutableRefObject<GroupImperativeHandle | null> | undefined;
      if (!target) return;
      target.current = handle && {
        getLayout: () => handle.getLayout(),
        setLayout: (layout) => {
          setLayout(layout);
          return handle.setLayout(layout);
        },
      };
    };
    return <real.Group {...props} groupRef={groupRef} />;
  };
  return { ...real, Group };
});

const realMatchMedia = window.matchMedia;
/** Makes the window report `wide` for the Split's query and nothing else. */
function pretendWidth(wide: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: wide && q.includes("1280px"),
    media: q,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

function Counter() {
  const [n, set] = useState(0);
  return <button onClick={() => set(n + 1)}>count {n}</button>;
}

beforeEach(() => {
  groupProps.current = null;
  setLayout.mockClear();
  useUi.setState({ ...DEFAULT_LAYOUT, workspaceId: null, workspaceName: null, dirty: false });
});
afterEach(() => {
  window.matchMedia = realMatchMedia;
});

describe("ResizableGroup", () => {
  it("renders both panels and a labelled separator the keyboard can reach", () => {
    renderScreen(
      <ResizableGroup id="/x">
        <ResizablePanel id="a">first</ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="b">second</ResizablePanel>
      </ResizableGroup>,
    );
    expect(screen.getByText("first")).toBeInTheDocument();
    expect(screen.getByText("second")).toBeInTheDocument();
    const handle = screen.getByRole("separator", { name: "Resize" });
    expect(handle).toHaveAttribute("tabindex", "0");
    expect(handle).toHaveAttribute("aria-orientation");
  });

  it("saves the layout the person dragged to under its id, and marks the workspace unsaved", () => {
    renderScreen(
      <ResizableGroup id="/projects/x">
        <ResizablePanel id="a">a</ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="b">b</ResizablePanel>
      </ResizableGroup>,
    );
    act(() => {
      groupProps.current?.onLayoutChanged?.({ a: 55, b: 45 }, { isUserInteraction: true, requestedLayout: { a: 60, b: 40 } });
    });
    // The requested layout is what the person asked for; the validated one may be squeezed by a minimum size.
    expect(useUi.getState().splits["/projects/x"]).toEqual({ a: 60, b: 40 });
    expect(useUi.getState().dirty).toBe(true);
    // Its own save is not pushed back into the library.
    expect(setLayout).not.toHaveBeenCalled();
  });

  it("does not save a layout the library computed on its own, so a visit leaves the workspace saved", () => {
    renderScreen(
      <ResizableGroup id="/today">
        <ResizablePanel id="a">a</ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="b">b</ResizablePanel>
      </ResizableGroup>,
    );
    groupProps.current?.onLayoutChanged?.({ a: 70, b: 30 }, { isUserInteraction: false });
    expect(useUi.getState().splits["/today"]).toBeUndefined();
    expect(useUi.getState().dirty).toBe(false);
  });

  it("starts from the saved layout", () => {
    useUi.setState({ splits: { "/s": { a: 20, b: 80 } } });
    renderScreen(
      <ResizableGroup id="/s">
        <ResizablePanel id="a">a</ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="b">b</ResizablePanel>
      </ResizableGroup>,
    );
    expect(groupProps.current?.defaultLayout).toEqual({ a: 20, b: 80 });
  });

  it.each([
    ["null", { a: null, b: 50 }],
    ["a string", { a: "50", b: 50 }],
    ["percent strings", { a: "70%", b: "30%" }],
    ["NaN", { a: NaN, b: NaN }],
    ["an empty object", {}],
    ["an array", [70, 30]],
    ["a string instead of an object", "70/30"],
  ])("ignores a saved layout the library cannot take: %s", (_name, bad) => {
    useUi.setState({ splits: { "/bad": bad as unknown as Record<string, number> } });
    renderScreen(
      <ResizableGroup id="/bad">
        <ResizablePanel id="a" minSize="360px">a</ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="b" minSize="340px" defaultSize="30%">b</ResizablePanel>
      </ResizableGroup>,
    );
    expect(screen.getByText("a")).toBeInTheDocument();
    expect(groupProps.current?.defaultLayout).toBeUndefined();
  });

  it("keeps what is inside the panels when the workspace is first saved", () => {
    renderScreen(
      <ResizableGroup id="/x">
        <ResizablePanel id="a"><Counter /></ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="b">b</ResizablePanel>
      </ResizableGroup>,
    );
    fireEvent.click(screen.getByRole("button"));
    const group = document.querySelector("[data-group]");
    act(() => useUi.getState().markSaved("w1", "W"));
    expect(screen.getByRole("button")).toHaveTextContent("count 1");
    expect(document.querySelector("[data-group]")).toBe(group);
    act(() => useUi.getState().applyWorkspace(null, null, {}));
    expect(screen.getByRole("button")).toHaveTextContent("count 1");
  });

  it("moves to the sizes a workspace holds for it in place, without marking the workspace unsaved", () => {
    useUi.setState({ workspaceId: "w1", workspaceName: "W", splits: { "/x": { a: 20, b: 80 } } });
    renderScreen(
      <ResizableGroup id="/x">
        <ResizablePanel id="a"><Counter /></ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="b">b</ResizablePanel>
      </ResizableGroup>,
    );
    fireEvent.click(screen.getByRole("button"));
    const group = document.querySelector("[data-group]");
    // A drag, then the person discards the change by picking the same workspace again.
    act(() => {
      groupProps.current?.onLayoutChanged?.({ a: 50, b: 50 }, { isUserInteraction: true });
    });
    expect(useUi.getState().dirty).toBe(true);
    expect(setLayout).not.toHaveBeenCalled();
    act(() => useUi.getState().applyWorkspace("w1", "W", { splits: { "/x": { a: 20, b: 80 } } }));
    expect(setLayout).toHaveBeenCalledTimes(1);
    expect(setLayout).toHaveBeenLastCalledWith({ a: 20, b: 80 });
    expect(document.querySelector("[data-group]")).toBe(group);
    expect(screen.getByRole("button")).toHaveTextContent("count 1");
    expect(useUi.getState().dirty).toBe(false);
    expect(useUi.getState().splits["/x"]).toEqual({ a: 20, b: 80 });
  });

  it("goes back to the reset layout when the applied workspace holds nothing for it", () => {
    useUi.setState({ splits: { "/x": { a: 20, b: 80 } } });
    renderScreen(
      <ResizableGroup id="/x" resetLayout={{ a: 70, b: 30 }}>
        <ResizablePanel id="a"><Counter /></ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="b">b</ResizablePanel>
      </ResizableGroup>,
    );
    fireEvent.click(screen.getByRole("button"));
    const group = document.querySelector("[data-group]");
    act(() => useUi.getState().applyWorkspace("w2", "Other", {}));
    expect(setLayout).toHaveBeenLastCalledWith({ a: 70, b: 30 });
    expect(document.querySelector("[data-group]")).toBe(group);
    expect(screen.getByRole("button")).toHaveTextContent("count 1");
    expect(useUi.getState().dirty).toBe(false);
  });

  it("starts again from the panels' defaults when there is no reset layout and nothing saved", () => {
    useUi.setState({ splits: { "/x": { a: 20, b: 80 } } });
    renderScreen(
      <ResizableGroup id="/x">
        <ResizablePanel id="a">a</ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="b" defaultSize="30%">b</ResizablePanel>
      </ResizableGroup>,
    );
    const group = document.querySelector("[data-group]");
    act(() => useUi.getState().applyWorkspace("w2", "Other", {}));
    expect(setLayout).not.toHaveBeenCalled();
    expect(document.querySelector("[data-group]")).not.toBe(group);
    expect(groupProps.current?.defaultLayout).toBeUndefined();
    expect(useUi.getState().dirty).toBe(false);
  });

  it("grows with the page instead of clipping it", () => {
    renderScreen(
      <ResizableGroup id="/g">
        <ResizablePanel id="a">a</ResizablePanel>
      </ResizableGroup>,
    );
    const group = document.querySelector("[data-group]") as HTMLElement;
    expect(group.style.height).toBe("auto");
    expect(group.style.overflow).toBe("visible");
  });
});

describe("Split", () => {
  it("stacks the side column under the main one on a narrow window", () => {
    pretendWidth(false);
    renderScreen(<Split main={<p>Main</p>} side={<p>Side</p>} />);
    expect(screen.getByText("Main")).toBeInTheDocument();
    expect(screen.getByText("Side").parentElement).toHaveClass("border-t-2");
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });

  it("puts a draggable rule between the columns on a wide window and saves under the screen's path", () => {
    pretendWidth(true);
    renderScreen(<Split main={<p>Main</p>} side={<p>Side</p>} />, { path: "/projects/x", route: "/projects/:id" });
    expect(screen.getByText("Main")).toBeInTheDocument();
    expect(screen.getByText("Side")).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: "Resize the side column" })).toBeInTheDocument();
    expect(groupProps.current?.id).toBe("/projects/x");
    act(() => {
      groupProps.current?.onLayoutChanged?.({ "split-main": 50, "split-side": 50 }, { isUserInteraction: true });
    });
    expect(useUi.getState().splits["/projects/x"]).toEqual({ "split-main": 50, "split-side": 50 });
  });

  it("goes back to the 30% side column when a workspace without an entry for the screen is applied", () => {
    pretendWidth(true);
    useUi.setState({ splits: { "/projects/x": { "split-main": 50, "split-side": 50 } } });
    renderScreen(<Split main={<Counter />} side="s" />, { path: "/projects/x", route: "/projects/:id" });
    fireEvent.click(screen.getByRole("button"));
    act(() => useUi.getState().applyWorkspace("w2", "Other", {}));
    expect(setLayout).toHaveBeenLastCalledWith({ "split-main": 70, "split-side": 30 });
    expect(screen.getByRole("button")).toHaveTextContent("count 1");
  });

  it("starts again from the default when the record changes on the same route, and keeps each record's sizes apart", () => {
    pretendWidth(true);
    useUi.setState({ splits: { "/projects/a": { "split-main": 50, "split-side": 50 } } });
    let setId: (id: string) => void = () => {};
    function Host() {
      const [id, set] = useState("/projects/a");
      setId = set;
      return <Split id={id} main="m" side="s" />;
    }
    renderScreen(<Host />);
    expect(groupProps.current?.defaultLayout).toEqual({ "split-main": 50, "split-side": 50 });
    const a = document.querySelector("[data-group]");
    act(() => setId("/projects/b"));
    expect(groupProps.current?.id).toBe("/projects/b");
    expect(groupProps.current?.defaultLayout).toBeUndefined();
    // A new group, not the old one with the old sizes.
    expect(document.querySelector("[data-group]")).not.toBe(a);
    expect(useUi.getState().splits["/projects/b"]).toBeUndefined();
  });

  it("uses the id it is given over the path", () => {
    pretendWidth(true);
    renderScreen(<Split id="project-detail" main="m" side="s" />, { path: "/projects/y" });
    expect(groupProps.current?.id).toBe("project-detail");
  });
});

describe("SidebarResizeHandle", () => {
  function mount() {
    renderScreen(
      <aside className="relative" style={{ width: useUi.getState().sidebarWidth }}>
        <SidebarResizeHandle />
      </aside>,
    );
    return screen.getByRole("separator", { name: "Resize the sidebar" });
  }

  it("moves 8px with the arrow keys and stops at the ends", () => {
    useUi.setState({ sidebarWidth: 410 });
    const handle = mount();
    handle.focus();
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(useUi.getState().sidebarWidth).toBe(418);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(useUi.getState().sidebarWidth).toBe(420);
    fireEvent.keyDown(handle, { key: "Home" });
    expect(useUi.getState().sidebarWidth).toBe(140);
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(useUi.getState().sidebarWidth).toBe(140);
    fireEvent.keyDown(handle, { key: "End" });
    expect(useUi.getState().sidebarWidth).toBe(420);
    expect(handle).toHaveAttribute("aria-valuenow", "420");
    expect(handle).toHaveAttribute("aria-valuemin", "140");
    expect(handle).toHaveAttribute("aria-valuemax", "420");
  });

  it("follows the pointer from where the drag began, within the limits", () => {
    useUi.setState({ sidebarWidth: 200 });
    const handle = mount();
    fireEvent.pointerDown(handle, { clientX: 200, button: 0, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 260, pointerId: 1 });
    expect(useUi.getState().sidebarWidth).toBe(260);
    fireEvent.pointerMove(handle, { clientX: 900, pointerId: 1 });
    expect(useUi.getState().sidebarWidth).toBe(420);
    fireEvent.pointerMove(handle, { clientX: -500, pointerId: 1 });
    expect(useUi.getState().sidebarWidth).toBe(140);
    fireEvent.pointerUp(handle, { clientX: -500, pointerId: 1 });
    // After the pointer is up, moving it does nothing.
    fireEvent.pointerMove(handle, { clientX: 300, pointerId: 1 });
    expect(useUi.getState().sidebarWidth).toBe(140);
  });

  it("turns the sidebar's fold animation off only while dragging", () => {
    const handle = mount();
    const aside = handle.parentElement as HTMLElement;
    fireEvent.pointerDown(handle, { clientX: 200, button: 0, pointerId: 1 });
    expect(aside.style.transition).toBe("none");
    expect(handle).toHaveAttribute("data-resizing");
    fireEvent.pointerUp(handle, { clientX: 220, pointerId: 1 });
    expect(aside.style.transition).toBe("");
    expect(handle).not.toHaveAttribute("data-resizing");
  });

  it("gives the fold animation back if it goes away mid-drag", () => {
    let hide: () => void = () => {};
    function Host() {
      const [open, setOpen] = useState(true);
      hide = () => setOpen(false);
      return (
        <aside data-testid="aside" className="relative transition-[width]" style={{ width: 200 }}>
          {open ? <SidebarResizeHandle /> : null}
        </aside>
      );
    }
    renderScreen(<Host />);
    fireEvent.pointerDown(screen.getByRole("separator"), { clientX: 200, button: 0, pointerId: 1 });
    const aside = screen.getByTestId("aside");
    expect(aside.style.transition).toBe("none");
    act(() => hide());
    expect(aside.style.transition).toBe("");
  });

  it("goes back to 200 on a double-click", async () => {
    useUi.setState({ sidebarWidth: 333 });
    const handle = mount();
    await userEvent.dblClick(handle);
    expect(useUi.getState().sidebarWidth).toBe(200);
  });
});
