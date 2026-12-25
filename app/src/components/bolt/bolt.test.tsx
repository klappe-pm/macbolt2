import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useUi } from "@/lib/store";
import { dec, enc } from "@/lib/format";
import { renderScreen } from "@/test/render";
import { DataTable, FieldTable } from ".";
import { ActionButton } from "./primitives";
import { Page, activeTab } from "./page";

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

  it("reads an id back, also one with a percent sign that the router already decoded", () => {
    expect(dec(enc("/p/my app"))).toBe("/p/my app");
    expect(dec("50% done")).toBe("50% done");
  });
});
