// Shapes of what the poller and model (plain JS in src/) hand to the UI.

export type Kind = "running" | "queued" | "success" | "failure" | "cancelled" | "skipped";
export type WindowKey = "6h" | "24h";
/** Who is behind a run (authors.js): a person, a bot, or an AI coding agent. */
export type AuthorKind = "human" | "bot" | "agent";
export type AuthorFilter = "all" | AuthorKind;
export interface Author {
  kind: AuthorKind;
  /** "Claude", "Dependabot", or the person's login. */
  name: string;
  /** The GitHub account the run ran as. */
  login: string;
}
/** A built-in screen, or a page a plugin added: "x:<plugin>/<page>" (see plugins.tsx). */
export type Screen = "now" | "prs" | "insights" | "replay" | "machine" | "settings" | `x:${string}`;
export type Theme = "system" | "light" | "dark";
/** Which finished jobs raise a notification (app only). */
export type Notify = "all" | "failures" | "off";

export interface Step {
  name: string;
  status: string;
  conclusion: string | null;
  at?: string | null;
  ms?: number | null;
}

export interface Job {
  id: number;
  runId: number;
  name: string;
  status: string;
  conclusion: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  sha?: string | null;
  targetId?: string;
  url: string;
  branch: string;
  workflow?: string;
  title: string;
  /** The pull request the run belongs to, when GitHub reports one. */
  pr?: number | null;
  event: string;
  runner?: string;
  steps?: Step[];
  /** Missing in data from before authors were tagged: read as a person. */
  author?: Author;
  repo: string;
  repoFull: string;
  kind: Kind;
}

/** cpuSeries: a runner pod's CPU readings (millicores) since Pitwall first saw it, oldest first. */
export interface Usage {
  cpuM: number;
  mem: number;
  cpuSeries?: number[];
}
export interface Pod {
  name: string;
  namespace?: string;
  repo?: string;
  /** Kubernetes pod phase: Pending while its containers start, then Running. */
  phase?: string;
  usage?: Usage;
}

/** A past run a running job races against: its run time and its step times. */
export interface Ghost {
  id: number;
  ms: number;
  branch: string | null;
  completed: number;
  sameBranch: boolean;
  steps: [string, number][];
}

export interface Bay {
  idle: boolean;
  lastDone?: number;
  job?: Job;
  pod?: Pod;
  repo?: string;
  since: number;
  expected: number;
  /** The fastest passing run of the same job before this one (see bestRun in ghost.js). */
  ghost?: Ghost | null;
  /** A runner pod GitHub hasn't given a job yet. */
  starting?: boolean;
  /** …and it has been that way for longer than a healthy runner takes (see STUCK_MS). */
  stuck?: boolean;
  /** Not by the authors the wall is filtered to: drawn faint. */
  muted?: boolean;
}

export interface Vitals {
  hostname?: string;
  load: number;
  cpus: number;
  tempMilliC?: number;
  memTotal?: number;
  memAvailable?: number;
  uptime?: number;
  throttled?: string | null;
  k3sRestarts?: number | null;
  /** [size, used] bytes of the root filesystem. */
  disk?: [number, number] | null;
  /** [size, used] bytes of swap. */
  swap?: [number, number] | null;
  freqKHz?: number | null;
}

export interface NodeInfo {
  name: string;
  arch?: string;
  cpuM: number;
  mem: number;
  control?: boolean;
  /** A plain self-hosted runner (a GitHub target): one bay, ready means online. */
  runner?: boolean;
  /** A runner Pitwall registered on the machine it runs on: its CPU and memory are read here. */
  local?: boolean;
  ready: boolean;
  schedulable: boolean;
  usage?: Usage | null;
  vitals: Vitals | null;
  slots: number;
  busy: number;
  bays: Bay[];
}

/** A waiting job, the bay expected to take it, and when: typical, and the quick-to-slow range. */
export interface QueueItem {
  job: Job;
  since: number;
  lane: number;
  runMs: number;
  startsAt: number;
  startsLow: number;
  startsHigh: number;
  /** Runners on its target are stuck without jobs, so the estimate means nothing. */
  stalled?: boolean;
}
/** A run whose commit has been replaced by a newer run of the same workflow. */
export interface StaleRun {
  runId: number;
  repo: string;
  repoFull: string;
  branch: string;
  pr: number | null;
  title: string;
  queued: Job[];
  running: Job[];
}
export interface JobSpan {
  job: Job;
  start: number;
  end: number;
  starting?: undefined;
  /** Not by the authors the wall is filtered to. */
  muted?: boolean;
}
/** A runner pod holding a bay with no job yet. */
export interface HoldSpan {
  job?: undefined;
  pod?: Pod;
  repo?: string;
  start: number;
  end: number;
  starting: true;
  stuck?: boolean;
  muted?: boolean;
}
export type Span = JobSpan | HoldSpan;

/** What listing one repo's runners found. */
export interface RepoAccess {
  repo: string;
  status: "ok" | "no-matching-runners" | "no-admin" | "not-found" | "bad-token" | "unreachable";
  /** Runners with the target's label. */
  runners: number;
  /** The labels its runners have. */
  labels: string[];
}

export interface Target {
  id: string;
  name: string;
  host?: string | null;
  hosts: string[];
  /** "github": plain self-hosted runners read from GitHub, with no cluster or SSH. */
  source?: "ssh" | "github" | "gitlab";
  label: string;
  ok: boolean;
  error?: string | null;
  checkedAt?: number;
  /** When it last answered with a snapshot. */
  lastOkAt?: number | null;
  /** When the snapshot in flight was asked for; null between polls. */
  askedAt?: number | null;
  nodes: NodeInfo[];
  /** The CPU one runner pod reserves, in millicores (NaN when unknown). */
  runnerCpuM: number;
  /** What each repo's runner pod reserves; missing from older pollers. */
  runnerRequests?: RunnerRequest[];
  repos?: { owner: string; name: string }[];
  /** A GitHub target's repos: what listing each one's runners found (see fixes.js). */
  access?: RepoAccess[];
  slotsPerNode?: number | null;
  waiting: unknown[];
  queue: QueueItem[];
  lanes: Span[][];
  slots: number;
  runningCount: number;
  /** Runners up past STUCK_MS with no job: how many, since when, and how many jobs wait. */
  stuck: { runners: number; since: number; queued: number } | null;
}

export interface Metrics {
  jobs: number;
  failed: number;
  passRate: number;
  waitP50: number;
  waitP90: number;
  runP50: number;
  busy: number;
  /** Jobs that finished with a pass or a fail. */
  finished: number;
  cancelled: number;
  /** Cancelled before a runner took them. */
  neverStarted: number;
  started: number;
  waiting: number;
}

export interface Repo {
  owner: string;
  name: string;
  url: string;
  jobs: Job[];
  ran: Job[];
  started: Job[];
  running: number;
  queued: number;
  /** When the oldest waiting job was queued (Infinity when none waits). */
  oldestQueuedAt: number;
  last: Job;
  passRate: number;
  runP50: number;
  lastAt: number;
}

export interface Model {
  loading: boolean;
  /** The author filter this model was built with. */
  authorFilter: AuthorFilter;
  /** How many of the listed jobs each kind of author started. */
  authors: Record<AuthorKind, number>;
  /** The bots and agents behind those jobs, by name, busiest first. */
  authorsNamed: { kind: AuthorKind; name: string; jobs: number }[];
  multi: boolean;
  targets: Target[];
  from: number;
  metrics: Metrics;
  activeRepos: Repo[];
  quietRepos: Repo[];
  runningCount: number;
  queueCount: number;
  totalSlots: number;
  lastFinished: Job | null;
  /** Outdated runs still taking up the queue, and the bay time their waiting jobs would use. */
  stale: { runs: StaleRun[]; jobs: number; freesMs: number };
}

export interface GitHubState {
  ok: boolean;
  checkedAt?: number;
  error?: string;
  warning?: string;
  rateRemaining?: number;
}

/** The poller's state as it arrives; buildModel() turns it into a Model. */
export interface RawState {
  now: number;
  github: GitHubState;
  targets: {
    id: string;
    name: string;
    ok: boolean;
    error: string | null;
    checkedAt?: number;
    lastOkAt?: number | null;
    askedAt?: number | null;
    host?: string | null;
    source?: "ssh" | "github" | "gitlab";
    label: string;
    hosts: string[];
    slotsPerNode?: number | null;
    vitals?: Vitals | null;
    nodes: {
      name: string;
      cpuM: number;
      mem: number;
      ready: boolean;
      control: boolean;
      arch?: string;
      schedulable: boolean;
      usage?: { cpuM: number; mem: number } | null;
    }[];
    pods: {
      name: string;
      namespace: string;
      repo: string;
      phase: string;
      node?: string | null;
      startedAt?: string | null;
      usage?: { cpuM: number; mem: number; cpuSeries?: number[] } | null;
    }[];
    runnerCpuM: number;
  }[];
  jobs: Record<string, Job[]>;
  repos: { owner: string; name: string; url: string }[];
}

/** A GitHub repo that could get runners (registry.js). */
export interface AddableRepo {
  owner: string;
  name: string;
  private: boolean;
  description: string;
  pushedAt: string | null;
}

/** What "This machine as a runner" asks for: a runner for each repo, or one for an organization. */
export interface HostRunnerInput {
  scope: "repos" | "org";
  repos: string;
  org: string;
  /** The organization's runner group; empty for its default group. */
  group: string;
  /** For an organization: the repos whose jobs to show. */
  watch: string;
  labels: string;
  name: string;
  /** Go ahead though public repos (or a group that allows them) can run code here. */
  acceptPublic?: boolean;
}

/** What a request would register and expose, without registering anything. */
export interface HostRunnerCheck {
  request: { scope: "repos" | "org"; repos: string[]; org: string; labels: string[]; name: string; watch: string[] };
  /** Field name to what's wrong with it. */
  errors: Record<string, string>;
  /** Why this machine could run code from people you don't know; empty when it can't. */
  reasons: string[];
}

/** A runner Pitwall registered on this machine (runners.json). */
export interface HostRunner {
  name: string;
  url: string;
  repo?: string;
  org?: string;
  group?: string | null;
  labels: string[];
  label: string;
  watch: string[];
  dir: string;
  version: string;
  at: number;
  /** How it keeps running: launchd or systemd service, or a process Pitwall starts. */
  service: "launchd" | "systemd" | "process";
  /** For a process: whether it is running now. */
  running: boolean | null;
}

export interface HostRunnerStatus {
  available: boolean;
  /** Why it can't be used here, when it can't. */
  reason: string | null;
  hostname: string;
  defaultName: string;
  /** What it is registering or removing now. */
  busy: string | null;
  runners: HostRunner[];
}

/** Give a repo runners on a target, or take them away. */
export interface RepoChange {
  op: "add" | "remove";
  targetId: string;
  owner: string;
  repo: string;
}

export interface TargetConfig {
  id: string;
  name: string;
  /** Missing in configs written before plain runners: "ssh". */
  source?: "ssh" | "github" | "gitlab";
  hosts: string[];
  /** owner/name for a "github" target; a GitLab project path (group/subgroup/project) for a "gitlab" one. */
  repos?: string[];
  /** A "gitlab" target's group path (subgroups too); its runners are read as well. */
  group?: string;
  /** A "gitlab" target's instance-wide runners (GET /api/v4/runners). */
  instance?: boolean;
  /** A "gitlab" target's instance; empty means https://gitlab.com. */
  host?: string;
  label: string;
  slotsPerNode: number | null;
  enabled: boolean;
}
export interface Config {
  targets: TargetConfig[];
}

export interface LogLine {
  text: string;
  kind: string;
}
/** One step's part of a job log. */
export interface LogSection {
  name: string;
  conclusion: string | null;
  ms: number | null;
  lines: LogLine[];
  errors: number;
  skipped: number;
}
export interface LogView {
  /** The job shown. */
  jobId: number;
  /** Read from the runner while the job runs, and refreshed every few seconds. */
  live: boolean;
  title: string;
  sub: string;
  url: string;
  sections: LogSection[] | null;
  error: string | null;
}

export interface Summary {
  jobs: number;
  failed: number;
  passRate: number;
  waitP50: number;
  runP50: number;
}
export interface Insights {
  days: number;
  half: number;
  daysOfData: number;
  /** How far off first start estimates were: the typical miss in ms, over how many jobs. */
  etaError: { typical: number; jobs: number };
  total: Summary;
  recent: Summary;
  before: Summary;
  daily: (Summary & { day: number })[];
  flaky: { repo: string; name: string; step?: string; flakyCommits: number; commits: number; lastAt: number }[];
  steps: { repo: string; job: string; step: string; p50: number; before: number; runs: number }[];
  hours: { hour: number; jobs: number; waitP50: number }[];
  usage: { repo: string; name: string; cpuAvg: number; cpuPeak: number; memPeak: number; runs: number }[];
}

/** What one repo's runner pod reserves: millicores and bytes, null when it asks for none. */
export interface RunnerRequest {
  repo: string;
  cpuM: number | null;
  mem: number | null;
}

/** rightsize.js: per target and repo, the request against measured use, and a suggestion. */
export type RightSizeVerdict = "few-runs" | "no-request" | "under" | "over" | "fits";
export interface RightSizeRepo {
  repo: string;
  runs: number;
  request: { cpuM: number; mem: number; assumed: boolean };
  used: { cpuP95: number; memP95: number; memMax: number };
  suggest: { cpuM: number; mem: number } | null;
  verdict: RightSizeVerdict;
  yaml?: string;
}
export interface RightSize {
  days: number;
  minRuns: number;
  targets: {
    id: string;
    name: string;
    manualBays: boolean;
    baysNow: number;
    baysAfter: number;
    repos: RightSizeRepo[];
  }[];
}

/** A finished job as kept in history (see historyRecord in poller.js). Times are ms. */
export interface HistoryRecord {
  id: number;
  repo: string;
  name: string;
  branch: string;
  sha: string | null;
  target?: string;
  result: string | null;
  failed: string | null;
  created: number | null;
  started: number | null;
  completed: number | null;
  steps?: [string, number][];
  eta?: number;
  baysBusy?: number;
  cpuAvg?: number;
  cpuPeak?: number;
  memPeak?: number;
}

/** One entry of the local audit log (see src/audit.js, and the CLI's audit.rs). */
export interface AuditEntry {
  /** When it happened, epoch milliseconds. */
  at: number;
  /** Who made the change: "server", "cli" or "desktop". */
  source: string;
  /** What kind of change: "config", "action", "repo", "host-runner" or "fleet". */
  action: string;
  /** What it was about (a target, repo, runner), or null. */
  target: string | null;
  /** The specifics, per action. */
  detail: Record<string, unknown>;
  /** Whether the change went through. */
  ok: boolean;
  /** The result in words, or null. */
  message: string | null;
}

/** One reading of a target host's vitals (see health.js). */
export type HealthSample = {
  t: number;
  target: string;
  load?: number;
  mem?: number;
  temp?: number;
  under?: boolean;
  capped?: boolean;
  throttled?: boolean;
  soft?: boolean;
  restarts?: number;
  cpu?: number;
  freq?: number;
  disk?: number;
  swap?: number;
  rx?: number;
  tx?: number;
  rd?: number;
  wr?: number;
  runners?: number;
  runnerCpu?: number;
  runnerMem?: number;
};
