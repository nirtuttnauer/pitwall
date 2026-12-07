// Shapes of what the poller and model (plain JS in src/) hand to the UI.

export type Kind = "running" | "queued" | "success" | "failure" | "cancelled" | "skipped";
export type WindowKey = "6h" | "24h";
export type Screen = "now" | "prs" | "insights" | "machine" | "settings";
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
  repo?: string;
  usage?: Usage;
}

export interface Bay {
  idle: boolean;
  lastDone?: number;
  job?: Job;
  pod?: Pod;
  repo?: string;
  since: number;
  expected: number;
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
  ready: boolean;
  schedulable: boolean;
  usage?: Usage;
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
export interface Span {
  job: Job;
  start: number;
  end: number;
}

export interface Target {
  id: string;
  name: string;
  host?: string;
  hosts: string[];
  label: string;
  ok: boolean;
  error?: string;
  checkedAt?: number;
  nodes: NodeInfo[];
  /** The CPU one runner pod reserves, in millicores (NaN when unknown). */
  runnerCpuM: number;
  waiting: unknown[];
  queue: QueueItem[];
  lanes: Span[][];
  slots: number;
  runningCount: number;
}

export interface Metrics {
  jobs: number;
  failed: number;
  passRate: number;
  waitP50: number;
  waitP90: number;
  runP50: number;
  busy: number;
}

export interface Repo {
  name: string;
  url: string;
  jobs: Job[];
  ran: Job[];
  started: Job[];
  running: number;
  queued: number;
  last: Job;
  passRate: number;
  runP50: number;
  lastAt: number;
}

export interface Model {
  loading: boolean;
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
  targets: { name: string; checkedAt?: number }[];
  jobs: Record<string, Job[]>;
  repos: unknown[];
}

export interface TargetConfig {
  id: string;
  name: string;
  hosts: string[];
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

/** One reading of a target host's vitals (see health.js). */
export interface HealthSample {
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
}
