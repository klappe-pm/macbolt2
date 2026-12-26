import { describe, expect, it } from "vitest";
import { EMPTY_TRAIL, step, visit, type Trail } from "./trail";

const walk = (...urls: string[]): Trail => urls.reduce((t, u, i) => visit(t, i === 0 ? "POP" : "PUSH", i, u), EMPTY_TRAIL);

describe("the trail", () => {
  it("has nowhere to go at the start", () => {
    expect(step(walk("/today"), -1)).toBe(0);
    expect(step(walk("/today"), 1)).toBe(0);
  });

  it("goes back, and then forward again", () => {
    const back = visit(walk("/a", "/b", "/c"), "POP", 1, "/b");
    expect(step(back, -1)).toBe(-1);
    expect(step(back, 1)).toBe(1);
  });

  it("drops what was ahead when going somewhere new", () => {
    const back = visit(walk("/a", "/b", "/c"), "POP", 0, "/a");
    const elsewhere = visit(back, "PUSH", 1, "/d");
    expect(elsewhere.urls).toEqual(["/a", "/d"]);
    expect(step(elsewhere, 1)).toBe(0);
  });

  it("keeps what is ahead when an entry is replaced", () => {
    const replaced = visit(visit(walk("/a", "/b"), "POP", 0, "/a"), "REPLACE", 0, "/a?day=1");
    expect(replaced.urls).toEqual(["/a?day=1", "/b"]);
    expect(step(replaced, 1)).toBe(1);
  });

  it("counts a push it did not see when the replace after it arrives", () => {
    const t = visit(visit(walk("/a", "/b", "/c"), "POP", 0, "/a"), "REPLACE", 1, "/d");
    expect(t.urls).toEqual(["/a", "/d"]);
    expect(step(t, 1)).toBe(0);
  });

  it("passes over entries that show the same address", () => {
    expect(step(walk("/a", "/b", "/b", "/b"), -1)).toBe(-3);
    expect(step(walk("/a", "/a"), -1)).toBe(0);
  });

  it("can still go back after a reload, when earlier addresses are not known", () => {
    expect(step(visit(EMPTY_TRAIL, "POP", 2, "/c"), -1)).toBe(-1);
  });

  it("gives the same trail when told twice", () => {
    const once = walk("/a", "/b");
    expect(visit(once, "PUSH", 1, "/b")).toEqual(once);
  });
});
