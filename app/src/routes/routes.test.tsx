/// <reference types="node" />
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { matchRoutes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { ALL_ITEMS } from "@/app/nav";
import { built } from "./registry";

/**
 * No dead links. Checked against `built`, the screens the domains really have: `routes` also holds a
 * "not built yet" screen for any sidebar path without one, which would hide a missing screen.
 */
const root = process.cwd();

function files(dir: string, ext: RegExp): string[] {
  // A domain may be one file without a folder of its own.
  if (!existsSync(path.join(root, dir))) return [];
  return readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => ext.test(f) && !f.includes(".test."))
    .map((f) => path.join(dir, f));
}

/** The text of every `...` template that starts with a slash, following nested braces and quotes. */
function templates(source: string): string[] {
  const out: string[] = [];
  for (let at = source.indexOf("`/"); at >= 0; at = source.indexOf("`/", at + 1)) {
    let depth = 0;
    let text = "";
    for (let i = at + 1; i < source.length; i++) {
      if (depth === 0 && source[i] === "`") break;
      if (depth === 0 && source.startsWith("${", i)) {
        // A value after a slash is one id; anywhere else it adds a query or nothing.
        if (text.endsWith("/")) text += "x";
        depth = 1;
        i++;
      } else if (depth > 0) depth += source[i] === "{" ? 1 : source[i] === "}" ? -1 : 0;
      else text += source[i];
    }
    out.push(text);
  }
  return out;
}

const clean = (link: string) => link.split(/[?#]/)[0];
const firstPart = (link: string) => link.split("/")[1];
const areas = new Set(built.map((r) => firstPart(r.path!)));
const leads = (link: string) => !!matchRoutes(built, link);

function pageLinks() {
  return [...files("src/routes", /\.tsx?$/), ...files("src/app", /\.tsx?$/), ...files("src/components/bolt", /\.tsx?$/)].flatMap((file) => {
    const source = readFileSync(path.join(root, file), "utf8");
    // `path:` lines declare routes and `src=` is a picture; everything else that starts with a slash and a small letter is a link.
    const plain = [...source.matchAll(/(path: |src=)?"(\/[a-z][^"\s]*)"/g)].filter((m) => !m[1]).map((m) => m[2]);
    return [...plain, ...templates(source).filter((t) => /^\/[a-z]/.test(t))].map((link) => ({ file, link: clean(link) }));
  });
}

/** Links the core puts in its answers (`to`): notifications, search results, suggested actions. */
function coreLinks() {
  const base = "crates/bolt-core/src/domains";
  return ["overview", "config", "planning", "projects", "sessions", "agents", "deps", "reports", "views", "workspaces", "inspect"].flatMap((domain) =>
    [`${base}/${domain}.rs`, ...files(`${base}/${domain}`, /\.rs$/)].flatMap((file) => {
      const source = readFileSync(path.join(root, file), "utf8").split("#[cfg(test)]\nmod tests")[0];
      return [...source.matchAll(/"(\/[a-z][^"\s]*)"/g)]
        .map((m) => clean(m[1]).replace(/\{[^}]*\}/g, "x"))
        .filter((link) => areas.has(firstPart(link)))
        .map((link) => ({ file, link }));
    }),
  );
}

describe("routes", () => {
  it.each(ALL_ITEMS.map((i) => i.to))("the sidebar path %s has a screen", (to) => {
    expect(built.some((r) => r.path === to)).toBe(true);
  });

  it("no path is declared twice", () => {
    const paths = built.map((r) => r.path);
    expect(paths.filter((p, i) => paths.indexOf(p) !== i)).toEqual([]);
  });

  it("every link in the screens leads to a screen", () => {
    const links = pageLinks();
    expect(links.length).toBeGreaterThan(150);
    expect(links.filter((l) => !leads(l.link))).toEqual([]);
  });

  it("every link the core sends leads to a screen", () => {
    const links = coreLinks();
    expect(links.length).toBeGreaterThan(40);
    expect(links.filter((l) => !leads(l.link))).toEqual([]);
  });

  it("finds a dead link when there is one", () => {
    expect(templates("x = `/projects/${fmt.enc(`a${b}`)}/nope` + `/plan${q ? `?a=${q}` : \"\"}`")).toContain("/projects/x/nope");
    expect(leads("/projects/x/nope")).toBe(false);
    expect(leads("/projects/x")).toBe(true);
  });
});
