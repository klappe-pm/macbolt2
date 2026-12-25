import { beforeEach, describe, expect, it } from "vitest";
import { ACTION_LOG_KEY, appendAction, clearActionLog, clip, readActionLog, redactArgs, refreshToastDue, resetActionLogForTests } from "./actionlog";

describe("the action log", () => {
  beforeEach(() => {
    localStorage.removeItem(ACTION_LOG_KEY);
    resetActionLogForTests();
  });

  it("blanks arguments named like a key, wherever they sit", () => {
    expect(redactArgs({ id: "x", token: "t", nested: { apiKey: "k", list: [{ password: "p", ok: 1 }] } })).toEqual({
      id: "x",
      token: "•••",
      nested: { apiKey: "•••", list: [{ password: "•••", ok: 1 }] },
    });
  });

  it("blanks every value a key-storing command carries, however the field is named", () => {
    expect(redactArgs({ provider: "porkbun", fields: { apikey: "pk1_abc", secretapikey: "sk1_xyz" } }, "dns.setKey")).toEqual({
      provider: "porkbun",
      fields: { apikey: "•••", secretapikey: "•••" },
    });
    expect(redactArgs({ provider: "porkbun", value: "sk1_xyz", confirm: true }, "dns.setKey")).toEqual({ provider: "porkbun", value: "•••", confirm: true });
    expect(redactArgs({ id: "p", key: "gh", value: "ghp_abc" }, "accounts.storeToken")).toEqual({ id: "p", key: "•••", value: "•••" });
  });

  it("blanks camelCase and upper-case keys, but not names that only contain the letters", () => {
    expect(redactArgs({ basicAuth: "u:p", oauth: "o", privatekey: "p", private_pem: "pem" })).toEqual({ basicAuth: "•••", oauth: "•••", privatekey: "•••", private_pem: "•••" });
    expect(redactArgs({ accessKey: "AKIA", sshKey: "x", API_KEY: "k", privateKey: "p", authToken: "t", Authorization: "Bearer t", key: "k" })).toEqual({
      accessKey: "•••",
      sshKey: "•••",
      API_KEY: "•••",
      privateKey: "•••",
      authToken: "•••",
      Authorization: "•••",
      key: "•••",
    });
    expect(redactArgs({ author: "Kim", authorEmail: "k@x.dev", private: true, monkey: "m", keys: 3 })).toEqual({ author: "Kim", authorEmail: "k@x.dev", private: true, monkey: "m", keys: 3 });
  });

  it("keeps only the length of a file body, where a token can sit under any name", () => {
    const text = '{"mcpServers":{"gh":{"env":{"GITHUB_PERSONAL_ACCESS_TOKEN":"ghp_abc"}}}}';
    const out = redactArgs({ kind: "mcp", id: "gh", text }, "config.save");
    expect(out).toEqual({ kind: "mcp", id: "gh", text: `(${text.length} characters, not kept)` });
    expect(JSON.stringify(out)).not.toContain("ghp_abc");
  });

  it("clips long arguments and output", () => {
    const body = "x".repeat(5000);
    expect((redactArgs({ message: body }).message as string).length).toBe(1001);
    expect(clip(body).length).toBeLessThan(4100);
    expect(clip(body)).toContain("1,000 more characters not kept");
    expect(clip("short")).toBe("short");
  });

  it("keeps the last 300 in storage, oldest dropped, and clears", () => {
    for (let i = 0; i < 305; i++) appendAction({ cmd: "x.go", label: "Go", at: i, ms: 1, ok: true });
    expect(readActionLog()).toHaveLength(300);
    expect(readActionLog()[0].at).toBe(5);
    resetActionLogForTests();
    expect(readActionLog()).toHaveLength(300);
    clearActionLog();
    expect(readActionLog()).toEqual([]);
    expect(localStorage.getItem(ACTION_LOG_KEY)).toBe("[]");
  });

  it("joins stdout and stderr into one clipped output and never stores a secret", () => {
    const e = appendAction({ cmd: "dns.setKey", label: "Save key", at: 1, ms: 1, ok: false, args: { provider: "p", fields: { apikey: "pk_secret" } }, stdout: "out", stderr: "err" });
    expect(e.output).toBe("out\nerr");
    expect(localStorage.getItem(ACTION_LOG_KEY)).not.toContain("pk_secret");
  });

  it("says a failed refresh once per command every five minutes", () => {
    expect(refreshToastDue("a.list", 0)).toBe(true);
    expect(refreshToastDue("a.list", 60_000)).toBe(false);
    expect(refreshToastDue("b.list", 60_000)).toBe(true);
    expect(refreshToastDue("a.list", 5 * 60_000 + 1)).toBe(true);
  });
});
