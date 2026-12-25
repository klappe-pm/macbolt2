import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Column settings (width, order, hidden) are saved under a DataTable's id, and a table without one offers
// none. Every table on a screen gets one, and no two different tables share one.

const ROOT = join(__dirname);
const SKIP: string[] = [];

// The same table drawn twice in one file, in two states of one screen, shares its settings on purpose.
const SHARED = new Set(['"today.needs"', '"reports:by-project"']);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return SKIP.includes(relative(ROOT, path)) ? [] : files(path);
    return name.endsWith(".tsx") && !name.endsWith(".test.tsx") ? [path] : [];
  });
}

/** The opening tag of each `<DataTable`, up to the `>` or `/>` that closes it outside any `{}`. */
function tags(src: string): { at: number; tag: string }[] {
  const out: { at: number; tag: string }[] = [];
  let from = 0;
  for (;;) {
    const at = src.indexOf("<DataTable", from);
    if (at < 0) return out;
    let depth = 0;
    let i = at + "<DataTable".length;
    if (src[i] === "<") i = src.indexOf(">", i) + 1; // a type argument, <DataTable<Row>
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (depth === 0 && c === ">") break;
    }
    out.push({ at: src.slice(0, at).split("\n").length, tag: src.slice(at, i + 1) });
    from = i;
  }
}

const idOf = (tag: string) => tag.match(/(?<![\w.])id=("[^"]*"|\{`[^`]*`\}|\{[\w.]+\})/)?.[1];

describe("table ids", () => {
  const found = files(ROOT).flatMap((path) => tags(readFileSync(path, "utf8")).map((t) => ({ where: `${relative(ROOT, path)}:${t.at}`, id: idOf(t.tag) })));

  it("finds the tables", () => {
    expect(found.length).toBeGreaterThan(100);
  });

  it("gives every table an id", () => {
    expect(found.filter((t) => !t.id).map((t) => t.where)).toEqual([]);
  });

  it("never gives two different tables the same fixed id", () => {
    const by = new Map<string, string[]>();
    for (const t of found) if (t.id?.startsWith('"')) by.set(t.id, [...(by.get(t.id) ?? []), t.where]);
    const twice = [...by].filter(([id, at]) => at.length > 1 && !(SHARED.has(id) && new Set(at.map((w) => w.split(":")[0])).size === 1));
    expect(twice).toEqual([]);
  });
});
