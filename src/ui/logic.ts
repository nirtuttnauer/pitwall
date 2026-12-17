// The typed doorway to the logic in src/*.js. Those files are plain JavaScript (the Node
// server and the tests run them directly), so their shapes are declared once here and the
// interface imports from this file, not from them.

import * as ghost from "../ghost.js";
import * as health from "../health.js";
import * as insights from "../insights.js";
import * as log from "../log.js";
import * as model from "../model.js";
import * as reasons from "../reasons.js";
import * as rewind from "../replay.js";
import * as rightsize from "../rightsize.js";
import * as vitals from "../vitals.js";
import * as whatif from "../whatif.js";
import type {
  AuthorFilter,
  Config,
  Ghost,
  HealthSample,
  HistoryRecord,
  Insights,
  LogSection,
  Model,
  RawState,
  RightSize,
  Step,
  Target,
} from "./types";

export type Reason = "starved" | "flaky" | "broken";
export const REASON_LABEL = reasons.REASON_LABEL as Record<Reason, string>;

export const buildModel = model.buildModel as unknown as (
  data: RawState,
  now: number,
  windowMs: number,
  history?: HistoryRecord[],
  opts?: { authors?: AuthorFilter },
) => Model;
export const buildInsights = insights.buildInsights as unknown as (history: HistoryRecord[], now: number) => Insights;
export const logSections = log.sections as unknown as (raw: string, steps?: Step[]) => LogSection[];
export const failureReasons = reasons.failureReasons as unknown as (
  history: HistoryRecord[],
  samples?: HealthSample[],
) => Map<number, Reason>;

/** How long a step took, or has taken so far; null when it hasn't started or GitHub gave no times. */
export const stepMs = ghost.stepMs as unknown as (s: Step, now: number) => number | null;
export interface StepLayout {
  total: number;
  segments: { start: number; len: number; took: number | null; ghost: number | null }[];
  ticks: { at: number; index: number }[];
}
export const stepLayout = ghost.stepLayout as unknown as (
  steps: Step[],
  now: number,
  left: number | null,
  ghost: Ghost | null | undefined,
) => StepLayout;
export const ghostGap = ghost.ghostGap as unknown as (
  steps: Step[],
  now: number,
  ghost: Ghost | null | undefined,
) => { ms: number; worst: { name: string; index: number; ms: number } | null } | null;

export interface Fix {
  repo: string;
  name: string;
  step: string | null;
  count: number;
  lostMs: number;
  lastAt: number;
  reason: Reason | null;
}
export const fixFirst = reasons.fixFirst as unknown as (
  history: HistoryRecord[],
  why: Map<number, Reason>,
  now: number,
  days?: number,
) => Fix[];

export interface Replay {
  jobs: number;
  waitP50: number;
  waitP90: number;
  memOver: number;
}
export const replay = whatif.replay as unknown as (
  history: HistoryRecord[],
  bays: number,
  now: number,
  opts?: { days?: number; nodeMem?: number },
) => Replay;

/** A stretch of history laid out for playback (replay.js). */
export interface ReplayJob {
  id: number;
  repo: string;
  name: string;
  branch: string;
  sha: string | null;
  target: string;
  kind: "success" | "failure" | "cancelled" | "skipped";
  failed: string | null;
  created: number;
  started: number | null;
  completed: number;
  lane: number;
}
export interface ReplayData {
  from: number;
  to: number;
  targets: { id: string; name: string; slots: number; lanes: ReplayJob[][] }[];
  jobs: ReplayJob[];
  failures: ReplayJob[];
  depth: number[];
  busy: number[];
  bucketMs: number;
  peak: { queue: number; at: number };
}
export interface ReplayBay {
  lane: number;
  job: ReplayJob | null;
  state: "running" | "boxed" | "free";
  progress: number;
  elapsed: number;
}
export interface ReplayFrame {
  t: number;
  targets: { id: string; name: string; bays: ReplayBay[]; waiting: ReplayJob[] }[];
  running: number;
  waiting: number;
  passed: number;
  failed: number;
  cancelled: number;
  finished: number;
}
export const REPLAY_SPEEDS = rewind.SPEEDS as { key: string; label: string; ms: number }[];
export const replayDays = rewind.replayDays as (
  history: HistoryRecord[],
  now: number,
  max?: number,
) => { day: number; jobs: number; failed: number }[];
export const replayDay = rewind.replayDay as unknown as (
  history: HistoryRecord[],
  day: number,
  now: number,
  targets?: { id: string; name: string; slots: number }[],
) => ReplayData;
export const frameAt = rewind.frameAt as unknown as (rp: ReplayData, t: number) => ReplayFrame;
export const advance = rewind.advance as unknown as (rp: ReplayData, t: number, step: number) => number;
export const firstMoment = rewind.firstMoment as unknown as (rp: ReplayData) => number;
export const dayStart = rewind.dayStart as (t: number) => number;
export const replayHash = rewind.replayHash as (t: number) => string;
export const parseReplayHash = rewind.parseReplayHash as (hash: string) => { day: number; t: number | null } | null;

export const parseHealth = health.parseHealth as unknown as (text: string) => HealthSample[];
export const healthLines = health.healthLines as unknown as (samples: HealthSample[]) => string[];
export const healthSince = health.healthSince as unknown as (samples: HealthSample[], since?: number) => HealthSample[];
export const pruneHealth = health.pruneHealth as unknown as (samples: HealthSample[], now: number) => HealthSample[];

/** What the poller (poller.js) needs from whoever runs it: here, the desktop app. */
export interface PollerOptions {
  piSnapshot: (hosts: string[], opts?: { full?: boolean }) => Promise<unknown>;
  ghToken: () => Promise<string>;
  /** The runners Pitwall registered on this machine, and its CPU and memory; null when none. */
  hostRunners?: () => Promise<unknown>;
  getConfig: () => Config;
  getHistory: () => HistoryRecord[];
  /** Ids of the jobs already in history, so none is recorded twice. */
  recorded: number[];
  onHistory: (records: HistoryRecord[]) => void;
  onHealth: (samples: HealthSample[]) => void;
}
/** A running poller: its state is what the screens draw. */
export interface Poller {
  state: Omit<RawState, "now">;
  start: () => void;
  /** The targets changed: read them again now. */
  reload: () => void;
  /** Ask GitHub again now, without waiting for the next tick. */
  refresh: () => Promise<unknown>;
  /** Ask overdue targets again now (after sleep or a network change). */
  nudge: () => Promise<unknown> | undefined;
  /** One GitHub API call with the poller's token. */
  request: (method: string, path: string) => Promise<unknown>;
  /** One GitHub API GET with the poller's token, parsed. */
  get: (path: string) => Promise<unknown>;
  /** The scale sets changed: take full snapshots now, then ask GitHub. */
  rescan: () => Promise<unknown>;
}
export type CreatePoller = (options: PollerOptions) => Poller;

/** The line-per-record history file (history.js). */
export interface HistoryFile {
  parseLines: (text: string) => HistoryRecord[];
  toLines: (records: HistoryRecord[]) => string[];
  prune: (records: HistoryRecord[], now: number) => HistoryRecord[];
}

/** Runner requests against measured use, per target and repo (rightsize.js). */
export const rightSize = rightsize.rightSize as unknown as (
  targets: Target[],
  history: HistoryRecord[],
  now: number,
  opts?: { days?: number; minRuns?: number },
) => RightSize;

/** The Raspberry Pi throttle bits, decoded once in src/vitals.js. */
export type PiPower = {
  under: boolean;
  capped: boolean;
  throttled: boolean;
  soft: boolean;
  everUnder: boolean;
  everCapped: boolean;
  everThrottled: boolean;
  everSoft: boolean;
};
export const piPower = vitals.piPower as unknown as (hex?: string | null) => PiPower | null;
