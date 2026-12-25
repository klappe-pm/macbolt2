import { describe, expect, it } from "vitest";
import conf from "../../src-tauri/tauri.conf.json";

const security = conf.app.security as { csp: string; freezePrototype?: boolean };

describe("the packaged app", () => {
  it("does not freeze Object.prototype, which stops the bundled libraries and leaves a blank window", () => {
    expect(security.freezePrototype ?? false).toBe(false);
  });

  it("runs only its own scripts and talks only to its own core", () => {
    expect(security.csp).toContain("script-src 'self';");
    expect(security.csp).toContain("connect-src ipc: http://ipc.localhost;");
  });
});
