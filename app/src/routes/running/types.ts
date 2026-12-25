/** Shapes of what the `running.`, `containers.` and `jobs.` commands answer. Field for field what Rust sends. */

export interface Port {
  port: number;
  addresses: string[];
  exposed: boolean;
  url: string;
}

export interface Proc {
  id: string;
  pid: number;
  ppid: number;
  kind: "server" | "agent" | "process";
  name: string;
  command: string;
  commandLine: string;
  cwd: string | null;
  cwdDisplay: string | null;
  project: string | null;
  projectName: string | null;
  port: number | null;
  ports: Port[];
  url: string | null;
  exposed: boolean;
  reach: string | null;
  started: string;
  upSeconds: number;
  cpu: number;
  memoryBytes: number;
  tty: string | null;
  parentAgentPid: number | null;
  parentAgentName: string | null;
  /** The session an agent has open, from the runtime's own status file. */
  session?: { id: string; name: string | null; status: string | null } | null;
}

export interface RunningList {
  servers: Proc[];
  agents: Proc[];
  counts: { servers: number; agents: number; exposed: number };
  readAt: string;
  sources: { ports: string; processes: string; folders: string };
}

export interface Relative {
  id: string;
  pid: number;
  ppid: number;
  name: string;
  commandLine: string;
  kind: string;
  own: boolean;
  depth: number;
  cpu: number;
  memoryBytes: number;
  upSeconds: number;
  ports: number[];
}

export interface OpenFile {
  label: string;
  path: string;
  display: string;
  source: string;
}

export interface RunningDetail {
  found: boolean;
  id?: string;
  reason?: string;
  process?: Proc;
  own?: boolean;
  canStop?: boolean;
  parents?: Relative[];
  children?: Relative[];
  envNames?: string[];
  envSource?: string;
  logHints?: OpenFile[];
  readAt?: string;
}

export interface Container {
  id: string;
  shortId: string;
  name: string;
  image: string;
  state: string;
  running: boolean;
  status: string;
  exitCode: number | null;
  ports: string;
  hostPorts: number[];
  url: string | null;
  composeProject: string | null;
  composeService: string | null;
  composeDir: string | null;
  project: string | null;
  projectName: string | null;
  created: string | null;
  runningFor: string;
  networks: string;
  size: string;
  engine: string;
}

export interface ContainerImage {
  id: string;
  repository: string;
  tag: string;
  size: string;
  created: string | null;
  createdSince: string;
  usedBy: number;
}

export interface ComposeProject {
  name: string;
  workingDir: string | null;
  workingDirDisplay: string | null;
  project: string | null;
  projectName: string | null;
  containers: number;
  running: number;
  services: string[];
}

export interface ContainersList {
  available: boolean;
  reason?: string;
  fix?: string;
  runtime?: string | null;
  tool?: string;
  canStartRuntime?: boolean;
  canRestart?: boolean;
  containers: Container[];
  images: ContainerImage[];
  composeProjects: ComposeProject[];
  counts: { containers: number; running: number; images: number; composeProjects: number };
  source?: string;
}

export interface Mount {
  kind: string;
  source: string;
  sourceDisplay: string;
  destination: string;
  readOnly: boolean;
  project: string | null;
  projectName: string | null;
}

export interface ContainerNetwork {
  name: string;
  ip: string;
  gateway: string;
  aliases: string;
}

export interface PortMap {
  container: string;
  hostIp: string;
  hostPort: string;
}

export interface Inspect {
  imageId: string;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  error: string;
  health: string;
  restartPolicy: string;
  restartCount: number;
  command: string;
  entrypoint: string;
  workingDir: string;
  user: string;
  logDriver: string;
  mounts: Mount[];
  envNames: string[];
  networks: ContainerNetwork[];
  ports: PortMap[];
  composeFiles: string;
}

export interface DayCount {
  day: string;
  lines: number;
}

export interface ContainerDetail {
  available: boolean;
  found: boolean;
  reason?: string;
  fix?: string;
  runtime?: string;
  tool?: string;
  canRestart?: boolean;
  container?: Container;
  inspect?: Inspect | null;
  siblings?: Container[];
  logLines?: string[];
  logByDay?: DayCount[];
  sources?: { list: string; inspect: string; logs: string };
}

export interface Job {
  id: string;
  label: string;
  scope: "user" | "all" | "system" | "loaded";
  scopeLabel: string;
  plistPath: string | null;
  plistDisplay: string | null;
  program: string;
  programDisplay: string;
  arguments: string[];
  commandLine: string;
  workingDir: string | null;
  schedule: string;
  scheduleKind: string;
  runAtLoad: boolean;
  keepAlive: boolean;
  disabled: boolean;
  loaded: boolean;
  pid: number | null;
  state: string;
  lastExit: number | null;
  lastExitText: string;
  failed: boolean;
  runs: number | null;
  stdoutPath: string | null;
  stderrPath: string | null;
  project: string | null;
  projectName: string | null;
  canControl: boolean;
  nextRun: string | null;
  source: string;
}

export interface JobsList {
  jobs: Job[];
  counts: { total: number; running: number; failed: number; yours: number };
  folders: { path: string; scope: string; scopeLabel: string }[];
  sources: { state: string; detail: string };
}

export interface LogTail {
  path: string;
  display: string;
  exists: boolean;
  readable: boolean;
  size: number | null;
  modified: string | null;
  lines: string[];
}

export interface JobDetail {
  found: boolean;
  id?: string;
  reason?: string;
  job?: Job;
  fields?: { key: string; value: string; source: string }[];
  launchd?: {
    state: string;
    type: string;
    runs: number | null;
    lastExit: number | null;
    pid: number | null;
    program: string;
    arguments: string[];
    source: string;
  } | null;
  envNames?: string[];
  logs?: { kind: string; which: "out" | "err"; log: LogTail }[];
  logByDay?: DayCount[];
  target?: string;
}
