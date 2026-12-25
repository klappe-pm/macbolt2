import { act, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderScreen } from "@/test/render";
import { call } from "@/lib/api";
import { Inspector, belongs, screenOf } from "./inspector";
import { useUi } from "@/lib/store";

const prime = () => {
  const calls: { cmd: string; args: Record<string, unknown> }[] = [];
  window.__BOLT_MOCK__ = (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "running.list") return { servers: [{ port: 1420 }], agents: [] };
    if (cmd === "projects.get") return { name: "calc" };
    if (cmd === "broken.read") throw new Error("the file is missing");
    return {};
  };
  return calls;
};

// CodeMirror measures text with ranges; jsdom has none of this. Give it empty measurements so the read-only editors mount quietly.
const noRects = () =>
  ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator],
  }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () =>
  ({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    toJSON: () => ({}),
  }) as DOMRect;

beforeEach(() => {
  vi.restoreAllMocks();
});

const rec = (cmd: string, args: Record<string, unknown>) => ({ seq: 1, cmd, args, at: 0, ms: 1, ok: true, answer: null });

describe("what the Inspector knows about a screen", () => {
  it("reads the domains and the id from the path", () => {
    expect(screenOf("/running")).toEqual({ domains: ["running"], id: undefined });
    expect(screenOf("/projects/%2Fp%2Fcalc")).toEqual({ domains: ["projects"], id: "/p/calc" });
    expect(screenOf("/")).toEqual({ domains: [], id: undefined });
    // The id is the last segment, so the three- and four-segment screens name the right thing.
    expect(screenOf("/components/projects/%2Fp%2Fcalc")).toEqual({ domains: ["components", "ds"], id: "/p/calc" });
    expect(screenOf("/usage/days/2026-12-24")).toEqual({ domains: ["usage"], id: "2026-12-24" });
    expect(screenOf("/config/item/skills/review")).toEqual({ domains: ["config"], id: "review" });
    expect(screenOf("/today")).toEqual({ domains: ["today", "overview", "sessions"], id: undefined });
    expect(screenOf("/jobs/nightly")).toEqual({ domains: ["jobs", "running"], id: "nightly" });
  });

  it("keeps the calls of the screen's domains, or those whose arguments name its id", () => {
    expect(belongs(rec("running.list", {}), screenOf("/running"))).toBe(true);
    expect(belongs(rec("overview.counts", {}), screenOf("/running"))).toBe(false);
    expect(belongs(rec("overview.today", {}), screenOf("/today"))).toBe(true);
    expect(belongs(rec("git.status", { project: "/p/calc" }), screenOf("/projects/%2Fp%2Fcalc"))).toBe(true);
    expect(belongs(rec("ds.project", { project: "/p/calc" }), screenOf("/components/projects/%2Fp%2Fcalc"))).toBe(true);
    expect(belongs(rec("inspect.open", { path: "/p/calc/src/main.rs" }), screenOf("/projects/%2Fp%2Fcalc"))).toBe(true);
    expect(belongs(rec("usage.day", { day: "2026-12-24" }), screenOf("/usage/days/2026-12-24"))).toBe(true);
    expect(belongs(rec("config.list", { kinds: ["skills", "rules"] }), screenOf("/config/item/skills/review"))).toBe(true);
    // A word that is merely inside a value is not the id: "projects" is in every path under ~/projects.
    expect(belongs(rec("spaces.list", { root: "/Users/me/projects" }), screenOf("/components/projects/%2Fp%2Fother"))).toBe(false);
    expect(belongs(rec("git.status", { project: "/p/calculator" }), screenOf("/projects/%2Fp%2Fcalc"))).toBe(false);
  });

  it("keeps every call sent while the screen was open, so a view shows its panels' calls", () => {
    const on = (cmd: string, path?: string) => ({ ...rec(cmd, {}), path });
    const view = "/views/v%2Fone";
    // A panel's command is under another domain, and its arguments do not name the view: the path finds it.
    expect(belongs(on("running.list", "/views/v%2Fone"), screenOf(view), view)).toBe(true);
    expect(belongs(on("costs.summary", "/views/v/one"), screenOf(view), view)).toBe(true);
    expect(belongs(on("running.list", "/views/other"), screenOf(view), view)).toBe(false);
    // What only the window reads is not the screen's; what a panel can show (the projects, the workspaces) is, on a view.
    expect(belongs(on("overview.counts", view), screenOf(view), view)).toBe(false);
    expect(belongs(on("workspaces.list", view), screenOf(view), view)).toBe(true);
    expect(belongs(on("projects.list", view), screenOf(view), view)).toBe(true);
    // Elsewhere the window's polls stay out of a screen's list.
    expect(belongs(on("overview.notifications", "/running"), screenOf("/running"), "/running")).toBe(false);
    expect(belongs(on("projects.list", "/running"), screenOf("/running"), "/running")).toBe(false);
    // A call recorded with no path falls back to the domains.
    expect(belongs(on("views.get"), screenOf(view), view)).toBe(true);
  });

  it("knows the other domains Today, Yesterday and Dependencies read", () => {
    expect(belongs(rec("sessions.resume", {}), screenOf("/today"))).toBe(true);
    expect(belongs(rec("sessions.new", {}), screenOf("/yesterday"))).toBe(true);
    expect(belongs(rec("ds.status", {}), screenOf("/dependencies"))).toBe(true);
    expect(belongs(rec("overview.notifications", {}), screenOf("/inbox"))).toBe(true);
  });
});

describe("the Inspector", () => {
  it("lists a recorded call newest first, filtered to this screen, with Show all", async () => {
    prime();
    await call("overview.counts");
    await call("running.list");
    renderScreen(<Inspector open setOpen={() => {}} />, {
      path: "/running",
      route: "/running",
    });
    expect(await screen.findByRole("heading", { name: "Inspector" })).toBeInTheDocument();
    expect(screen.getByText("/running")).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Recent calls" });
    expect(table).toHaveTextContent("running.list");
    expect(table).not.toHaveTextContent("overview.counts");
    await userEvent.click(screen.getByLabelText(/Show all/));
    expect(screen.getByRole("table", { name: "Recent calls" })).toHaveTextContent("overview.counts");
  });

  it("starts with focus on its title, and each row is a button that says whether it is open", async () => {
    prime();
    await call("running.list");
    renderScreen(<Inspector open setOpen={() => {}} />, { path: "/running", route: "/running" });
    const heading = await screen.findByRole("heading", { name: "Inspector" });
    await waitFor(() => expect(heading).toHaveFocus());
    // The log is shared by the whole file, so earlier tests may have left a running.list too: the newest is first.
    const row = screen.getAllByRole("button", { name: "running.list" })[0];
    expect(row).toHaveAttribute("aria-expanded", "false");
    // Tab reaches the rows from the top of the sheet; Enter opens one.
    await userEvent.tab();
    await userEvent.tab();
    expect(row).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(row).toHaveAttribute("aria-expanded", "true");
    const detail = await screen.findByTestId("inspector-detail");
    expect(row.getAttribute("aria-controls")).toBe(detail.closest("tr")!.id);
    await userEvent.keyboard("{Enter}");
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("inspector-detail")).not.toBeInTheDocument();
  });

  it("picking a row shows the boltctl line, copies it, and runs the call again", async () => {
    prime();
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: write },
      configurable: true,
    });
    await call("projects.get", { project: "/p/calc" });
    // renderScreen installs its own mock from here on: "Run again" must reach it.
    const { calls } = renderScreen(<Inspector open setOpen={() => {}} />, {
      mock: { "projects.get": { name: "calc" } },
      path: "/projects/%2Fp%2Fcalc",
      route: "/projects/:id",
    });
    await userEvent.click(await screen.findByRole("button", { name: "projects.get" }));
    const line = `boltctl projects.get '{"project":"/p/calc"}'`;
    expect(await screen.findByText(line)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Copy the boltctl line" }));
    expect(write).toHaveBeenCalledWith(line);
    expect(await screen.findByText("Copied")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "projects.get")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Run again" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "projects.get")).toHaveLength(1));
    expect(calls.find((c) => c.cmd === "projects.get")?.args).toEqual({
      project: "/p/calc",
    });
    expect(await screen.findByText(/Ran again/)).toBeInTheDocument();
  });

  it("runs a confirmed change again through the guard, without the confirm it was recorded with", async () => {
    prime();
    await call("workspaces.delete", { id: "w1", confirm: true });
    const { calls } = renderScreen(<Inspector open setOpen={() => {}} />, {
      mock: {
        "workspaces.delete": (args: Record<string, unknown>) =>
          args.confirm ? { done: true, ok: true } : { preview: { effect: "Deletes it.", command: "boltctl workspaces.delete", destructive: true } },
      },
      path: "/workspaces",
      route: "/workspaces",
    });
    await userEvent.click(await screen.findByRole("button", { name: "workspaces.delete" }));
    expect(await screen.findByText(/This was a confirmed change/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Run again" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "workspaces.delete")).toHaveLength(1));
    expect(calls[calls.length - 1].args.confirm).toBeUndefined();
    // Destructive: the dialog asks first, and nothing more is sent until it is answered.
    expect(await screen.findByRole("dialog", { name: "Run again?" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.cmd === "workspaces.delete")).toHaveLength(1);
    // The copy says what happened: the preview was sent, nothing changed.
    expect(await screen.findByText(/Not run\. If you cancelled, only the preview was sent and nothing changed/)).toBeInTheDocument();
  });

  it("marks a failed call as an error and shows its message", async () => {
    prime();
    await call("broken.read").catch(() => {});
    renderScreen(<Inspector open setOpen={() => {}} />, {
      path: "/broken",
      route: "/broken",
    });
    const table = await screen.findByRole("table", { name: "Recent calls" });
    expect(table).toHaveTextContent("broken.read");
    expect(table).toHaveTextContent("error");
    await userEvent.click(screen.getByRole("button", { name: "broken.read" }));
    expect(await screen.findByText("Error")).toBeInTheDocument();
  });

  it("says when nothing has been recorded for the screen and falls back to everything", async () => {
    prime();
    await call("running.list");
    renderScreen(<Inspector open setOpen={() => {}} />, {
      path: "/nowhere",
      route: "/nowhere",
    });
    expect(await screen.findByText(/No calls for this screen yet/)).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Recent calls" })).toHaveTextContent("running.list");
  });
});

describe("Inspect this panel", () => {
  it("shows only the panel's own calls until it is let go, and closing the sheet lets it go", async () => {
    prime();
    await call("running.list", { all: true });
    await call("running.list", { panel: "only-this" });
    await call("overview.today");
    useUi.getState().inspectCalls({ label: "the Local servers panel", cmd: "running.list", args: { panel: "only-this" } });
    const setOpen = vi.fn();
    renderScreen(<Inspector open setOpen={setOpen} />, { path: "/views/v1", route: "/views/:id" });
    expect(await screen.findByTestId("inspect-request")).toHaveTextContent("Only the calls of the Local servers panel");
    const table = screen.getByRole("table", { name: "Recent calls" });
    // One call: the same command with the same arguments, not the other running.list.
    expect(table.querySelectorAll("tbody tr").length).toBe(1);
    expect(table).not.toHaveTextContent("overview.today");
    await userEvent.click(screen.getByRole("button", { name: "Show the whole screen" }));
    expect(useUi.getState().inspect).toBeNull();
    useUi.getState().inspectCalls({ label: "the Local servers panel", cmd: "running.list", args: {} });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(setOpen).toHaveBeenCalledWith(false));
    expect(useUi.getState().inspect).toBeNull();
  });

  it("lets the request go when the sheet is closed from outside it (the header button or ⌘I)", async () => {
    prime();
    await call("running.list", { panel: "only-this" });
    useUi.getState().inspectCalls({ label: "the Local servers panel", cmd: "running.list", args: { panel: "only-this" } });
    let close = () => {};
    function Harness() {
      const [open, setOpen] = useState(true);
      close = () => setOpen(false);
      return <Inspector open={open} setOpen={setOpen} />;
    }
    renderScreen(<Harness />, { path: "/views/v1", route: "/views/:id" });
    expect(await screen.findByTestId("inspect-request")).toBeInTheDocument();
    act(() => close());
    await waitFor(() => expect(useUi.getState().inspect).toBeNull());
  });
});

