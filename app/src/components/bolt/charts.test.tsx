import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderScreen } from "@/test/render";
import { Bars, Donut, Lines } from "./charts";
import { Flow } from "./flow";

// jsdom measures nothing, so the responsive containers and React Flow are given a size to draw in.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(220);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 640, height: 220, top: 0, left: 0, right: 640, bottom: 220, x: 0, y: 0, toJSON: () => ({}) });
});
afterEach(() => vi.restoreAllMocks());

const days = [
  { day: "2026-12-22", commits: 2 },
  { day: "2026-12-23", commits: 5 },
];

describe("Bars", () => {
  it("is a picture when nothing can be picked", () => {
    renderScreen(<Bars data={days} series={[{ key: "commits", label: "Commits" }]} />);
    expect(screen.getByRole("img", { name: "Bar chart of Commits" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("is a group of bars the keyboard can press when a bar can be picked", async () => {
    const onPick = vi.fn();
    renderScreen(<Bars data={days} series={[{ key: "commits", label: "Commits" }]} onPick={onPick} />);
    const group = screen.getByRole("group", { name: "Bar chart of Commits" });
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    const bars = within(group).getAllByRole("button");
    expect(bars).toHaveLength(2);
    expect(bars[1]).toHaveAccessibleName(/Commits 5$/);
    bars[1].focus();
    await userEvent.keyboard("{Enter}");
    expect(onPick).toHaveBeenLastCalledWith(days[1], "commits");
    bars[0].focus();
    await userEvent.keyboard(" ");
    expect(onPick).toHaveBeenLastCalledWith(days[0], "commits");
    expect(onPick).toHaveBeenCalledTimes(2);
  });
});

describe("Lines", () => {
  it("stays a picture", () => {
    renderScreen(<Lines data={days} series={[{ key: "commits", label: "Commits" }]} />);
    expect(screen.getByRole("img", { name: "Line chart of Commits" })).toBeInTheDocument();
  });
});

describe("Donut", () => {
  const shares = [
    { name: "Claude Code", value: 7 },
    { name: "Codex", value: 3 },
  ];

  it("is a picture without onPick and a group of slice buttons with one", async () => {
    const first = renderScreen(<Donut data={shares} />);
    expect(screen.getByRole("img", { name: "Share chart" })).toBeInTheDocument();
    first.unmount();
    const onPick = vi.fn();
    renderScreen(<Donut data={shares} onPick={onPick} />);
    const group = screen.getByRole("group", { name: "Share chart" });
    const codex = within(group).getByRole("button", { name: "Codex: 3" });
    codex.focus();
    await userEvent.keyboard("{Enter}");
    expect(onPick).toHaveBeenCalledWith("Codex");
  });
});

describe("Flow", () => {
  const nodes = [
    { id: "a", label: "Editor", detail: "Zed" },
    { id: "b", label: "Dev server" },
  ];
  const edges = [{ from: "a", to: "b" }];

  // React Flow keeps a box hidden until it has measured it, which jsdom never does, and a hidden element has
  // no accessible name. So the boxes are found by React Flow's own test ids and their attributes are checked.
  const box = (id: string) => screen.getByTestId(`rf__node-${id}`);

  it("is a picture whose boxes take no focus when nothing can be picked", () => {
    renderScreen(<Flow nodes={nodes} edges={edges} />);
    expect(screen.getByRole("img", { name: "Flowchart" })).toBeInTheDocument();
    expect(box("a")).not.toHaveAttribute("role", "button");
    expect(box("a")).not.toHaveAttribute("tabindex", "0");
  });

  it("makes each box a button that Enter and Space pick", async () => {
    const onPick = vi.fn();
    renderScreen(<Flow nodes={nodes} edges={edges} onPick={onPick} />);
    const group = screen.getByRole("group", { name: "Flowchart" });
    const editor = box("a");
    expect(group).toContainElement(editor);
    expect(editor).toHaveAttribute("role", "button");
    expect(editor).toHaveAttribute("aria-label", "Editor, Zed");
    expect(editor).toHaveAttribute("tabindex", "0");
    editor.focus();
    await userEvent.keyboard("{Enter}");
    expect(onPick).toHaveBeenLastCalledWith("a");
    expect(box("b")).toHaveAttribute("aria-label", "Dev server");
    box("b").focus();
    await userEvent.keyboard(" ");
    expect(onPick).toHaveBeenLastCalledWith("b");
  });
});

describe("names, tones and picks", () => {
  it("reads a chart by the name the screen gives it and passes the picked series of a stack", async () => {
    const onPick = vi.fn();
    renderScreen(
      <Bars label="Deployments by day" data={[{ day: "2026-12-23", ready: 2, failed: 1 }]} series={[{ key: "ready", label: "Ready", tone: "go" }, { key: "failed", label: "Failed", tone: "stop" }]} onPick={onPick} />,
    );
    const group = screen.getByRole("group", { name: "Deployments by day" });
    const failed = within(group).getAllByRole("button").find((b) => b.getAttribute("aria-label")?.includes("Failed"))!;
    failed.focus();
    await userEvent.keyboard("{Enter}");
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ day: "2026-12-23" }), "failed");
  });

  it("lets a line chart's points be picked from the keyboard", async () => {
    const onPick = vi.fn();
    renderScreen(<Lines label="Cost by day" data={days} series={[{ key: "commits", label: "Commits" }]} onPick={onPick} />);
    const group = screen.getByRole("group", { name: "Cost by day" });
    await userEvent.click(within(group).getByRole("button", { name: /Commits 5/ }));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ day: "2026-12-23" }));
  });

  it("keeps a line chart's keyboard list out of sight only until it has focus", () => {
    renderScreen(<Lines label="Cost by day" data={days} series={[{ key: "commits", label: "Commits" }]} onPick={vi.fn()} />);
    const button = within(screen.getByRole("group", { name: "Cost by day" })).getByRole("button", { name: /Commits 5/ });
    expect(button.closest("ul")!.className).toMatch(/focus-within:not-sr-only/);
    expect(button.className).toMatch(/focus-visible:ring/);
  });

  it("gives each flowchart box one tab stop: the box, not also a hidden button", () => {
    renderScreen(<Flow label="Launch order of shop" nodes={[{ id: "a", label: "Terminal" }, { id: "b", label: "Browser" }]} edges={[{ from: "a", to: "b" }]} onPick={vi.fn()} />);
    const group = screen.getByRole("group", { name: "Launch order of shop" });
    for (const b of within(group).getAllByRole("button", { name: /Terminal|Browser/ }).filter((b) => b.tagName === "BUTTON")) expect(b).toHaveAttribute("tabindex", "-1");
  });

  it("names a flowchart and offers its boxes as buttons", async () => {
    const onPick = vi.fn();
    renderScreen(<Flow label="Launch order of shop" nodes={[{ id: "a", label: "Terminal" }, { id: "b", label: "Browser", detail: "localhost:5173" }]} edges={[{ from: "a", to: "b" }]} onPick={onPick} />);
    const group = screen.getByRole("group", { name: "Launch order of shop" });
    await userEvent.click(within(group).getByRole("button", { name: "Browser, localhost:5173" }));
    expect(onPick).toHaveBeenCalledWith("b");
  });

  it("names a share chart", () => {
    renderScreen(<Donut label="Cost by model" data={[{ name: "A", value: 1, tone: "warn" }, { name: "B", value: 2 }]} />);
    expect(screen.getByRole("img", { name: "Cost by model" })).toBeInTheDocument();
  });
});

