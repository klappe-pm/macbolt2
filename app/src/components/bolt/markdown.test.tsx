import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Prose } from "./markdown";

describe("Prose", () => {
  it("lays out headings and tables", () => {
    render(<Prose text={"### Result\n\n| A | B |\n|---|---|\n| 1 | 2 |"} />);
    expect(screen.getByRole("heading", { name: "Result" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "2" })).toBeInTheDocument();
  });

  it("follows no link, fetches no picture and drops HTML", () => {
    const { container } = render(<Prose text={'[go](https://example.com) ![chart](https://example.com/x.png) <b onclick="x()">hi</b>'} />);
    expect(container.querySelector("a, img, b, script")).toBeNull();
    expect(screen.getByText("go")).toHaveAttribute("title", "https://example.com");
    expect(screen.getByText("[picture: chart]")).toBeInTheDocument();
  });
});
