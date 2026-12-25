import { describe, expect, it } from "vitest";
import { screen, fireEvent, waitFor } from "@testing-library/react";
import { renderScreen } from "@/test/render";
import { FieldTable } from "./page";
import { sourcePath } from "./source";

describe("Source", () => {
  it("tells a file path from a command", () => {
    expect(sourcePath("/Users/me/x/settings.json")).toEqual({ path: "/Users/me/x/settings.json", line: undefined });
    expect(sourcePath("~/.claude/settings.json:12")).toEqual({ path: "~/.claude/settings.json", line: 12 });
    expect(sourcePath("git status --porcelain")).toBeNull();
    expect(sourcePath("lsof -i")).toBeNull();
  });

  it("opens a path source through inspect.open and leaves a command as text", async () => {
    const { calls } = renderScreen(
      <FieldTable rows={[{ field: "Branch", value: "main", source: "git rev-parse" }, { field: "Setting", value: "x", source: "~/.claude/settings.json:3" }]} />,
    );
    expect(screen.getByText("git rev-parse").tagName).toBe("SPAN");
    fireEvent.click(screen.getByRole("button", { name: "~/.claude/settings.json:3" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "inspect.open")).toBe(true));
    expect(calls.find((c) => c.cmd === "inspect.open")?.args).toEqual({ path: "~/.claude/settings.json", line: 3 });
  });
});
