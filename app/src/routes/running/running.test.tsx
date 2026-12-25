import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRoutes } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { routes } from "./index";
import type {
  Container, ContainerDetail, ContainersList, Job, JobDetail, JobsList, Proc, RunningDetail, RunningList,
} from "./types";

/** All six routes of this domain, so a click on a row can be followed to its detail screen. */
function Live() {
  return useRoutes(routes);
}

const context = { kind: "project" as const, id: "/p/web", name: "web", projects: ["/p/web"] };

// ── Mock answers, shaped exactly like the Rust output ──────────────────────

const server: Proc = {
  id: "503", pid: 503, ppid: 502, kind: "server", name: "node vite.js", command: "node",
  commandLine: "node /p/web/node_modules/vite/bin/vite.js", cwd: "/p/web", cwdDisplay: "/p/web",
  project: "/p/web", projectName: "web", port: 5173,
  ports: [{ port: 5173, addresses: ["*"], exposed: true, url: "http://localhost:5173" }],
  url: "http://localhost:5173", exposed: true, reach: "Your network",
  started: "2026-12-24T13:45:40+01:00", upSeconds: 575, cpu: 1.3, memoryBytes: 240746496, tty: null, parentAgentPid: 501, parentAgentName: "Claude Code",
};
const database: Proc = {
  ...server, id: "603", pid: 603, name: "postgres", command: "postgres", commandLine: "/p/web/node_modules/pg/bin/postgres -D /tmp/data", port: 5744,
  ports: [{ port: 5744, addresses: ["127.0.0.1"], exposed: false, url: "http://localhost:5744" }], url: null, exposed: false, reach: "This Mac only",
  parentAgentPid: null, parentAgentName: null,
};
const agent: Proc = {
  id: "501", pid: 501, ppid: 500, kind: "agent", name: "Claude Code", command: "claude", commandLine: "claude --resume",
  cwd: "/p/api", cwdDisplay: "/p/api", project: "/p/api", projectName: "api", port: 50594,
  ports: [{ port: 50594, addresses: ["127.0.0.1"], exposed: false, url: "http://localhost:50594" }],
  url: null, exposed: false, reach: "This Mac only",
  started: "2026-12-24T09:00:00+01:00", upSeconds: 19680, cpu: 0.4, memoryBytes: 432336896, tty: "ttys001", parentAgentPid: null, parentAgentName: null,
};
const runningList: RunningList = {
  servers: [server, database],
  agents: [agent],
  counts: { servers: 2, agents: 1, exposed: 1 },
  readAt: new Date().toISOString(),
  sources: { ports: "lsof -nP -iTCP -sTCP:LISTEN", processes: "ps -axww", folders: "lsof -a -d cwd" },
};
const runningDetail: RunningDetail = {
  found: true,
  process: server,
  own: true,
  canStop: true,
  parents: [
    { id: "502", pid: 502, ppid: 501, name: "zsh", commandLine: "/bin/zsh", kind: "process", own: true, depth: 1, cpu: 0, memoryBytes: 2097152, upSeconds: 600, ports: [] },
    { id: "1", pid: 1, ppid: 0, name: "launchd", commandLine: "/sbin/launchd", kind: "process", own: false, depth: 2, cpu: 0, memoryBytes: 20971520, upSeconds: 600000, ports: [] },
  ],
  children: [
    { id: "777", pid: 777, ppid: 503, name: "esbuild", commandLine: "/p/web/node_modules/@esbuild/darwin-arm64/bin/esbuild --service", kind: "process", own: true, depth: 1, cpu: 0, memoryBytes: 20971520, upSeconds: 570, ports: [] },
  ],
  envNames: ["HOME", "NODE_ENV", "PATH"],
  envSource: "ps -E (names only, values are never read into MacBolt)",
  logHints: [{ label: "Output", path: "/p/web/logs/dev.log", display: "/p/web/logs/dev.log", source: "lsof -p (fd 1)" }],
  readAt: new Date().toISOString(),
};

const db: Container = {
  id: "3f1c2d9a7b6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a", shortId: "3f1c2d9a7b6e", name: "speakr-db-1", image: "postgres:16",
  state: "running", running: true, status: "Up 27 hours", exitCode: null, ports: "0.0.0.0:5432->5432/tcp", hostPorts: [5432],
  url: "http://localhost:5432", composeProject: "speakr", composeService: "db", composeDir: "/p/speakr", project: "/p/speakr", projectName: "speakr",
  created: "2026-12-20T10:11:12+01:00", runningFor: "4 days ago", networks: "speakr_default", size: "0B", engine: "OrbStack",
};
const crashed: Container = {
  ...db, id: "aa11bb22cc33dd44ee55ff6677889900aa11bb22cc33dd44ee55ff6677889900", shortId: "aa11bb22cc33", name: "speakr-app-1", image: "speakr-app",
  state: "exited", running: false, status: "Exited (137) 2 hours ago", exitCode: 137, ports: "", hostPorts: [], url: null, composeService: "app",
};
const containersList: ContainersList = {
  available: true, runtime: "OrbStack", tool: "docker", canRestart: true,
  counts: { containers: 2, running: 1, images: 1, composeProjects: 1 },
  containers: [db, crashed],
  images: [{ id: "sha256:111", repository: "postgres", tag: "16", size: "438MB", created: "2026-11-01T08:00:00+00:00", createdSince: "7 weeks ago", usedBy: 1 }],
  composeProjects: [{ name: "speakr", workingDir: "/p/speakr", workingDirDisplay: "/p/speakr", project: "/p/speakr", projectName: "speakr", containers: 2, running: 1, services: ["db", "app"] }],
  source: "docker ps -a",
};
const containersMissing: ContainersList = {
  available: false, reason: "Apple container is installed, but its service is not started.", fix: "container system start",
  runtime: "Apple container", canStartRuntime: true, containers: [], images: [], composeProjects: [],
  counts: { containers: 0, running: 0, images: 0, composeProjects: 0 },
};
const containerDetail: ContainerDetail = {
  available: true, found: true, runtime: "OrbStack", tool: "docker", canRestart: true, container: crashed,
  inspect: {
    imageId: "sha256:abcd", startedAt: "2026-12-23T08:00:00+00:00", finishedAt: "2026-12-24T12:00:00+00:00", exitCode: 137, error: "", health: "",
    restartPolicy: "unless-stopped", restartCount: 2, command: "node server.js", entrypoint: "", workingDir: "/app", user: "", logDriver: "json-file",
    mounts: [{ kind: "bind", source: "/p/speakr/data", sourceDisplay: "/p/speakr/data", destination: "/data", readOnly: false, project: "/p/speakr", projectName: "speakr" }],
    envNames: ["DATABASE_URL", "PATH"],
    networks: [{ name: "speakr_default", ip: "172.18.0.3", gateway: "172.18.0.1", aliases: "app" }],
    ports: [{ container: "3000/tcp", hostIp: "0.0.0.0", hostPort: "8899" }],
    composeFiles: "/p/speakr/docker-compose.yml",
  },
  siblings: [db],
  logLines: ["2026-12-24T11:59:58.000000001Z listening on 3000", "2026-12-24T12:00:00.000000001Z out of memory"],
  logByDay: [{ day: "2026-12-24", lines: 2 }],
  sources: { list: "docker ps -a", inspect: "docker inspect speakr-app-1", logs: "docker logs --tail 80 speakr-app-1" },
};

const failedJob: Job = {
  id: "user:com.me.drift-report", label: "com.me.drift-report", scope: "user", scopeLabel: "Yours",
  plistPath: "/Users/me/Library/LaunchAgents/com.me.drift-report.plist", plistDisplay: "~/Library/LaunchAgents/com.me.drift-report.plist",
  program: "/bin/sh", programDisplay: "/bin/sh", arguments: ["/bin/sh", "/p/config/scripts/drift.sh"], commandLine: "/bin/sh /p/config/scripts/drift.sh",
  workingDir: null, schedule: "Daily at 06:00", scheduleKind: "calendar", runAtLoad: false, keepAlive: false, disabled: false, loaded: true, pid: null,
  state: "Failed", lastExit: 1, lastExitText: "1 (error)", failed: true, runs: 12, stdoutPath: "/tmp/drift.log", stderrPath: "/tmp/drift.err",
  project: "/p/config", projectName: "config", canControl: true, nextRun: "2026-12-25T06:00:00+01:00", source: "~/Library/LaunchAgents/com.me.drift-report.plist",
};
const waitingJob: Job = {
  ...failedJob, id: "user:com.me.backup", label: "com.me.backup", state: "Waiting", lastExit: 0, lastExitText: "0 (ok)", failed: false,
  schedule: "Every hour", scheduleKind: "interval", nextRun: null, stdoutPath: null, stderrPath: null, project: null, projectName: null,
};
const systemJob: Job = {
  ...waitingJob, id: "system:us.zoom.ZoomDaemon", label: "us.zoom.ZoomDaemon", scope: "system", scopeLabel: "System", canControl: false,
  schedule: "On demand", scheduleKind: "demand", plistDisplay: "/Library/LaunchDaemons/us.zoom.ZoomDaemon.plist",
};
const folders = [
  { path: "~/Library/LaunchAgents", scope: "user", scopeLabel: "Yours" },
  { path: "/Library/LaunchAgents", scope: "all", scopeLabel: "All users" },
  { path: "/Library/LaunchDaemons", scope: "system", scopeLabel: "System" },
];
const jobsList: JobsList = {
  jobs: [failedJob, waitingJob, systemJob],
  counts: { total: 3, running: 0, failed: 1, yours: 2 },
  folders,
  sources: { state: "launchctl list", detail: "launchctl print" },
};
const jobDetail: JobDetail = {
  found: true,
  job: failedJob,
  fields: [
    { key: "Label", value: "com.me.drift-report", source: "~/Library/LaunchAgents/com.me.drift-report.plist" },
    { key: "EnvironmentVariables", value: "API_TOKEN, PATH (names only)", source: "~/Library/LaunchAgents/com.me.drift-report.plist" },
  ],
  launchd: { state: "not running", type: "LaunchAgent", runs: 12, lastExit: 1, pid: null, program: "/bin/sh", arguments: ["/bin/sh", "/p/config/scripts/drift.sh"], source: "launchctl print gui/501/com.me.drift-report" },
  envNames: ["API_TOKEN", "PATH"],
  logs: [
    { kind: "Output", which: "out", log: { path: "/tmp/drift.log", display: "/tmp/drift.log", exists: true, readable: true, size: 64, modified: "2026-12-24T06:00:02+01:00", lines: ["2026-12-24 06:00:01 comparing 87 skills", "2026-12-24 06:00:02 error: source folder missing"] } },
    { kind: "Errors", which: "err", log: { path: "/tmp/drift.err", display: "/tmp/drift.err", exists: false, readable: false, size: null, modified: null, lines: [] } },
  ],
  logByDay: [{ day: "2026-12-23", lines: 2 }, { day: "2026-12-24", lines: 2 }],
  target: "gui/501/com.me.drift-report",
};

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

// ── Running ────────────────────────────────────────────────────────────────

describe("Running", () => {
  it("lists servers and agents with one value per cell", async () => {
    renderScreen(<Live />, { path: "/running", mock: { "running.list": runningList } });
    const row = (await screen.findByText("node vite.js")).closest("tr")!;
    expect(within(row).getByText(":5173")).toBeInTheDocument();
    expect(within(row).getByText("Your network")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "web" })).toHaveAttribute("href", "/projects/%2Fp%2Fweb");
    expect(within(row).getByText("9m")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Claude Code 501" })).toHaveAttribute("href", "/running/501");
    // A database has no page to open: its suggested step is its detail screen.
    const dbRow = screen.getByText("postgres").closest("tr")!;
    expect(within(dbRow).queryByRole("button", { name: "Open" })).not.toBeInTheDocument();
    expect(within(dbRow).getByRole("button", { name: "Details" })).toBeInTheDocument();
    const agentRow = screen.getByText("Claude Code").closest("tr")!;
    expect(within(agentRow).getByText("ttys001")).toBeInTheDocument();
    expect(within(agentRow).getByRole("button", { name: "Details" })).toBeInTheDocument();
    for (const header of ["What", "Suggested", "Up", "CPU", "Memory", "PID", "Command"]) {
      expect(screen.getAllByRole("columnheader", { name: header }).length).toBe(2);
    }
    // An agent's port is its editor connection, not an address: only servers show one.
    expect(screen.getAllByRole("columnheader", { name: "Port" }).length).toBe(1);
  });

  it("names an agent by the session it has open and leads there", async () => {
    const mock = { ...runningList, agents: runningList.agents.map((a) => ({ ...a, session: { id: "s-1", name: "Fix the cart", status: "idle" } })) };
    renderScreen(<Live />, { path: "/running", mock: { "running.list": mock } });
    expect(await screen.findByRole("link", { name: "Fix the cart" })).toHaveAttribute("href", "/sessions/s-1");
    expect(screen.getByRole("button", { name: "Answer" })).toBeInTheDocument();
    expect(screen.getByText("Waiting for you")).toBeInTheDocument();
    expect(screen.getByText("1 running · 1 waiting for you")).toBeInTheDocument();
  });

  it("opens the detail screen of the row that is clicked", async () => {
    const { calls } = renderScreen(<Live />, { path: "/running", mock: { "running.list": runningList, "running.get": runningDetail } });
    await userEvent.click(await screen.findByText("node vite.js"));
    expect(await screen.findByRole("heading", { name: "node vite.js on port 5173" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "running.get")?.args.id).toBe("503");
    expect(screen.getByText("HOME NODE_ENV PATH", { collapseWhitespace: true })).toBeInTheDocument();
    expect(screen.getByText("/p/web/logs/dev.log")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "zsh (502)" })).toHaveAttribute("href", "/running/502");
    expect(screen.getByRole("img", { name: "Flowchart" })).toBeInTheDocument();
    expect(screen.getAllByText("esbuild").length).toBeGreaterThan(0);
  });

  it("shows the exact kill command and waits before stopping", async () => {
    const preview = { effect: "Stops node vite.js on port 5173 in web.", command: "kill 503", cwd: null, destructive: true };
    const { calls } = renderScreen(<Live />, {
      path: "/running",
      mock: { "running.list": runningList, "running.stop": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Stopped node vite.js" } : { preview }) },
    });
    const row = (await screen.findByText("node vite.js")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Stop" }));
    expect(await screen.findByText("kill 503")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "running.stop" && c.args.confirm)).toBe(false);
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "running.stop" && c.args.confirm === true && c.args.pid === 503)).toBe(true));
  });

  it("opens a server in the current context", async () => {
    useUi.setState({ context, filterToContext: false });
    const { calls } = renderScreen(<Live />, { path: "/running", mock: { "running.list": runningList, "running.open": { done: true, ok: true } } });
    const row = (await screen.findByText("node vite.js")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "running.open")).toBe(true));
    const sent = calls.find((c) => c.cmd === "running.open")!;
    expect(sent.args.id).toBe("503");
    expect((sent.args.context as { id: string }).id).toBe("/p/web");
  });

  it("filters to the header context", async () => {
    useUi.setState({ context, filterToContext: true });
    renderScreen(<Live />, { path: "/running", mock: { "running.list": runningList } });
    expect(await screen.findByText("node vite.js")).toBeInTheDocument();
    expect(screen.queryByText("Claude Code")).not.toBeInTheDocument();
    expect(screen.getByText("Nothing here for web")).toBeInTheDocument();
  });

  it("says so when nothing is running", async () => {
    renderScreen(<Live />, { path: "/running", mock: { "running.list": { ...runningList, servers: [], agents: [], counts: { servers: 0, agents: 0, exposed: 0 } } } });
    expect(await screen.findByText("No local servers are running")).toBeInTheDocument();
    expect(screen.getByText("No coding agents are running")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Projects" })).toBeInTheDocument();
  });

  it("shows the error and a retry when the list cannot be read", async () => {
    renderScreen(<Live />, {
      path: "/running",
      mock: (cmd: string) => {
        if (cmd === "running.list") throw new Error("lsof did not finish within 8 seconds");
        return {};
      },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("lsof did not finish within 8 seconds");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("says a process has ended instead of failing", async () => {
    renderScreen(<Live />, { path: "/running/4242", mock: { "running.get": { found: false, id: "4242", reason: "Process 4242 is no longer running." } } });
    expect(await screen.findByText("This process has ended")).toBeInTheDocument();
    expect(screen.getByText("Process 4242 is no longer running.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to Running" })).toBeInTheDocument();
  });
});

// ── Containers ─────────────────────────────────────────────────────────────

describe("Containers", () => {
  it("says why there are none and how to fix it when the runtime is off", async () => {
    renderScreen(<Live />, { path: "/containers", mock: { "containers.list": containersMissing } });
    expect(await screen.findByText("Apple container is installed, but its service is not started.")).toBeInTheDocument();
    expect(screen.getByText("container system start")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start Apple container" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("offers no start button when nothing is installed", async () => {
    renderScreen(<Live />, {
      path: "/containers",
      mock: { "containers.list": { ...containersMissing, reason: "No container runtime is installed on this Mac (looked for docker, podman and container).", fix: "brew install --cask orbstack", runtime: null, canStartRuntime: false } },
    });
    expect(await screen.findByText("brew install --cask orbstack")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Start/ })).not.toBeInTheDocument();
  });

  it("lists containers, compose projects and images", async () => {
    renderScreen(<Live />, { path: "/containers", mock: { "containers.list": containersList } });
    const row = (await screen.findByText("speakr-db-1")).closest("tr")!;
    expect(within(row).getByText("postgres:16")).toBeInTheDocument();
    expect(within(row).getAllByRole("link", { name: "speakr" }).map((a) => a.getAttribute("href"))).toEqual(["/projects/%2Fp%2Fspeakr", "/containers/compose%3Aspeakr"]);
    expect(within(row).getByRole("button", { name: "Open" })).toBeInTheDocument();
    const bad = screen.getByText("speakr-app-1").closest("tr")!;
    expect(within(bad).getByRole("button", { name: "Open log" })).toBeInTheDocument();
    expect(within(bad).getByText("137")).toBeInTheDocument();
    expect(screen.getByText("438MB")).toBeInTheDocument();
    expect(screen.getByText("db, app")).toBeInTheDocument();
  });

  it("opens a container's detail with its log and inspect facts", async () => {
    const { calls } = renderScreen(<Live />, { path: "/containers", mock: { "containers.list": containersList, "containers.get": containerDetail } });
    await userEvent.click(await screen.findByText("speakr-app-1"));
    expect(await screen.findByRole("heading", { name: "speakr-app-1" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "containers.get")?.args.id).toBe(crashed.id);
    expect(screen.getByLabelText("Last log lines of speakr-app-1")).toHaveTextContent("out of memory");
    expect(screen.getByText("DATABASE_URL PATH", { collapseWhitespace: true })).toBeInTheDocument();
    expect(screen.getByText("unless-stopped")).toBeInTheDocument();
    expect(screen.getByText("/data")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Bar chart of Log lines" })).toBeInTheDocument();
  });

  it("opens a compose project from its row", async () => {
    renderScreen(<Live />, { path: `/containers/${encodeURIComponent("compose:speakr")}`, mock: { "containers.list": containersList } });
    expect(await screen.findByText("Compose project with 1 of 2 containers running.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "speakr" })).toBeInTheDocument();
    expect(screen.getByText("speakr-db-1")).toBeInTheDocument();
  });

  it("says a container is gone instead of failing", async () => {
    renderScreen(<Live />, { path: "/containers/abc", mock: { "containers.get": { available: true, found: false, id: "abc", reason: "That container is not in the runtime's list any more." } } });
    expect(await screen.findByText("This container is gone")).toBeInTheDocument();
  });
});

// ── Background jobs ────────────────────────────────────────────────────────

describe("Background jobs", () => {
  it("lists jobs and marks the failed one", async () => {
    renderScreen(<Live />, { path: "/jobs", mock: { "jobs.list": jobsList } });
    const row = (await screen.findByText("com.me.drift-report")).closest("tr")!;
    expect(within(row).getByText("Failed")).toBeInTheDocument();
    expect(within(row).getByText("1 (error)")).toBeInTheDocument();
    expect(within(row).getByText("Daily at 06:00")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Open log" })).toBeInTheDocument();
    expect(row.className).toContain("bg-stop-soft");
    // A healthy waiting job needs nothing: Details is suggested, Run now stays available beside it.
    const waiting = screen.getByText("com.me.backup").closest("tr")!;
    expect(within(waiting).getAllByRole("button").map((b) => b.textContent)).toEqual(["Details", "Run now"]);
    const system = screen.getByText("us.zoom.ZoomDaemon").closest("tr")!;
    expect(within(system).queryByRole("button", { name: "Run now" })).not.toBeInTheDocument();
    for (const header of ["Label", "Suggested", "State", "Last exit", "Schedule", "Project", "Program"]) {
      expect(screen.getByRole("columnheader", { name: header })).toBeInTheDocument();
    }
  });

  it("leads from Open log to the job's log", async () => {
    const { calls } = renderScreen(<Live />, { path: "/jobs", mock: { "jobs.list": jobsList, "jobs.get": jobDetail } });
    const row = (await screen.findByText("com.me.drift-report")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Open log" }));
    expect(await screen.findByRole("heading", { name: "com.me.drift-report" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "jobs.get")?.args.id).toBe("user:com.me.drift-report");
    expect(screen.getByLabelText("Last lines of /tmp/drift.log")).toHaveTextContent("error: source folder missing");
    expect(screen.getByText("The log file does not exist yet")).toBeInTheDocument();
    expect(screen.getByText("API_TOKEN, PATH (names only)")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Flowchart" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run now" })).toBeInTheDocument();
  });

  it("runs a job after its preview without asking, because starting is not destructive", async () => {
    const preview = { effect: "Asks launchd to run com.me.backup now.", command: "launchctl kickstart gui/501/com.me.backup", cwd: null, destructive: false };
    const { calls } = renderScreen(<Live />, {
      path: "/jobs",
      mock: { "jobs.list": jobsList, "jobs.start": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Started com.me.backup" } : { preview }) },
    });
    const row = (await screen.findByText("com.me.backup")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Run now" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "jobs.start").length).toBe(2));
    expect(calls.filter((c) => c.cmd === "jobs.start")[1].args).toMatchObject({ id: "user:com.me.backup", confirm: true });
  });

  it("says where jobs would come from when there are none", async () => {
    renderScreen(<Live />, { path: "/jobs", mock: { "jobs.list": { ...jobsList, jobs: [], counts: { total: 0, running: 0, failed: 0, yours: 0 } } } });
    expect(await screen.findByText("No background jobs")).toBeInTheDocument();
    expect(screen.getByText("~/Library/LaunchAgents")).toBeInTheDocument();
  });

  it("says a job is gone instead of failing", async () => {
    renderScreen(<Live />, { path: `/jobs/${encodeURIComponent("user:com.me.old")}`, mock: { "jobs.get": { found: false, id: "user:com.me.old" } } });
    expect(await screen.findByText("This job is gone")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "com.me.old" })).toBeInTheDocument();
  });
});
