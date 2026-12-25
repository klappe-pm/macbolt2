import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderScreen } from "@/test/render";
import { Palette, paletteScore } from "./shell";

const hits = {
  results: [{ kind: "Pull request", title: "New parser", detail: "calc #7", to: "/pulls/me%2Fcalc%237" }],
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
    const { calls } = renderScreen(<Palette open setOpen={setOpen} />, { mock: { "overview.search": hits }, path: "/", route: "/" });
    await userEvent.type(screen.getByPlaceholderText(/Find anything/), "feat/branch");
    expect(await screen.findByText("New parser")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "overview.search").map((c) => c.args.q)).toContain("feat/branch");
    expect(calls.filter((c) => c.cmd === "overview.search").length).toBeLessThan(4);
    await userEvent.click(screen.getByText("New parser"));
    expect(setOpen).toHaveBeenCalledWith(false);
    expect(await screen.findByTestId("elsewhere")).toBeInTheDocument();
  });

  it("still finds screens, and does not search for one letter", async () => {
    const { calls } = renderScreen(<Palette open setOpen={() => {}} />, { mock: { "overview.search": hits }, path: "/", route: "/" });
    await userEvent.type(screen.getByPlaceholderText(/Find anything/), "d");
    await waitFor(() => expect(screen.getByText("Drift")).toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 300));
    expect(calls.some((c) => c.cmd === "overview.search")).toBe(false);
  });
});
