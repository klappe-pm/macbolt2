import { configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionButton } from "@/components/bolt";
import { useRunAction, type ActionDef } from "@/lib/actions";
import { ACTION_LOG_KEY, readActionLog, resetActionLogForTests } from "@/lib/actionlog";
import { useUi, type WorkContext } from "@/lib/store";
import { renderScreen } from "@/test/render";

const project = { id: "/p/jobbing", name: "jobbing", path: "~/p/jobbing" };
const calc = { id: "/p/calc", name: "calc", path: "~/p/calc" };

describe("launch guard", () => {
  beforeEach(() => useUi.setState({ context: null }));

  it("asks for a context before launching when none is set, and launches nothing if cancelled", async () => {
    const { calls } = renderScreen(
      <ActionButton action={{ label: "Resume session", kind: "launch", cmd: "sessions.resume", args: { id: "s1" } }} />,
      { mock: { "projects.list": { projects: [project] }, "sessions.resume": { done: true, ok: true } } },
    );
    await userEvent.click(screen.getByRole("button", { name: "Resume session" }));
    expect(await screen.findByText("Which context should this run in?")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "sessions.resume")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument());
    expect(calls.some((c) => c.cmd === "sessions.resume")).toBe(false);
  });

  it("launches in the picked context and keeps it for the window", async () => {
    const { calls } = renderScreen(
      <ActionButton action={{ label: "Resume session", kind: "launch", cmd: "sessions.resume", args: { id: "s1" } }} />,
      { mock: { "projects.list": { projects: [project] }, "sessions.resume": { done: true, ok: true } } },
    );
    await userEvent.click(screen.getByRole("button", { name: "Resume session" }));
    await userEvent.click(await screen.findByRole("option", { name: /jobbing/ }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.resume")).toBe(true));
    const sent = calls.find((c) => c.cmd === "sessions.resume")!;
    expect((sent.args.context as { id: string }).id).toBe("/p/jobbing");
    expect(useUi.getState().context?.id).toBe("/p/jobbing");
  });

  it("does not ask when a context is already set", async () => {
    useUi.setState({ context: { kind: "project", id: "/p/jobbing", name: "jobbing", projects: ["/p/jobbing"] } });
    const { calls } = renderScreen(
      <ActionButton action={{ label: "Resume session", kind: "launch", cmd: "sessions.resume" }} />,
      { mock: { "sessions.resume": { done: true, ok: true } } },
    );
    await userEvent.click(screen.getByRole("button", { name: "Resume session" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.resume")).toBe(true));
    expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument();
  });

  it("runs where the row belongs without asking, and leaves the window's context alone", async () => {
    const { calls } = renderScreen(
      <ActionButton action={{ label: "Answer", kind: "launch", cmd: "sessions.show", args: { id: "s1" }, project: "/p/calc" }} />,
      { mock: { "projects.list": { projects: [project, calc] }, "sessions.show": { done: true, ok: true } } },
    );
    await userEvent.click(screen.getByRole("button", { name: "Answer" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.show")).toBe(true));
    expect(screen.queryByText("Which context should this run in?")).not.toBeInTheDocument();
    const sent = calls.find((c) => c.cmd === "sessions.show")!.args.context as WorkContext;
    expect(sent).toMatchObject({ kind: "project", id: "/p/calc", projects: ["/p/calc"] });
    expect(useUi.getState().context).toBeNull();
  });

  it("asks which of the space's projects to use when the context is a space of several", async () => {
    useUi.setState({ context: { kind: "space", id: "shop", name: "Shop", projects: ["/p/jobbing", "/p/calc"] } });
    const { calls } = renderScreen(
      <ActionButton action={{ label: "Open terminal", kind: "launch", cmd: "projects.terminal" }} />,
      { mock: { "projects.list": { projects: [project, calc, { id: "/p/other", name: "other", path: "~/p/other" }] }, "projects.terminal": { done: true, ok: true } } },
    );
    await userEvent.click(screen.getByRole("button", { name: "Open terminal" }));
    expect(await screen.findByText("Which project in Shop should this run in?")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "projects.terminal")).toBe(false);
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["jobbingProject", "calcProject"]);
    await userEvent.click(screen.getByRole("option", { name: /calc/ }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "projects.terminal")).toBe(true));
    expect((calls.find((c) => c.cmd === "projects.terminal")!.args.context as WorkContext).id).toBe("/p/calc");
    expect(useUi.getState().context?.id).toBe("shop");
  });

  it("types then Enter picks the first match; the arrow keys move the highlight", async () => {
    const { calls } = renderScreen(
      <ActionButton action={{ label: "Resume session", kind: "launch", cmd: "sessions.resume", args: { id: "s1" } }} />,
      { mock: { "projects.list": { projects: [project, calc] }, "sessions.resume": { done: true, ok: true } } },
    );
    await userEvent.click(screen.getByRole("button", { name: "Resume session" }));
    const box = await screen.findByRole("combobox");
    await screen.findByRole("option", { name: /jobbing/ });
    expect(screen.getByRole("option", { name: /jobbing/ })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("option", { name: /calc/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("option", { name: /jobbing/ })).toHaveAttribute("aria-selected", "false");
    await userEvent.type(box, "cal");
    expect(screen.queryByRole("option", { name: /jobbing/ })).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(calls.some((c) => c.cmd === "sessions.resume")).toBe(true));
    expect((calls.find((c) => c.cmd === "sessions.resume")!.args.context as WorkContext).id).toBe("/p/calc");
  });
});

describe("in flight", () => {
  it("shows a busy state and ignores a second click until the first run is over", async () => {
    let release: (v: unknown) => void = () => {};
    const action: ActionDef = { label: "Fetch", kind: "change", cmd: "repos.fetch", args: { id: "r1" } };
    function Twice() {
      const run = useRunAction();
      return (
        <button
          onClick={() => {
            void run(action);
            void run(action);
          }}
        >
          twice
        </button>
      );
    }
    const { calls } = renderScreen(
      <>
        <ActionButton action={action} />
        <Twice />
      </>,
      { mock: { "repos.fetch": () => new Promise((r) => (release = r)) } },
    );
    await userEvent.click(screen.getByRole("button", { name: "twice" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Fetch" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Fetch" })).toHaveAttribute("aria-busy", "true");
    expect(calls.filter((c) => c.cmd === "repos.fetch")).toHaveLength(1);
    release({ done: true, ok: true });
    await waitFor(() => expect(screen.getByRole("button", { name: "Fetch" })).toBeEnabled());
    expect(calls.filter((c) => c.cmd === "repos.fetch")).toHaveLength(1);
  });
});

describe("the action log", () => {
  beforeEach(() => {
    localStorage.removeItem(ACTION_LOG_KEY);
    resetActionLogForTests();
  });

  it("keeps a failed action with its output, and blanks anything that looks like a key", async () => {
    renderScreen(
      <ActionButton action={{ label: "Push", kind: "change", cmd: "repos.push", args: { id: "/p/calc", token: "hunter2" } }} />,
      { mock: { "repos.push": { done: true, ok: false, message: "Rejected", stderr: "non-fast-forward" } } },
    );
    await userEvent.click(screen.getByRole("button", { name: "Push" }));
    await waitFor(() => expect(readActionLog().some((e) => e.cmd === "repos.push")).toBe(true));
    const entry = readActionLog().find((e) => e.cmd === "repos.push")!;
    expect(entry).toMatchObject({ ok: false, message: "Rejected", label: "Push", args: { id: "/p/calc", token: "•••" } });
    expect(entry.output).toContain("non-fast-forward");
    expect(JSON.parse(localStorage.getItem(ACTION_LOG_KEY)!)).toHaveLength(1);
    expect(localStorage.getItem(ACTION_LOG_KEY)).not.toContain("hunter2");
  });

  it("counts an answer that says the thing is not available as a failure, with its reason", async () => {
    renderScreen(<ActionButton action={{ label: "Sign in", kind: "change", cmd: "accounts.login" }} />, {
      mock: { "accounts.login": { available: false, reason: "The vercel tool is not installed", fix: "brew install vercel-cli" } },
    });
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(readActionLog().some((e) => e.cmd === "accounts.login")).toBe(true));
    expect(readActionLog().find((e) => e.cmd === "accounts.login")).toMatchObject({ ok: false, message: "The vercel tool is not installed" });
  });

  it("keeps a call that threw", async () => {
    renderScreen(<ActionButton action={{ label: "Fetch", kind: "change", cmd: "repos.fetch" }} />, {
      mock: {
        "repos.fetch": () => {
          throw new Error("git is not installed");
        },
      },
    });
    await userEvent.click(screen.getByRole("button", { name: "Fetch" }));
    await waitFor(() => expect(readActionLog().some((e) => e.cmd === "repos.fetch")).toBe(true));
    expect(readActionLog().find((e) => e.cmd === "repos.fetch")).toMatchObject({ ok: false, message: "git is not installed" });
  });
});

describe("changes", () => {
  it("shows the exact command and waits for a yes before anything destructive", async () => {
    const preview = { effect: "Stops the server on port 3330.", command: "kill 4242", cwd: null, destructive: true };
    const { calls } = renderScreen(
      <ActionButton action={{ label: "Stop", kind: "change", cmd: "running.stop", args: { pid: 4242 }, tone: "stop" }} />,
      { mock: { "running.stop": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) } },
    );
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(await screen.findByText("kill 4242")).toBeInTheDocument();
    expect(calls.filter((c) => c.cmd === "running.stop" && c.args.confirm).length).toBe(0);
    await userEvent.click(screen.getAllByRole("button", { name: "Stop" }).at(-1)!);
    await waitFor(() => expect(calls.filter((c) => c.cmd === "running.stop" && c.args.confirm).length).toBe(1));
  });

  it("runs a harmless change straight after its preview", async () => {
    const preview = { effect: "Fetches from the remote.", command: "git fetch", cwd: "~/p", destructive: false };
    const { calls } = renderScreen(
      <ActionButton action={{ label: "Fetch", kind: "change", cmd: "repos.fetch" }} />,
      { mock: { "repos.fetch": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true } : { preview }) } },
    );
    await userEvent.click(screen.getByRole("button", { name: "Fetch" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "repos.fetch").length).toBe(2));
  });
});

describe("questions that wait in line", () => {
  beforeEach(() => {
    useUi.setState({ context: null });
    configure({ asyncUtilTimeout: 10_000 });
  });
  afterEach(() => {
    configure({ asyncUtilTimeout: 1000 });
    vi.restoreAllMocks();
  });

  it("asks a second destructive confirm after the first, and neither button stays busy", { timeout: 60_000 }, async () => {
    // The clock is held still, so "a click at once" is at once however slow the machine is.
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { calls } = renderScreen(
      <>
        <ActionButton action={{ label: "Stop A", kind: "change", cmd: "running.stop", args: { pid: 1 } }} />
        <ActionButton action={{ label: "Stop B", kind: "change", cmd: "running.stop", args: { pid: 2 } }} />
      </>,
      {
        mock: async (_cmd: string, a: { pid?: number; confirm?: boolean }) => {
          await new Promise((r) => setTimeout(r, 20));
          return a.confirm ? { done: true, ok: true } : { preview: { effect: `Stops ${a.pid}`, command: `kill ${a.pid}`, cwd: null, destructive: true } };
        },
      },
    );
    // Both clicked before either preview is back: once a dialog is open the page behind it is hidden.
    fireEvent.click(screen.getByRole("button", { name: "Stop A" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop B" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog).toHaveTextContent("kill 1"));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop A" }));
    // B is asked next, in its own words; a click landing at once (a double click) does not confirm it.
    await waitFor(() => expect(screen.getByRole("dialog")).toHaveTextContent("kill 2"));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop B" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("kill 2");
    expect(calls.filter((c) => c.args.confirm).map((c) => c.args.pid)).toEqual([1]);
    now += 500;
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop B" }));
    await waitFor(() => expect(calls.filter((c) => c.args.confirm).map((c) => c.args.pid)).toEqual([1, 2]));
    await waitFor(() => {
      for (const name of ["Stop A", "Stop B"]) expect(screen.getByRole("button", { name, hidden: true })).not.toHaveAttribute("aria-busy");
    });
  });

  it("starts each context question with an empty search, even after one was cancelled", { timeout: 60_000 }, async () => {
    renderScreen(<ActionButton action={{ label: "Resume session", kind: "launch", cmd: "sessions.resume", args: { id: "s1" } }} />, {
      mock: { "projects.list": { projects: [project, calc] }, "sessions.resume": { done: true, ok: true } },
    });
    await userEvent.click(screen.getByRole("button", { name: "Resume session" }));
    await userEvent.type(await screen.findByRole("combobox"), "zzz");
    expect(await screen.findByText("Nothing matches “zzz”.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Resume session" }));
    expect(await screen.findByRole("combobox")).toHaveValue("");
    expect(await screen.findByRole("option", { name: /calc/ })).toBeInTheDocument();
    // Cancelled, so the action leaves the in-flight set and the next test can press the same button.
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("says why the context list is empty when projects could not be read, and can try again", { timeout: 60_000 }, async () => {
    let fail = true;
    const { calls } = renderScreen(<ActionButton action={{ label: "New session", kind: "launch", cmd: "sessions.new" }} />, {
      mock: (cmd: string) => {
        if (cmd === "projects.list") {
          if (fail) throw new Error("git timed out");
          return { projects: [project] };
        }
        if (cmd === "spaces.list") return { spaces: [] };
        return {};
      },
    });
    await userEvent.click(screen.getByRole("button", { name: "New session" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't read your projects: git timed out.");
    expect(screen.getByRole("listbox")).not.toHaveTextContent("No spaces or projects found on this Mac.");
    const before = calls.filter((c) => c.cmd === "projects.list").length;
    fail = false;
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "projects.list").length).toBeGreaterThan(before));
    expect(await screen.findByRole("option", { name: /jobbing/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // Cancelled, so the action leaves the in-flight set and the next test can press the same button.
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("lists the projects with a quiet note when only the saved spaces could not be read", { timeout: 60_000 }, async () => {
    renderScreen(<ActionButton action={{ label: "New session", kind: "launch", cmd: "sessions.new" }} />, {
      mock: (cmd: string) => {
        if (cmd === "projects.list") return { projects: [project] };
        if (cmd === "spaces.list") throw new Error("spaces.json is not valid JSON");
        return {};
      },
    });
    await userEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(await screen.findByRole("option", { name: /jobbing/ })).toBeInTheDocument();
    expect(await screen.findByRole("status")).toHaveTextContent("Saved spaces could not be read (spaces.json is not valid JSON). Projects are listed below.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // Cancelled, so the action leaves the in-flight set and the next test can press the same button.
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("tells apart two projects with the same name by their folder, and finds them by it", { timeout: 60_000 }, async () => {
    renderScreen(<ActionButton action={{ label: "New session", kind: "launch", cmd: "sessions.new" }} />, {
      mock: {
        "projects.list": {
          projects: [
            { id: "/Users/me/projects/active/resources", name: "resources", path: "~/projects/active/resources" },
            { id: "/Users/me/projects/resources", name: "resources", path: "~/projects/resources" },
          ],
        },
      },
    });
    await userEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(await screen.findByText("~/projects/active/resources")).toBeInTheDocument();
    expect(screen.getByText("~/projects/resources")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("combobox"), "active");
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
    expect(screen.getByRole("option")).toHaveTextContent("~/projects/active/resources");
    // Cancelled, so the action leaves the in-flight set and the next test can press the same button.
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
