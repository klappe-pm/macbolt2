import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { useCall } from "@/lib/api";
import { renderScreen } from "@/test/render";

vi.mock("sonner", () => ({ toast: { message: vi.fn(), error: vi.fn(), success: vi.fn() } }));

function Screen({ cmd }: { cmd: string }) {
  const q = useCall<{ n: number }>(cmd, {}, { retry: false });
  return (
    <div>
      <div data-testid="state">
        {q.error ? `error: ${q.error.message}` : q.data ? `n=${q.data.n}` : "loading"}
        {q.refreshError ? ` · stale (${q.refreshError.message})` : ""}
      </div>
      <button onClick={() => void q.refetch()}>again</button>
    </div>
  );
}

describe("useCall", () => {
  it("keeps the last answer when a refresh fails, says so once, and leaves error null", async () => {
    let fail = false;
    renderScreen(<Screen cmd="x.list" />, {
      mock: {
        "x.list": () => {
          if (fail) throw new Error("timed out");
          return { n: 1 };
        },
      },
    });
    expect(await screen.findByText("n=1")).toBeInTheDocument();
    fail = true;
    await userEvent.click(screen.getByRole("button", { name: "again" }));
    await waitFor(() => expect(screen.getByTestId("state")).toHaveTextContent("n=1 · stale (timed out)"));
    expect(screen.getByTestId("state")).not.toHaveTextContent("error");
    expect(toast.message).toHaveBeenCalledWith("Couldn't refresh x.list: timed out. Showing the last answer.");
    await userEvent.click(screen.getByRole("button", { name: "again" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(toast.message).toHaveBeenCalledTimes(1);
  });

  it("is an error when there was never an answer", async () => {
    renderScreen(<Screen cmd="y.list" />, {
      mock: {
        "y.list": () => {
          throw new Error("no such command");
        },
      },
    });
    await waitFor(() => expect(screen.getByTestId("state")).toHaveTextContent("error: no such command"));
    expect(screen.getByTestId("state")).not.toHaveTextContent("stale");
  });
});

describe("the call log", () => {
  it("keeps large answers whole only for the newest calls, and small ones throughout", async () => {
    const { call, readCallLog, KEEP_WHOLE } = await import("@/lib/api");
    const big = { rows: Array.from({ length: 2000 }, (_, i) => ({ id: `row-${i}`, text: "x".repeat(40) })) };
    window.__BOLT_MOCK__ = (cmd) => (cmd === "t.big" ? big : { ok: true });
    for (let i = 0; i < KEEP_WHOLE + 5; i++) {
      await call("t.big");
      await call("t.small");
    }
    const log = readCallLog();
    const bigs = log.filter((r) => r.cmd === "t.big");
    const kept = log.slice(-KEEP_WHOLE);
    for (const r of kept) if (r.cmd === "t.big") expect(r.answer).toBe(big);
    const older = bigs.filter((r) => !kept.includes(r));
    expect(older.length).toBeGreaterThan(0);
    for (const r of older) expect((r.answer as { notKept: string }).notKept).toMatch(/Only the newest 40 calls/);
    for (const r of log.filter((r) => r.cmd === "t.small")) expect(r.answer).toEqual({ ok: true });
  });
});

describe("the call log's screen", () => {
  it("files each call under the route open when it was sent, without the query, and none outside the app's router", async () => {
    const { call, readCallLog } = await import("@/lib/api");
    let release = () => {};
    window.__BOLT_MOCK__ = (cmd) => (cmd === "t.slow" ? new Promise((r) => (release = () => r({ ok: true }))) : { ok: true });
    window.location.hash = "#/views/v%2F1?add=1";
    const slow = call("t.slow");
    // The operator moves on before the answer comes: the call stays with the screen that asked.
    window.location.hash = "#/today";
    await call("t.fast");
    release();
    await slow;
    const log = readCallLog();
    expect(log.find((r) => r.cmd === "t.slow")?.path).toBe("/views/v%2F1");
    expect(log.find((r) => r.cmd === "t.fast")?.path).toBe("/today");
    window.location.hash = "";
    await call("t.none");
    expect(log.length).toBeGreaterThan(0);
    expect(readCallLog().find((r) => r.cmd === "t.none")?.path).toBeUndefined();
  });
});
