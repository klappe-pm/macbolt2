import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRoutes } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { fmt } from "@/components/bolt";
import { fieldValue } from "@/lib/datasets";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { datasets, routes } from "./index";
import { containerFailed, findImage, imageUsedBy, oneOf, suggestProc } from "./parts";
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
  sources: {
    ports: "lsof -nP -iTCP -sTCP:LISTEN", processes: "ps -axww", folders: "lsof -a -d cwd", sessions: "~/.claude/sessions/<pid>.json",
    projects: "the working folder, matched to your project folders", env: "ps -E (names only, values are never read into MacBolt)", files: "lsof -nP -p <pid>",
  },
  problems: [],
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
  sources: runningList.sources,
  problems: [],
};

const db: Container = {
  id: "3f1c2d9a7b6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a", shortId: "3f1c2d9a7b6e", name: "ledger-db-1", image: "postgres:16",
  state: "running", running: true, status: "Up 27 hours", exitCode: null, ports: "0.0.0.0:5432->5432/tcp", hostPorts: [5432],
  url: null, composeProject: "ledger", composeService: "db", composeDir: "/p/ledger", project: "/p/ledger", projectName: "ledger",
  created: "2026-12-20T10:11:12+01:00", runningFor: "4 days ago", networks: "ledger_default", size: "0B", sizeBytes: 0, engine: "OrbStack",
};
const web: Container = {
  ...db, id: "feedfacefeedfacefeedfacefeedfacefeedfacefeedfacefeedfacefeedface", shortId: "feedfacefeed", name: "ledger-web-1", image: "nginx:1.27",
  status: "Up 3 minutes", ports: "0.0.0.0:8080->80/tcp", hostPorts: [8080], url: "http://localhost:8080", composeService: "web", size: "1.2GB (virtual 190MB)", sizeBytes: 1_200_000_000,
};
const crashed: Container = {
  ...db, id: "aa11bb22cc33dd44ee55ff6677889900aa11bb22cc33dd44ee55ff6677889900", shortId: "aa11bb22cc33", name: "ledger-app-1", image: "ledger-app",
  state: "exited", running: false, status: "Exited (1) 2 hours ago", exitCode: 1, ports: "", hostPorts: [], url: null, composeService: "app",
};
const containersList: ContainersList = {
  available: true, runtime: "OrbStack", tool: "docker", canRestart: true,
  counts: { containers: 3, running: 2, images: 1, composeProjects: 1 },
  containers: [db, crashed, web],
  images: [{ id: "sha256:111", repository: "postgres", tag: "16", size: "438MB", sizeBytes: 438_000_000, created: "2026-11-01T08:00:00+00:00", createdSince: "7 weeks ago", usedBy: 1 }],
  composeProjects: [{ name: "ledger", workingDir: "/p/ledger", workingDirDisplay: "/p/ledger", project: "/p/ledger", projectName: "ledger", containers: 3, running: 2, services: ["db", "app", "web"] }],
  source: "docker ps -a",
  imagesProblem: null,
  sources: { list: "docker ps -a", images: "docker images", compose: "labels com.docker.compose.*" },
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
    mounts: [{ kind: "bind", source: "/p/ledger/data", sourceDisplay: "/p/ledger/data", destination: "/data", readOnly: false, project: "/p/ledger", projectName: "ledger" }],
    envNames: ["DATABASE_URL", "PATH"],
    networks: [{ name: "ledger_default", ip: "172.18.0.3", gateway: "172.18.0.1", aliases: "app" }],
    ports: [{ container: "3000/tcp", hostIp: "0.0.0.0", hostPort: "8899" }],
    composeFiles: "/p/ledger/docker-compose.yml",
  },
  siblings: [db],
  logLines: ["2026-12-24T11:59:58.000000001Z listening on 3000", "2026-12-24T12:00:00.000000001Z out of memory"],
  logByDay: [{ day: "2026-12-24", lines: 2 }],
  sources: { list: "docker ps -a", inspect: "docker inspect ledger-app-1", logs: "docker logs --tail 80 ledger-app-1" },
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
    {
      kind: "Output", which: "out", byDay: [{ day: "2026-12-23", lines: 2 }, { day: "2026-12-24", lines: 2 }],
      log: { path: "/tmp/drift.log", display: "/tmp/drift.log", exists: true, readable: true, size: 64, modified: "2026-12-24T06:00:02+01:00", lines: ["2026-12-24 06:00:01 comparing 87 skills", "2026-12-24 06:00:02 error: source folder missing"] },
    },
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
    // "Started by" is one value: the parent's name, leading to its record.
    expect(within(row).getByRole("link", { name: "Claude Code" })).toHaveAttribute("href", "/running/501");
    expect(within(row).getByRole("link", { name: "node vite.js" })).toHaveAttribute("href", "/running/503");
    // A database has no page to open: its suggested step is its detail screen.
    const dbRow = screen.getByText("postgres").closest("tr")!;
    expect(within(dbRow).queryByRole("button", { name: /^Open/ })).not.toBeInTheDocument();
    // A row's button names what it acts on for a screen reader; the label on screen stays short.
    expect(within(dbRow).getByRole("button", { name: "Details postgres" })).toHaveTextContent("Details");
    const agentRow = screen.getByText("ttys001").closest("tr")!;
    expect(within(agentRow).getByRole("link", { name: "Claude Code" })).toHaveAttribute("href", "/running/501");
    expect(within(agentRow).getByRole("button", { name: "Details Claude Code" })).toBeInTheDocument();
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
    expect(screen.getByRole("button", { name: "Answer Fix the cart" })).toBeInTheDocument();
    expect(screen.getAllByText("Waiting for you").length).toBeGreaterThan(0); // the state cell and the filter chip
    // The count is a link to the filtered table, with the filter in the address.
    expect(screen.getByRole("link", { name: "1 waiting for you" })).toHaveAttribute("href", "/running?agents=waiting");
    expect(screen.getByRole("link", { name: "1 reachable from your network" })).toHaveAttribute("href", "/running?reach=network");
  });

  it("filters to the servers reachable from the network when the address says so", async () => {
    renderScreen(<Live />, { path: "/running?reach=network", mock: { "running.list": runningList } });
    expect(await screen.findByText("node vite.js")).toBeInTheDocument();
    expect(screen.queryByText("postgres")).not.toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Servers" })).getByRole("button", { pressed: true })).toHaveTextContent("Reachable from your network");
    // The agents table is not filtered by a server filter.
    expect(screen.getByText("ttys001")).toBeInTheDocument();
  });

  it("says which read did not finish instead of showing an empty table as the truth", async () => {
    const problem = "Working folders could not be read (lsof did not finish within 8 seconds), so servers are shown without their folder or project.";
    renderScreen(<Live />, { path: "/running", mock: { "running.list": { ...runningList, problems: [problem] } } });
    expect(await screen.findByText(problem)).toBeInTheDocument();
    expect(screen.getByText("Not fully read")).toBeInTheDocument();
    expect(screen.getByText("node vite.js")).toBeInTheDocument();
  });

  it("opens the detail screen of the row that is clicked", async () => {
    const { calls } = renderScreen(<Live />, { path: "/running", mock: { "running.list": runningList, "running.get": runningDetail } });
    await userEvent.click(await screen.findByText("node vite.js"));
    expect(await screen.findByRole("heading", { name: "node vite.js on port 5173" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "running.get")?.args.id).toBe("503");
    expect(screen.getByText("HOME NODE_ENV PATH", { collapseWhitespace: true })).toBeInTheDocument();
    expect(screen.getByText("/p/web/logs/dev.log")).toBeInTheDocument();
    for (const a of screen.getAllByRole("link", { name: "zsh" })) expect(a).toHaveAttribute("href", "/running/502");
    expect(screen.getByRole("group", { name: "Flowchart" })).toBeInTheDocument(); // its boxes can be picked, so it is not a picture
    expect(screen.getAllByText("esbuild").length).toBeGreaterThan(0);
    // Every fact says where it was read from.
    expect(screen.getAllByText("ps -axww").length).toBeGreaterThan(0);
    expect(screen.getByText("lsof -p (fd 1)")).toBeInTheDocument();
  });

  it("opens the process's folder by pid and its log file by a path the core listed, with no context asked", async () => {
    const { calls } = renderScreen(<Live />, {
      path: "/running/503",
      mock: { "running.get": runningDetail, "running.openFolder": { done: true, ok: true }, "running.openLog": { done: true, ok: true } },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Open in Terminal node vite.js" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "running.openFolder")?.args).toMatchObject({ pid: 503 }));
    expect(calls.find((c) => c.cmd === "running.openFolder")?.args).not.toHaveProperty("context");
    // The path is one running.get answered with (lsof listed it); the core checks it against lsof again before opening.
    await userEvent.click(screen.getByRole("button", { name: "Open file /p/web/logs/dev.log" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "running.openLog")?.args).toMatchObject({ pid: 503, path: "/p/web/logs/dev.log" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers a terminal in a plain child process's folder, but not in the system's", async () => {
    const child: Proc = { ...server, id: "777", pid: 777, ppid: 503, kind: "process", name: "esbuild", port: null, ports: [], url: null, reach: null, exposed: false, project: null, projectName: null, cwd: "/p/web/node_modules", cwdDisplay: "/p/web/node_modules" };
    const { calls } = renderScreen(<Live />, {
      path: "/running/777",
      mock: { "running.get": { ...runningDetail, process: child, canStop: false, parents: [], children: [], logHints: [] }, "running.openFolder": { done: true, ok: true } },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Open in Terminal esbuild" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "running.openFolder")?.args).toMatchObject({ pid: 777 }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(); // the core takes the folder from lsof: no context to ask for
  });

  it("offers no terminal for a process that is not yours", async () => {
    const system: Proc = { ...server, id: "1", pid: 1, ppid: 0, kind: "process", name: "launchd", port: null, ports: [], url: null, reach: null, exposed: false, project: null, projectName: null, cwd: "/", cwdDisplay: "/" };
    renderScreen(<Live />, { path: "/running/1", mock: { "running.get": { ...runningDetail, process: system, own: false, canStop: false, parents: [], children: [], logHints: [] } } });
    expect(await screen.findByRole("heading", { name: "launchd" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open in Terminal/ })).not.toBeInTheDocument();
  });

  it("opens a terminal for a server in no project without asking for a context", async () => {
    const stray: Proc = { ...database, id: "909", pid: 909, name: "python server.py", project: null, projectName: null, cwd: "/Users/me/tmp/srv", cwdDisplay: "~/tmp/srv" };
    const { calls } = renderScreen(<Live />, { path: "/running", mock: { "running.list": { ...runningList, servers: [stray] }, "running.openFolder": { done: true, ok: true } } });
    await userEvent.click(await screen.findByRole("button", { name: "Open in Terminal python server.py" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "running.openFolder")?.args).toEqual({ pid: 909 }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("suggests a look, not a kill, for an old server in no project", async () => {
    const old: Proc = { ...database, id: "909", pid: 909, name: "python server.py", project: null, projectName: null, upSeconds: 3 * 86_400 };
    renderScreen(<Live />, { path: "/running", mock: { "running.list": { ...runningList, servers: [old] } } });
    const row = (await screen.findByText("python server.py")).closest("tr")!;
    expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["Review", "Open in Terminal", "Stop"]);
  });

  it("shows the exact kill command and waits before stopping", async () => {
    const preview = { effect: "Stops node vite.js on port 5173 in web.", command: "kill 503", cwd: null, destructive: true };
    const { calls } = renderScreen(<Live />, {
      path: "/running",
      mock: { "running.list": runningList, "running.stop": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Stopped node vite.js" } : { preview }) },
    });
    const row = (await screen.findByText("node vite.js")).closest("tr")!;
    const stop = within(row).getByRole("button", { name: "Stop node vite.js" }); // what VoiceOver reads
    expect(stop).toHaveTextContent("Stop"); // what is drawn
    await userEvent.click(stop);
    expect(await screen.findByText("kill 503")).toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "running.stop" && c.args.confirm)).toBe(false);
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "running.stop" && c.args.confirm === true && c.args.pid === 503)).toBe(true));
  });

  it("opens a server by id without asking for a context, which the core never reads", async () => {
    // No context is set: a launch would ask "Which context?" and throw the answer away.
    const { calls } = renderScreen(<Live />, { path: "/running", mock: { "running.list": runningList, "running.open": { done: true, ok: true } } });
    const row = (await screen.findByText("node vite.js")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Open node vite.js" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "running.open")).toBe(true));
    const sent = calls.find((c) => c.cmd === "running.open")!;
    expect(sent.args.id).toBe("503");
    expect(sent.args).not.toHaveProperty("context");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("filters to the header context", async () => {
    useUi.setState({ context, filterToContext: true });
    renderScreen(<Live />, { path: "/running", mock: { "running.list": runningList } });
    expect(await screen.findByText("node vite.js")).toBeInTheDocument();
    expect(screen.queryByText("ttys001")).not.toBeInTheDocument();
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
    const row = (await screen.findByText("ledger-db-1")).closest("tr")!;
    expect(within(row).getByText("postgres:16")).toBeInTheDocument();
    expect(within(row).getAllByRole("link", { name: "ledger" }).map((a) => a.getAttribute("href"))).toEqual(["/projects/%2Fp%2Fledger", "/containers/compose%3Aledger"]);
    // A database's port is not a page: nothing to open, its log is the next step. The web container opens.
    expect(within(row).queryByRole("button", { name: /^Open/ })).not.toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "See log ledger-db-1" })).toBeInTheDocument();
    expect(within(row).getByText("Running")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "postgres:16" })).toHaveAttribute("href", "/containers/image%3Apostgres%3A16");
    const webRow = screen.getByText("ledger-web-1").closest("tr")!;
    expect(within(webRow).getByRole("button", { name: "Open ledger-web-1" })).toBeInTheDocument();
    const bad = screen.getByText("ledger-app-1").closest("tr")!;
    expect(within(bad).getByRole("button", { name: "See log ledger-app-1" })).toBeInTheDocument();
    expect(within(bad).getByText("Crashed")).toBeInTheDocument();
    expect(within(bad).getByText("1", { selector: "td, td *" })).toBeInTheDocument();
    expect(screen.getByText("438MB")).toBeInTheDocument();
    expect(screen.getByText("db, app, web")).toBeInTheDocument();
    // Counts lead to the filtered table.
    expect(screen.getByRole("link", { name: "2 running" })).toHaveAttribute("href", "/containers?state=running");
    expect(screen.getByRole("link", { name: "1 crashed" })).toHaveAttribute("href", "/containers?state=failed");
  });

  it("filters the containers the address names", async () => {
    renderScreen(<Live />, { path: "/containers?state=failed", mock: { "containers.list": containersList } });
    expect(await screen.findByText("ledger-app-1")).toBeInTheDocument();
    expect(screen.queryByText("ledger-db-1")).not.toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Containers" })).getByRole("button", { pressed: true })).toHaveTextContent("Crashed");
    expect(screen.getByRole("link", { name: "1 crashed" })).toBeInTheDocument(); // the counts still name the whole list
  });

  it("says why images are missing instead of an empty table", async () => {
    renderScreen(<Live />, { path: "/containers", mock: { "containers.list": { ...containersList, images: [], imagesProblem: "docker images did not answer: permission denied" } } });
    expect(await screen.findByText("Images could not be listed")).toBeInTheDocument();
    expect(screen.getByText("docker images did not answer: permission denied")).toBeInTheDocument();
  });

  it("opens a container's detail with its log and inspect facts", async () => {
    const { calls } = renderScreen(<Live />, { path: "/containers", mock: { "containers.list": containersList, "containers.get": containerDetail } });
    await userEvent.click(await screen.findByText("ledger-app-1"));
    expect(await screen.findByRole("heading", { name: "ledger-app-1" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "containers.get")?.args.id).toBe(crashed.id);
    expect(screen.getByLabelText("Last log lines of ledger-app-1")).toHaveTextContent("out of memory");
    expect(screen.getByText("DATABASE_URL PATH", { collapseWhitespace: true })).toBeInTheDocument();
    expect(screen.getByText("unless-stopped")).toBeInTheDocument();
    expect(screen.getByText("/data")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start ledger-app-1" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Bar chart of Log lines" })).toBeInTheDocument(); // a day can be picked
    expect(screen.getAllByText("Crashed").length).toBeGreaterThan(0); // the plain word
    expect(screen.getByText("Exited (1) 2 hours ago")).toBeInTheDocument(); // the runtime's own words, in their own row
    expect(screen.getAllByText("docker inspect ledger-app-1").length).toBeGreaterThan(0);
  });

  it("reads one day's lines from the long tail when the address names a day, and offers every day", async () => {
    // The detail carries only 2 lines; the long read has the earlier day's line too. The screen must show the long read.
    const longer = { available: true, found: true, id: crashed.id, name: crashed.name, lines: ["2026-12-23T22:00:00Z started", ...containerDetail.logLines!], byDay: [{ day: "2026-12-23", lines: 1 }, { day: "2026-12-24", lines: 2 }], logProblem: null };
    const { calls } = renderScreen(<Live />, { path: `/containers/${encodeURIComponent(crashed.id)}?day=2026-12-24`, mock: { "containers.get": containerDetail, "containers.logs": longer } });
    const log = await screen.findByRole("region", { name: /Log lines of ledger-app-1 on/ });
    expect(calls.find((c) => c.cmd === "containers.logs")?.args).toMatchObject({ id: crashed.id, tail: 2000 });
    expect(log).toHaveTextContent("out of memory");
    expect(log).not.toHaveTextContent("started");
    expect(screen.getByRole("button", { pressed: true })).toHaveTextContent("2");
    // The way back: the chips offer every day, and the other day is there because the long read counted it.
    expect(screen.getByRole("button", { name: /^Every day/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${fmt.day("2026-12-23")}`) }));
    expect(await screen.findByRole("region", { name: `Log lines of ledger-app-1 on ${fmt.day("2026-12-23")}` })).toHaveTextContent("started");
  });

  it("says so when the long read fails instead of passing the short tail off as it", async () => {
    renderScreen(<Live />, {
      path: `/containers/${encodeURIComponent(crashed.id)}?tail=2000`,
      mock: { "containers.get": containerDetail, "containers.logs": () => { throw new Error("docker logs timed out"); } },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("docker logs timed out");
    expect(screen.queryByRole("region", { name: /log lines of ledger-app-1/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("lets any published port of a running container be opened, even when its Suggested step is not Open", async () => {
    // A database's port is no page for the Suggested cell, but mongo-express or rabbitmq:management look the same to the
    // words rule, so the ports table opens any published port and the core builds the address from the runtime's list.
    const dbDetail: ContainerDetail = { ...containerDetail, container: db, inspect: { ...containerDetail.inspect!, ports: [{ container: "5432/tcp", hostIp: "0.0.0.0", hostPort: "5432" }] } };
    const { calls } = renderScreen(<Live />, { path: `/containers/${encodeURIComponent(db.id)}`, mock: { "containers.get": dbDetail, "containers.open": { done: true, ok: true } } });
    expect(await screen.findByRole("heading", { name: "ledger-db-1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open ledger-db-1" })).not.toBeInTheDocument(); // no page to suggest
    await userEvent.click(screen.getByRole("button", { name: "Open :5432 ledger-db-1" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "containers.open")?.args).toMatchObject({ id: db.id, port: 5432 }));
  });

  it("says images could not be listed, not that an image is gone, when the read failed", async () => {
    renderScreen(<Live />, { path: `/containers/${encodeURIComponent("image:postgres:16")}`, mock: { "containers.list": { ...containersList, images: [], imagesProblem: "docker images did not answer in 8 seconds." } } });
    expect(await screen.findByText("Images could not be listed")).toBeInTheDocument();
    expect(screen.getByText("docker images did not answer in 8 seconds.")).toBeInTheDocument();
    expect(screen.queryByText("This image is no longer on disk")).not.toBeInTheDocument();
  });

  it("shows a bind mount in Finder and opens the compose file through inspect, from the core's paths", async () => {
    const { calls } = renderScreen(<Live />, {
      path: `/containers/${encodeURIComponent(crashed.id)}`,
      mock: { "containers.get": containerDetail, "inspect.reveal": { done: true, ok: true }, "inspect.open": { done: true, ok: true } },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Show in Finder /p/ledger/data" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.reveal")?.args).toMatchObject({ path: "/p/ledger/data" }));
    await userEvent.click(screen.getByRole("button", { name: "Open /p/ledger/docker-compose.yml" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "inspect.open")?.args).toMatchObject({ path: "/p/ledger/docker-compose.yml" }));
  });

  it("opens an image by its name and lists the containers made from it", async () => {
    renderScreen(<Live />, { path: `/containers/${encodeURIComponent("image:postgres:16")}`, mock: { "containers.list": containersList } });
    expect(await screen.findByRole("heading", { name: "postgres:16" })).toBeInTheDocument();
    expect(screen.getByText("ledger-db-1")).toBeInTheDocument();
    expect(screen.queryByText("ledger-web-1")).not.toBeInTheDocument();
    expect(screen.getAllByText("docker images").length).toBeGreaterThan(0);
  });

  it("keeps two images without a name apart, by id", async () => {
    const none = (id: string) => ({ id, repository: "<none>", tag: "<none>", size: "12MB", sizeBytes: 12_000_000, created: null, createdSince: "3 days ago", usedBy: 0 });
    const list = { ...containersList, images: [...containersList.images, none("sha256:aaa111aaa111"), none("sha256:bbb222bbb222")] };
    renderScreen(<Live />, { path: "/containers", mock: { "containers.list": list } });
    const links = (await screen.findAllByRole("link", { name: "<none>" })).map((a) => a.getAttribute("href"));
    expect(links).toEqual(["/containers/image%3Asha256%3Aaaa111aaa111", "/containers/image%3Asha256%3Abbb222bbb222"]);
    expect(datasets.find((d) => d.id === "running.images")!.detailTo!(none("sha256:bbb222bbb222") as unknown as Record<string, unknown>)).toBe("/containers/image%3Asha256%3Abbb222bbb222");
  });

  it("starts a stopped container after its preview, with no context set", async () => {
    const preview = { effect: "Starts ledger-app-1.", command: "docker start aa11bb22cc33", cwd: null, destructive: false };
    const { calls } = renderScreen(<Live />, {
      path: `/containers/${encodeURIComponent(crashed.id)}`,
      mock: { "containers.get": containerDetail, "containers.start": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Started ledger-app-1" } : { preview }) },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Start ledger-app-1" }));
    await waitFor(() => expect(calls.filter((c) => c.cmd === "containers.start").length).toBe(2));
    expect(calls.filter((c) => c.cmd === "containers.start")[1].args).toMatchObject({ id: crashed.id, confirm: true });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(); // nothing asked: not destructive, and a change needs no context
  });

  it("reads more lines through containers.logs when the address asks for them", async () => {
    const older = "2026-12-22T09:00:00Z first start";
    const more = { available: true, found: true, id: crashed.id, name: crashed.name, lines: [older, ...containerDetail.logLines!], byDay: [{ day: "2026-12-22", lines: 1 }, { day: "2026-12-24", lines: 2 }], logProblem: null };
    const { calls } = renderScreen(<Live />, { path: `/containers/${encodeURIComponent(crashed.id)}?tail=2000`, mock: { "containers.get": containerDetail, "containers.logs": more } });
    expect(await screen.findByRole("region", { name: "Last log lines of ledger-app-1" })).toHaveTextContent("first start");
    expect(calls.find((c) => c.cmd === "containers.logs")?.args).toMatchObject({ id: crashed.id, tail: 2000 });
    // A picked day reads the long tail too, since the chart counted 2000 lines and the detail carries 80.
    const dec22 = fmt.day("2026-12-22");
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${dec22}`) }));
    expect(await screen.findByRole("region", { name: `Log lines of ledger-app-1 on ${dec22}` })).toHaveTextContent("first start");
    expect(screen.getByRole("region", { name: `Log lines of ledger-app-1 on ${dec22}` })).not.toHaveTextContent("out of memory");
  });

  it("still finds an image by its id", async () => {
    renderScreen(<Live />, { path: `/containers/${encodeURIComponent("image:sha256:111")}`, mock: { "containers.list": containersList } });
    expect(await screen.findByRole("heading", { name: "postgres:16" })).toBeInTheDocument();
  });

  it("opens a compose project from its row", async () => {
    renderScreen(<Live />, { path: `/containers/${encodeURIComponent("compose:ledger")}`, mock: { "containers.list": containersList } });
    expect(await screen.findByText("Compose project with 2 of 3 containers running.")).toBeInTheDocument();
    // One value per cell: Running 2, Containers 3; the table below is the drill-down.
    expect(screen.getByRole("row", { name: /^Running 2 / })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /^Containers 3 / })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "ledger" })).toBeInTheDocument();
    expect(screen.getByText("ledger-db-1")).toBeInTheDocument();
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
    expect(within(row).getByRole("button", { name: "See log com.me.drift-report" })).toBeInTheDocument();
    expect(row.className).toContain("bg-stop-soft");
    // A healthy waiting job needs nothing: Details is suggested, Run now stays available beside it.
    const waiting = screen.getByText("com.me.backup").closest("tr")!;
    expect(within(waiting).getAllByRole("button").map((b) => b.textContent)).toEqual(["Details", "Run now", "Show file"]);
    expect(within(row).getByRole("link", { name: "com.me.drift-report" })).toHaveAttribute("href", "/jobs/user%3Acom.me.drift-report");
    // Counts lead to the filtered table.
    expect(screen.getByRole("link", { name: "1 failed" })).toHaveAttribute("href", "/jobs?show=failed");
    expect(screen.getByRole("link", { name: "2 yours" })).toHaveAttribute("href", "/jobs?show=yours");
    const system = screen.getByText("us.zoom.ZoomDaemon").closest("tr")!;
    expect(within(system).queryByRole("button", { name: /^Run now/ })).not.toBeInTheDocument();
    for (const header of ["Label", "Suggested", "State", "Last exit", "Schedule", "Project", "Program"]) {
      expect(screen.getByRole("columnheader", { name: header })).toBeInTheDocument();
    }
  });

  it("leads from Open log to the job's log", async () => {
    const { calls } = renderScreen(<Live />, { path: "/jobs", mock: { "jobs.list": jobsList, "jobs.get": jobDetail } });
    const row = (await screen.findByText("com.me.drift-report")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "See log com.me.drift-report" }));
    expect(await screen.findByRole("heading", { name: "com.me.drift-report" })).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "jobs.get")?.args.id).toBe("user:com.me.drift-report");
    expect(screen.getByLabelText("Last lines of /tmp/drift.log")).toHaveTextContent("error: source folder missing");
    expect(screen.getByText("The log file does not exist yet")).toBeInTheDocument();
    expect(screen.getByText("API_TOKEN, PATH (names only)")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Flowchart" })).toBeInTheDocument(); // its log boxes open the files
    expect(screen.getByRole("button", { name: "Run now com.me.drift-report" })).toBeInTheDocument();
    // Whose it is and what MacBolt may do are two facts, in two rows; every row says where it was read.
    expect(screen.getByText("Start and stop it")).toBeInTheDocument();
    expect(screen.getAllByText("~/Library/LaunchAgents/com.me.drift-report.plist").length).toBeGreaterThan(1);
    expect(screen.getByText("From launchd")).toBeInTheDocument();
  });

  it("says when a picked day's lines are further back than the tail shown", async () => {
    renderScreen(<Live />, { path: `/jobs/${encodeURIComponent(failedJob.id)}?day=2026-12-23`, mock: { "jobs.get": jobDetail } });
    expect(await screen.findByText(`The lines of ${fmt.day("2026-12-23")} are further back than the last 2 shown`)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Open file com.me.drift-report" }).length).toBeGreaterThan(0);
  });

  it("filters the jobs the address names, by the same rule as the count", async () => {
    renderScreen(<Live />, { path: "/jobs?show=yours", mock: { "jobs.list": jobsList } });
    expect(await screen.findByText("com.me.drift-report")).toBeInTheDocument();
    expect(screen.getByText("com.me.backup")).toBeInTheDocument();
    expect(screen.queryByText("us.zoom.ZoomDaemon")).not.toBeInTheDocument();
  });

  it("opens the job's log file and its plist through the core, by id", async () => {
    const { calls } = renderScreen(<Live />, {
      path: `/jobs/${encodeURIComponent(failedJob.id)}`,
      mock: { "jobs.get": jobDetail, "jobs.openLog": { done: true, ok: true }, "jobs.openFile": { done: true, ok: true } },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Open log file com.me.drift-report" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "jobs.openLog")?.args).toMatchObject({ id: failedJob.id, which: "err" }));
    await userEvent.click(screen.getByRole("button", { name: "Open in editor com.me.drift-report" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "jobs.openFile")?.args).toMatchObject({ id: failedJob.id }));
    expect(calls.some((c) => "path" in c.args)).toBe(false); // the core finds the paths; the page sends none
  });

  it("runs a job after its preview without asking, because starting is not destructive", async () => {
    const preview = { effect: "Asks launchd to run com.me.backup now.", command: "launchctl kickstart gui/501/com.me.backup", cwd: null, destructive: false };
    // No context is set: starting a job is a change, so none is asked for (DESIGN.md).
    const { calls } = renderScreen(<Live />, {
      path: "/jobs",
      mock: { "jobs.list": jobsList, "jobs.start": (a: { confirm?: boolean }) => (a.confirm ? { done: true, ok: true, message: "Started com.me.backup" } : { preview }) },
    });
    const row = (await screen.findByText("com.me.backup")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Run now com.me.backup" }));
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

// ── Datasets ───────────────────────────────────────────────────────────────

describe("Running datasets", () => {
  it("have unique ids in the domain's name, and a name field each", () => {
    const ids = datasets.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of datasets) {
      expect(d.id.startsWith("running.")).toBe(true);
      expect(d.domain).toBe("running");
      expect(d.fields.some((f) => f.key === d.nameField)).toBe(true);
      expect(d.listTo.startsWith("/")).toBe(true);
    }
  });

  it("pull their rows from answers shaped like the core's", () => {
    const by = Object.fromEntries(datasets.map((d) => [d.id, d]));
    const procs = (rows: unknown[]) => rows as Proc[];
    expect(procs(by["running.servers"].rows(runningList)).map((r) => r.name)).toEqual(["node vite.js", "postgres"]);
    expect(procs(by["running.agents"].rows(runningList)).map((r) => r.pid)).toEqual([501]);
    expect(by["running.containers"].rows(containersList)).toHaveLength(3);
    expect(by["running.images"].rows(containersList).map((r) => by["running.images"].detailTo!(r))).toEqual(["/containers/image%3Apostgres%3A16"]);
    expect(by["running.composeProjects"].rows(containersList).map((r) => by["running.composeProjects"].detailTo!(r))).toEqual(["/containers/compose%3Aledger"]);
    expect(by["running.jobs"].rows(jobsList)).toHaveLength(3);
    expect((by["running.failedJobs"].rows(jobsList) as unknown as Job[]).map((r) => r.label)).toEqual(["com.me.drift-report"]);
    expect(by["running.failedJobs"].listTo).toBe("/jobs?show=failed");
    const row = server as unknown as Record<string, unknown>;
    expect(by["running.servers"].detailTo!(row)).toBe("/running/503");
    expect(by["running.servers"].tone!(row)).toBe("warn");
  });

  it("name fields that exist on the rows, and mark the numbers numeric", () => {
    const sample: Record<string, object> = {
      "running.servers": server, "running.agents": { ...agent, session: { id: "s-1", name: "Fix the cart", status: "idle" } }, "running.containers": db, "running.images": containersList.images[0],
      "running.composeProjects": containersList.composeProjects[0], "running.jobs": failedJob, "running.failedJobs": failedJob,
    };
    for (const d of datasets) {
      const row = sample[d.id] as Record<string, unknown>;
      for (const f of d.fields) {
        expect(f.key.split(".")[0] in row, `${d.id}: ${f.key}`).toBe(true);
        // Numeric means summable in a count panel: a number that is an id or a code is not.
        if (f.numeric) expect(typeof fieldValue(row, f), `${d.id}: ${f.key}`).toBe("number");
      }
    }
    const agents = datasets.find((d) => d.id === "running.agents")!;
    expect(fieldValue(sample["running.agents"] as Record<string, unknown>, agents.fields.find((f) => f.key === "session.name")!)).toBe("Fix the cart");
  });
});

// ── Regressions ────────────────────────────────────────────────────────────

describe("Running regressions", () => {
  it("does not call a container MacBolt stopped a crash (docker stop gives 143 or 137)", () => {
    for (const exitCode of [137, 143]) expect(containerFailed({ ...crashed, exitCode, status: `Exited (${exitCode}) 1 minute ago` })).toBe(false);
    expect(containerFailed(crashed)).toBe(true);
    expect(containerFailed({ ...crashed, exitCode: 137, state: "dead" })).toBe(true);
  });

  it("reads a bare image name as its latest tag, not the first tag of that repository", () => {
    const image = (tag: string, id: string) => ({ ...containersList.images[0], tag, id });
    const images = [image("15", "sha256:aaa"), image("latest", "sha256:bbb")];
    expect(findImage(images, "postgres")?.tag).toBe("latest");
    const made = { ...db, image: "postgres" };
    expect(images.map((i) => imageUsedBy(made, i))).toEqual([false, true]);
    expect(imageUsedBy({ ...db, image: "postgres@sha256:ccc" }, images[1])).toBe(false);
  });

  it("shows advice that is not a command as plain words", async () => {
    renderScreen(<Live />, {
      path: "/containers",
      mock: { "containers.list": { ...containersMissing, reason: "Docker is installed, but its engine is not running.", fix: "Start your Docker engine, then come back.", fixIsCommand: false, runtime: "Docker", canStartRuntime: false } },
    });
    expect(await screen.findByText(/Start your Docker engine, then come back\./)).toBeInTheDocument();
    expect(screen.queryByText(/To fix it, run/)).not.toBeInTheDocument();
  });

  it("starts the runtime and opens pages without asking for a context the core never reads", async () => {
    const { calls } = renderScreen(<Live />, { path: "/containers", mock: { "containers.list": containersMissing, "containers.startRuntime": { done: true, ok: true } } });
    await userEvent.click(await screen.findByRole("button", { name: "Start Apple container" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "containers.startRuntime")).toBe(true));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const loose = { ...server, project: null, projectName: null, upSeconds: 60 };
    expect(suggestProc(loose).kind).toBe("change");
    expect(suggestProc({ ...agent, project: null, session: { id: "s", name: "x", status: "idle" } }).kind).toBe("change");
  });

  it("ignores a filter value it does not know instead of applying another", async () => {
    expect(oneOf("bogus", ["all", "network"] as const, "all")).toBe("all");
    expect(oneOf("network", ["all", "network"] as const, "all")).toBe("network");
    renderScreen(<Live />, { path: "/containers?state=bogus", mock: { "containers.list": containersList } });
    expect(await screen.findByText("ledger-db-1")).toBeInTheDocument();
    expect(screen.getByText("ledger-app-1")).toBeInTheDocument();
  });

  it("shows every job and server for an unknown filter value", async () => {
    renderScreen(<Live />, { path: "/jobs?show=bogus", mock: { "jobs.list": jobsList } });
    expect(await screen.findByText("us.zoom.ZoomDaemon")).toBeInTheDocument();
  });

  it("keeps the project filter in its empty states and links", async () => {
    renderScreen(<Live />, { path: "/running?project=/p/none", mock: { "running.list": runningList } });
    expect(await screen.findByText("No server is running in none")).toBeInTheDocument();
    expect(screen.getByText("No coding agent is running in none")).toBeInTheDocument();
    expect(screen.queryByText("No local servers are running")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "0 listening" })).toHaveAttribute("href", "/running?project=%2Fp%2Fnone");
  });

  it("does not say an error log's lines are further back when it has none on that day", async () => {
    const errors = { kind: "Errors", which: "err" as const, byDay: [], log: { path: "/tmp/drift.err", display: "/tmp/drift.err", exists: true, readable: true, size: 20, modified: null, lines: ["Traceback (most recent call last):"] } };
    renderScreen(<Live />, { path: `/jobs/${encodeURIComponent(failedJob.id)}?day=2026-12-23`, mock: { "jobs.get": { ...jobDetail, logs: [jobDetail.logs![0], errors] } } });
    expect(await screen.findByText(`The lines of ${fmt.day("2026-12-23")} are further back than the last 2 shown`)).toBeInTheDocument();
    expect(screen.queryByText(`The lines of ${fmt.day("2026-12-23")} are further back than the last 1 shown`)).not.toBeInTheDocument();
    expect(screen.getByText(`No line is dated ${fmt.day("2026-12-23")}`)).toBeInTheDocument();
  });
});
