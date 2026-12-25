import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUi } from "@/lib/store";
import { dec, enc } from "@/lib/format";
import { renderScreen } from "@/test/render";
import { DataTable, FieldTable } from ".";
import { ActionButton, Loading, Problem, ScreenBoundary } from "./primitives";
import { Page, activeTab, resetPageFocusForTests } from "./page";

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("shared parts", () => {
  it("picks the tab whose query matches, and the plain one otherwise", () => {
    const tabs = [{ to: "/projects", label: "Active" }, { to: "/projects?state=all", label: "All" }];
    expect(activeTab(tabs, "/projects", "")?.label).toBe("Active");
    expect(activeTab(tabs, "/projects", "?state=all&q=x")?.label).toBe("All");
    expect(activeTab(tabs, "/projects", "?state=other")?.label).toBe("Active");
    expect(activeTab(tabs, "/projects/x", "")).toBeUndefined();
  });

  it("marks only the current tab", () => {
    renderScreen(<Page title="P" tabs={[{ to: "/p", label: "One" }, { to: "/p?v=2", label: "Two" }]}>x</Page>, { path: "/p?v=2", route: "/p" });
    expect(screen.getByRole("link", { name: "Two" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "One" })).not.toHaveAttribute("aria-current");
  });

  it("only rows that lead somewhere are clickable", () => {
    renderScreen(<DataTable rows={["a", "b"]} rowKey={(r) => r} columns={[{ key: "n", header: "Name", value: (r) => r }]} rowTo={(r) => (r === "a" ? "/a" : undefined)} />);
    expect(screen.getByRole("row", { name: "a" })).toHaveClass("cursor-pointer");
    expect(screen.getByRole("row", { name: "b" })).not.toHaveClass("cursor-pointer");
    expect(screen.getByRole("row", { name: "b" })).not.toHaveAttribute("tabindex");
  });

  it("leaves out a column marked hideBlank until a row has a value for it", () => {
    const columns = [{ key: "n", header: "Name", value: (r: { n: string; due?: string }) => r.n }, { key: "d", header: "Due", value: (r: { n: string; due?: string }) => r.due, hideBlank: true }];
    const first = renderScreen(<DataTable rows={[{ n: "a" }]} rowKey={(r) => r.n} columns={columns} />);
    expect(screen.queryByRole("columnheader", { name: "Due" })).not.toBeInTheDocument();
    first.unmount();
    renderScreen(<DataTable rows={[{ n: "a" }, { n: "b", due: "2027-01-01" }]} rowKey={(r) => r.n} columns={columns} />);
    expect(screen.getByRole("columnheader", { name: "Due" })).toBeInTheDocument();
  });

  it("a field may repeat when its rows have keys", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    renderScreen(<FieldTable rows={[{ key: "1", field: "Folder", value: "a" }, { key: "2", field: "Folder", value: "b" }]} />);
    expect(screen.getAllByRole("rowheader", { name: "Folder" })).toHaveLength(2);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("onDone runs after the change happened, not after a dry run", async () => {
    const onDone = vi.fn();
    let answer: object = { dryRun: true, preview: { effect: "", command: "x", destructive: false } };
    const { calls } = renderScreen(<ActionButton action={{ label: "Save", kind: "change", cmd: "x.save" }} onDone={onDone} />, { mock: { "x.save": () => answer } });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "x.save")).toHaveLength(2));
    expect(onDone).not.toHaveBeenCalled();
    answer = { done: true, ok: true, id: "7" };
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ id: "7" })));
  });

  it("reads an id back as the router decoded it, never decoding it a second time", () => {
    // useParams has already undone enc(): what dec is given is the id itself.
    expect(dec("/p/my app")).toBe("/p/my app");
    expect(dec("50% done")).toBe("50% done");
    expect(dec("a%41b")).toBe("a%41b");
    expect(dec("/Users/me/My%20Notes.md")).toBe("/Users/me/My%20Notes.md");
    expect(dec(undefined)).toBe("");
  });
});

describe("when a screen breaks", () => {
  it("shows the problem with a way to try again and a way to Today, instead of a blank window", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    let broken = true;
    function Boom() {
      if (broken) throw new Error("kaput");
      return <div>all well</div>;
    }
    renderScreen(
      <ScreenBoundary>
        <Boom />
      </ScreenBoundary>,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("This screen hit a problem");
    expect(alert).toHaveTextContent("kaput");
    expect(screen.getByRole("link", { name: "Go to Today" })).toHaveAttribute("href", "#/today");
    broken = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("all well")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    quiet.mockRestore();
  });

  it("clears the fault when the route changes", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    function Screen() {
      const { pathname } = useLocation();
      return (
        <>
          <Link to="/ok">leave</Link>
          <ScreenBoundary resetKey={pathname}>
            <Boom when={pathname === "/bad"} />
          </ScreenBoundary>
        </>
      );
    }
    function Boom({ when }: { when: boolean }) {
      if (when) throw new Error("kaput");
      return <div>all well</div>;
    }
    renderScreen(<Screen />, { path: "/bad" });
    expect(screen.getByRole("alert")).toHaveTextContent("kaput");
    await userEvent.click(screen.getByRole("link", { name: "leave" }));
    expect(screen.getByText("all well")).toBeInTheDocument();
    quiet.mockRestore();
  });
});

describe("loading", () => {
  afterEach(() => vi.useRealTimers());

  it("says when reading takes longer than it should", () => {
    vi.useFakeTimers();
    render(<Loading what="Reading your projects" />);
    expect(screen.getByRole("status")).toHaveTextContent("Reading your projects…");
    expect(screen.queryByText(/Still reading/)).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(8_100));
    expect(screen.getByText("Still reading… this can take a while the first time.")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(22_000));
    expect(screen.getByText(/Taking longer than usual: 30 s so far/)).toBeInTheDocument();
    expect(screen.queryByText(/Still reading/)).not.toBeInTheDocument();
  });
});

describe("page", () => {
  beforeEach(() => resetPageFocusForTests());

  it("names the window after the screen and moves focus to the heading when the route changes", async () => {
    function Screen() {
      const { pathname } = useLocation();
      return (
        <Page title={pathname === "/b" ? "Beta" : "Alpha"}>
          <Link to="/b">next</Link>
          <Link to="/a?x=1">same screen, other view</Link>
        </Page>
      );
    }
    renderScreen(<Screen />, { path: "/a" });
    expect(document.title).toBe("Alpha · MacBolt 2");
    expect(screen.getByRole("heading", { name: "Alpha" })).toHaveFocus();
    await userEvent.click(screen.getByRole("link", { name: "same screen, other view" }));
    expect(screen.getByRole("link", { name: "same screen, other view" })).toHaveFocus();
    await userEvent.click(screen.getByRole("link", { name: "next" }));
    expect(document.title).toBe("Beta · MacBolt 2");
    expect(screen.getByRole("heading", { name: "Beta" })).toHaveFocus();
  });
});

describe("problems", () => {
  it("offers the way out beside Try again", async () => {
    const retry = vi.fn();
    renderScreen(<Problem error={new Error("gh is not signed in")} retry={retry} action={{ label: "Open Accounts", kind: "nav", to: "/accounts" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("gh is not signed in");
    expect(screen.getByRole("button", { name: "Open Accounts" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalled();
  });
});

