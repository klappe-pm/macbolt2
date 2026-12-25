import { describe, expect, it } from "vitest";
import { underRoot } from "./list";
import type { Project } from "./types";

const at = (id: string, path: string) => ({ id, path }) as Project;

describe("underRoot", () => {
  const shop = at("/Users/me/projects/shop", "~/projects/shop");
  const deep = at("/Users/me/projects/active/calc", "~/projects/active/calc");

  it("keeps a project in the folder or below it, by full path or ~ form", () => {
    expect(underRoot(shop, "~/projects")).toBe(true);
    expect(underRoot(shop, "/Users/me/projects/")).toBe(true);
    expect(underRoot(shop, "~/proj")).toBe(false);
    expect(underRoot(shop, null)).toBe(true);
  });

  it("leaves out projects under a deeper listed folder, as Settings counts them", () => {
    expect(underRoot(deep, "~/projects", ["~/projects/active"])).toBe(false);
    expect(underRoot(shop, "~/projects", ["~/projects/active"])).toBe(true);
    expect(underRoot(deep, "~/projects/active", [])).toBe(true);
  });
});
