import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ago, bytes, count, dateTime, day, duration } from "./format";

describe("bare dates are local days", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 25, 10, 0, 0)); // 10:00 local, Dec 25
  });
  afterEach(() => vi.useRealTimers());

  it("counts a bare date in whole days from today, never in hours, either way", () => {
    expect(ago("2026-12-25")).toBe("today");
    expect(ago("2026-12-24")).toBe("yesterday");
    expect(ago("2026-12-26")).toBe("tomorrow");
    expect(ago("2026-12-20")).toBe("5d ago");
    expect(ago("2026-12-28")).toBe("in 3d");
  });

  it("draws a bare date as that day, with no time", () => {
    const shown = dateTime("2026-12-24");
    expect(shown).toBe(new Date(2026, 11, 24).toLocaleDateString(undefined, { day: "numeric", month: "short" }));
    expect(shown).not.toMatch(/\d:\d\d/);
    expect(day("2026-12-24")).toBe(new Date(2026, 11, 24).toLocaleDateString(undefined, { day: "numeric", month: "short" }));
  });

  it("says a time to come as such, and keeps a few seconds of clock skew as just now", () => {
    const now = Date.now();
    expect(ago(now + 5_000)).toBe("just now");
    expect(ago(now + 3 * 3600_000 + 1000)).toBe("in 3h");
    expect(ago(now + 3 * 86_400_000 + 1000)).toBe("in 3d");
    expect(ago(now - 2 * 3600_000)).toBe("2h ago");
    expect(ago(new Date(now - 90_000).toISOString())).toBe("1m ago");
  });
});

describe("unit boundaries", () => {
  it("moves up a unit instead of rounding to 1000 or 1024 of the one below", () => {
    expect(count(999_499)).toBe("999k");
    expect(count(999_500)).toBe("1.0M");
    expect(count(999_950)).toBe("1.0M");
    expect(count(999_949_999)).toBe("999.9M");
    expect(count(999_950_000)).toBe("1.0B");
    expect(duration(59.4)).toBe("59s");
    expect(duration(59.6)).toBe("1m");
    expect(duration(3599.6)).toBe("1h 0m");
    expect(bytes(1023)).toBe("1023 B");
    expect(bytes(1023.9)).toBe("1.0 KB");
    expect(bytes(1048575)).toBe("1.0 MB");
    expect(bytes(1536)).toBe("1.5 KB");
  });

  it("says nothing for a number that is not one", () => {
    expect(duration(NaN)).toBe("");
    expect(count(NaN)).toBe("");
    expect(bytes(Infinity)).toBe("");
  });
});
