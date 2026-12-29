import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { buildGraph } from "@/components/beads/model";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { BeadsScreen } from "./beads";

const one = { project: "/work/atlas", projectName: "atlas" };
const two = { project: "/work/birch", projectName: "birch" };

/** A made-up bead in the shape the beads component gives. */
const bead = (id: string, title: string, more = {}) => ({
  id, title, description: null, acceptance: null, notes: null, status: "open", priority: 2, type: "task", owner: null, assignee: null, labels: [], parent: null, specId: null,
  createdAt: null, updatedAt: null, closedAt: null, closeReason: null, dependencies: [], dependencyCount: 0, dependentCount: 0, ...more,
});
const graph = buildGraph({
  project: "atlas",
  issues: [bead("at-1", "Take the first payment", { description: "See docs/PLAN.md" }), bead("at-2", "Email a receipt", { dependencies: [{ id: "at-1", type: "blocks" }] })],
  documents: [{ path: "docs/PLAN.md", title: "Build plan", level: "plans", beads: [], documents: [] }],
  files: ["docs/PLAN.md"],
} as unknown as Parameters<typeof buildGraph>[0]);

const show = (mock: Record<string, unknown>, path = "/beads") => renderScreen(<BeadsScreen />, { mock, path, route: "/beads" });

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("Beads", () => {
  it("shows a project's queue under one page heading, and opens an item, its neighbor and its file", async () => {
    const { calls } = show({ "beads.list": { projects: [one, two] }, "beads.graph": { available: true, graph } });
    await userEvent.click(await screen.findByRole("radio", { name: "List" }));
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    // The list is MacBolt's own ruled table, and the screen's words are in sentence case.
    expect(screen.getByText("0 in progress · 1 ready to start · 1 waiting · 0 done")).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader", { name: /Source/ }).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("row", { name: /Email a receipt/ }));
    const details = await screen.findByRole("dialog");
    expect(within(details).getByText("at-2")).toBeInTheDocument();
    await userEvent.click(within(details).getAllByRole("button", { name: "Take the first payment" })[0]);
    expect(await within(details).findByRole("button", { name: /Back to Email a receipt/ })).toBeInTheDocument();
    // The document it names is an item of its own, and its panel opens the file.
    await userEvent.click(within(details).getAllByRole("button", { name: "Build plan" })[0]);
    await userEvent.click(await within(details).findByRole("button", { name: "docs/PLAN.md" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "beads.open")?.args).toMatchObject({ project: one.project, path: "docs/PLAN.md" }));
  });

  it("reads the project that was chosen", async () => {
    const { calls } = show({ "beads.list": { projects: [one, two] }, "beads.graph": { available: true, graph } });
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Project" }), two.project);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "beads.graph").at(-1)?.args).toEqual({ project: two.project }));
  });

  it("says what is missing and what to do about it", async () => {
    show({ "beads.list": { projects: [one] }, "beads.graph": { available: false, reason: "Beads is not installed", fix: "brew install beads" } });
    expect(await screen.findByText("Beads is not installed")).toBeInTheDocument();
    expect(screen.getByText("brew install beads")).toBeInTheDocument();
  });

  it("says when no project has a queue, and when only the context hides them", async () => {
    const first = show({ "beads.list": { projects: [] } });
    expect(await screen.findByText("No project has a work queue")).toBeInTheDocument();
    first.unmount();
    useUi.setState({ context: { kind: "project", id: "/work/other", name: "other", projects: ["/work/other"] } });
    show({ "beads.list": { projects: [one] } });
    expect(await screen.findByText("No work queue in this context")).toBeInTheDocument();
  });
});
