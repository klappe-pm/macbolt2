import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { ActionButton } from "@/components/bolt";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";

const project = { id: "/p/jobbing", name: "jobbing", path: "~/p/jobbing" };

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
