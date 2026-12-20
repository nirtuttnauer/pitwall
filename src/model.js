// @ts-check
// Turns the poller's raw state into what the screen shows: per target, its nodes and
// their bays, the queue with start estimates and timeline lanes; plus metrics for a time
// window and per-repo summaries across all targets.

import { authorMatches } from "./authors.js";
import { bestRun } from "./ghost.js";

/**
 * How a job reads on the wall.
 * @typedef {"running" | "queued" | "success" | "failure" | "cancelled" | "skipped"} Kind
 */

/** @typedef {"human" | "bot" | "agent"} AuthorKind */
/** @typedef {"all" | AuthorKind} AuthorFilter */

/**
 * Who is behind a run (see authors.js).
 * @typedef {Object} Author
 * @property {AuthorKind} kind
 * @property {string} name
 * @property {string} login
 */

/**
 * One step of a job.
 * @typedef {Object} Step
 * @property {string} name
 * @property {string} status
 * @property {string | null} conclusion
 */

/**
 * A job as the poller sends it (see Job in src/ui/types.ts).
 * @typedef {Object} RawJob
 * @property {number} id
 * @property {number} runId
 * @property {string} url
 * @property {string} name
 * @property {string} status
 * @property {string | null} conclusion
 * @property {string} createdAt
 * @property {string | null} startedAt
 * @property {string | null} completedAt
 * @property {string} branch
 * @property {string} [repo]
 * @property {string} [repoFull]
 * @property {string} [targetId]
 * @property {string} [runner]
 * @property {string} [workflow]
 * @property {string} event
 * @property {string} title
 * @property {number | null} [pr]
 * @property {Step[]} [steps]
 * @property {Author} [author]
 */

/**
 * A job the model works on: the poller's job plus its repo names and kind.
 * @typedef {RawJob & { repo: string, repoFull: string, kind: Kind }} Job
 */

/**
 * A stored history record, as far as estimates and ghosts read it (historyRecord in poller.js).
 * @typedef {Object} HistoryRun
 * @property {number} id
 * @property {string} repo
 * @property {string} name
 * @property {string | null} [branch]
 * @property {string | null} [result]
 * @property {number | null} [started]
 * @property {number | null} [completed]
 * @property {[string, number][]} [steps]
 */

/**
 * A runner pod as the poller lists it (see Pod in src/ui/types.ts).
 * @typedef {Object} Pod
 * @property {string} name
 * @property {string} [phase]
 * @property {string | null} [node]
 * @property {string} [repo]
 * @property {string | null} [startedAt]
 */

/**
 * The host's vitals; the model reads the hostname and passes the rest to the page (see
 * Vitals in src/ui/types.ts).
 * @typedef {{ hostname?: string, load: number, cpus: number, tempMilliC?: number, memTotal?: number, memAvailable?: number, uptime?: number, throttled?: string | null, k3sRestarts?: number | null, disk?: [number, number] | null, swap?: [number, number] | null, freqKHz?: number | null }} Vitals
 */

/**
 * A node as the poller sends it (see NodeInfo in src/ui/types.ts).
 * @typedef {Object} RawNode
 * @property {string} name
 * @property {string} [arch]
 * @property {boolean} ready
 * @property {boolean} schedulable
 * @property {number} cpuM
 * @property {number} mem
 * @property {number} [slotsFixed]
 * @property {boolean} [runner]
 * @property {{ cpuM: number, mem: number, cpuSeries?: number[] } | null} [usage]
 */

/**
 * A job or a starting pod in a bay.
 * @typedef {Object} Occupant
 * @property {Pod} [pod]
 * @property {Job} [job]
 */
/** A waiting runner pod: its occupant, plus the repo and since time a bay shows. @typedef {Occupant & { repo?: string, since?: number }} Waiting */

/**
 * A bay on a node: empty, or holding a job or a runner pod still picking one up.
 * @typedef {Object} Bay
 * @property {boolean} idle
 * @property {number} [lastDone]
 * @property {Job} [job]
 * @property {Pod} [pod]
 * @property {string} [repo]
 * @property {boolean} [muted]
 * @property {number} since
 * @property {number} expected
 * @property {import("./ghost.js").Ghost | null} [ghost]
 * @property {boolean} [starting]
 * @property {boolean} [stuck]
 */

/**
 * A node with its bays.
 * @typedef {RawNode & {
 *   slots: number,
 *   occupants: Occupant[],
 *   vitals: Vitals | null,
 *   bays: Bay[],
 *   busy: number,
 * }} Node
 */

/**
 * A stretch of timeline: a job, or a runner pod holding a bay without one.
 * @typedef {Object} JobSpan
 * @property {Job} job
 * @property {number} start
 * @property {number} end
 * @property {undefined} [starting]
 * @property {boolean} [muted]
 */
/**
 * @typedef {Object} HoldSpan
 * @property {undefined} [job]
 * @property {Pod} [pod]
 * @property {string} [repo]
 * @property {number} start
 * @property {number} end
 * @property {true} starting
 * @property {boolean} [stuck]
 * @property {boolean} [muted]
 */
/** @typedef {JobSpan | HoldSpan} Span */

/**
 * A waiting job, the bay expected to take it and when.
 * @typedef {Object} QueueItem
 * @property {Job} job
 * @property {boolean} stalled
 * @property {number} since
 * @property {number} lane
 * @property {number} runMs
 * @property {number} startsAt
 * @property {number} startsLow
 * @property {number} startsHigh
 */

/**
 * A run whose commit has been replaced by a newer run of the same workflow.
 * @typedef {Object} StaleRun
 * @property {number} runId
 * @property {string} repo
 * @property {string} repoFull
 * @property {string} branch
 * @property {number | null} pr
 * @property {string} title
 * @property {Job[]} queued
 * @property {Job[]} running
 */

/**
 * A target as the poller sends it (see Target in src/ui/types.ts).
 * @typedef {Object} Target
 * @property {string} id
 * @property {string} name
 * @property {"ssh" | "github" | "gitlab"} [source]
 * @property {string} label
 * @property {string[]} hosts
 * @property {boolean} ok
 * @property {string | null} [error]
 * @property {number} [checkedAt]
 * @property {number | null} [lastOkAt]
 * @property {number | null} [askedAt]
 * @property {string | null} [host]
 * @property {RawNode[]} nodes
 * @property {Pod[]} pods
 * @property {Vitals | null} [vitals]
 * @property {number | null} [slotsPerNode]
 * @property {number} runnerCpuM
 */

/**
 * A target with its view: nodes and bays, the queue and timeline lanes.
 * @typedef {Omit<Target, "nodes"> & {
 *   nodes: Node[],
 *   waiting: Waiting[],
 *   queue: QueueItem[],
 *   lanes: Span[][],
 *   spans: Span[],
 *   holding: Span[],
 *   slots: number,
 *   runningCount: number,
 *   stuck: { runners: number, since: number, queued: number } | null,
 * }} TargetView
 */

/**
 * The window's numbers (see Metrics in src/ui/types.ts).
 * @typedef {Object} Metrics
 * @property {number} jobs
 * @property {number} failed
 * @property {number} finished
 * @property {number} cancelled
 * @property {number} neverStarted
 * @property {number} started
 * @property {number} waiting
 * @property {number} passRate
 * @property {number} waitP50
 * @property {number} waitP90
 * @property {number} runP50
 * @property {number} busy
 */

/**
 * One repo's jobs (see Repo in src/ui/types.ts).
 * @typedef {Object} RepoView
 * @property {string} owner
 * @property {string} name
 * @property {string} url
 * @property {Job[]} jobs
 * @property {Job[]} ran
 * @property {Job[]} started
 * @property {number} running
 * @property {number} queued
 * @property {number} oldestQueuedAt
 * @property {Job} last
 * @property {number} passRate
 * @property {number} runP50
 * @property {number} waitP50
 * @property {number} lastAt
 */

/**
 * What buildModel returns: the screen's model (see Model in src/ui/types.ts).
 * @typedef {Object} Model
 * @property {boolean} loading
 * @property {AuthorFilter} authorFilter
 * @property {Record<AuthorKind, number>} authors
 * @property {{ kind: AuthorKind, name: string, jobs: number }[]} authorsNamed
 * @property {boolean} multi
 * @property {TargetView[]} targets
 * @property {number} from
 * @property {Metrics} metrics
 * @property {RepoView[]} activeRepos
 * @property {RepoView[]} quietRepos
 * @property {(j: Job, q?: number) => number} expected
 * @property {number} runningCount
 * @property {number} queueCount
 * @property {number} totalSlots
 * @property {Job | null} lastFinished
 * @property {{ runs: StaleRun[], jobs: number, freesMs: number }} stale
 */

/**
 * The poller state buildModel reads (see RawState in src/ui/types.ts).
 * @typedef {Object} Data
 * @property {{ checkedAt?: number }} github
 * @property {Record<string, RawJob[]>} jobs
 * @property {Target[]} targets
 * @property {{ owner: string, name: string, url: string }[]} repos
 */

/** @param {string | null | undefined} s @returns {number} */
const t = (s) => (s ? Date.parse(s) : NaN);
/**
 * @param {number[]} sorted
 * @param {number} q
 * @returns {number}
 */
export function quantileSorted(sorted, q) {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}
/**
 * @param {number[]} xs
 * @param {number} q
 * @returns {number}
 */
export function quantile(xs, q) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return quantileSorted(s, q);
}
/**
 * @param {number[]} xs
 * @returns {number}
 */
export const median = (xs) => quantile(xs, 0.5);

/**
 * running | queued | success | failure | cancelled | skipped
 * @param {{ status: string, conclusion?: string | null }} j
 * @returns {Kind}
 */
export function kind(j) {
  if (j.status === "in_progress") return "running";
  if (["queued", "waiting", "pending", "requested"].includes(j.status)) return "queued";
  if (j.conclusion === "success") return "success";
  if (j.conclusion === "failure" || j.conclusion === "timed_out") return "failure";
  return j.conclusion === "skipped" ? "skipped" : "cancelled";
}
/** @type {Record<Kind, string>} */
export const KIND_LABEL = {
  running: "Running",
  queued: "Queued",
  success: "Passed",
  failure: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
};

/**
 * Where a job is in its steps: { total, done, current, currentIndex, failed } or null.
 * @param {{ steps?: Step[] }} j
 * @returns {{ steps: Step[], total: number, done: number, currentIndex: number, current: string | null, failed: string | null } | null}
 */
export function stepInfo(j) {
  const steps = j.steps ?? [];
  if (!steps.length) return null;
  const currentIndex = steps.findIndex((s) => s.status === "in_progress");
  return {
    steps,
    total: steps.length,
    done: steps.filter((s) => s.status === "completed").length,
    currentIndex,
    current: steps[currentIndex]?.name ?? null,
    failed: steps.find((s) => s.conclusion === "failure")?.name ?? null,
  };
}

/** @param {Job} j @returns {boolean} */
const counted = (j) => j.status === "completed" && j.conclusion !== "skipped" && j.conclusion !== "cancelled";
/** @param {{ startedAt?: string | null, createdAt?: string }} j @returns {number} */
export const waitMs = (j) => t(j.startedAt) - t(j.createdAt);
/** @param {{ startedAt?: string | null, completedAt?: string | null }} j @returns {number} */
export const runMs = (j) => t(j.completedAt) - t(j.startedAt);

/**
 * Bays a node offers: the target's override, else how many runner requests fit in ~95% of its CPU.
 * @param {{ slotsPerNode?: number | null, runnerCpuM: number }} target
 * @param {{ ready?: boolean, schedulable?: boolean, slotsFixed?: number, cpuM: number }} node
 * @returns {number}
 */
export function nodeSlots(target, node) {
  if (!node.ready || !node.schedulable) return 0;
  if (node.slotsFixed) return node.slotsFixed; // a plain runner: one job at a time
  if (target.slotsPerNode) return target.slotsPerNode;
  // An unknown node size gets one bay rather than a NaN length (or a RangeError on Infinity).
  if (!(target.runnerCpuM > 0) || !Number.isFinite(node.cpuM)) return 1;
  return Math.max(1, Math.floor((node.cpuM * 0.95) / target.runnerCpuM));
}

/** With no run time on record, assume a job takes this long. */
const UNKNOWN_RUN = 10 * 60e3;

/**
 * A runner pod that has held a bay this long without GitHub giving it a job is stuck: ARC
 * starts a runner for a waiting job, and a healthy one picks it up within a minute or two.
 */
export const STUCK_MS = 5 * 60e3;

/**
 * Runs still waiting or running although a newer run of the same workflow exists for the
 * same pull request (or branch): their commit has been replaced, so their result won't matter.
 * → [{ runId, repo, repoFull, branch, pr, title, queued, running }], oldest first.
 * @param {Job[]} jobs
 * @returns {StaleRun[]}
 */
function staleRuns(jobs) {
  /** @type {Map<string, Map<number, Job[]>>} */
  const lines = new Map(); // one line of work -> its runs
  for (const j of jobs) {
    const key = `${j.repoFull}#${j.pr ?? `branch:${j.branch}`}#${j.workflow}#${j.event}`;
    const runs = /** @type {Map<number, Job[]>} */ (lines.get(key) ?? lines.set(key, new Map()).get(key));
    /** @type {Job[]} */ (runs.get(j.runId) ?? runs.set(j.runId, []).get(j.runId)).push(j);
  }
  /** @type {StaleRun[]} */
  const stale = [];
  for (const runs of lines.values()) {
    const newest = Math.max(...runs.keys()); // run ids only grow
    for (const [runId, js] of runs) {
      const queued = js.filter((j) => j.kind === "queued"),
        running = js.filter((j) => j.kind === "running");
      if (runId === newest || !(queued.length + running.length)) continue;
      const j = js[0];
      stale.push({
        runId,
        repo: j.repo,
        repoFull: j.repoFull,
        branch: j.branch,
        pr: j.pr ?? null,
        title: j.title,
        queued,
        running,
      });
    }
  }
  return stale.sort((a, b) => a.runId - b.runId);
}

/**
 * history: finished-job records (see historyRecord in poller.js); they sharpen the run-time estimates.
 * opts.authors: show only jobs by "human", "bot" or "agent" authors (see authors.js). The bays and
 * the timeline still hold every job, so the machine looks as busy as it is, but other jobs are
 * marked `muted`; the queue, the numbers and the repos leave them out. Estimates use every job.
 */
/**
 * What targetView needs from buildModel.
 * @typedef {Object} ViewCtx
 * @property {Job[]} all
 * @property {number} now
 * @property {AuthorKind | null} filter
 * @property {(j: Job) => boolean} shown
 * @property {number} from
 * @property {(j: Job, q?: number) => number} expected
 * @property {boolean} loading
 * @property {number} lastDone
 * @property {Map<string, HistoryRun[]>} passedBy
 */

/**
 * One target: its nodes with bays, the queue, and timeline lanes.
 * @param {Target} T
 * @param {ViewCtx} ctx
 * @returns {TargetView}
 */
function targetView(T, { all, now, filter, shown, from, expected, loading, lastDone, passedBy }) {
  const jobs = all.filter((j) => j.targetId === T.id);
  const running = jobs.filter((j) => j.kind === "running").sort((a, b) => t(a.startedAt) - t(b.startedAt));
  /** @type {Map<string | undefined, Job>} */
  const byRunner = new Map(running.filter((j) => j.runner).map((j) => [j.runner, j]));
  const live = T.pods.filter((p) => p.phase === "Running" || p.phase === "Pending");

  /** @type {Node[]} */
  const nodes = T.nodes.map((n) => ({
    ...n,
    slots: nodeSlots(T, n),
    occupants: [],
    bays: [],
    busy: 0,
    vitals: T.vitals && (T.vitals.hostname === n.name || T.nodes.length === 1) ? T.vitals : null,
  }));
  /** @type {Map<string, Node>} */
  const nodeByName = new Map(nodes.map((n) => [n.name, n]));
  /** @type {Occupant[]} */
  /** @type {Waiting[]} */
  const waiting = []; // runner pods the scheduler hasn't placed yet
  /** @type {Set<number>} */
  const placedJobs = new Set();
  for (const pod of live) {
    const o = { pod, job: byRunner.get(pod.name) };
    if (pod.node && nodeByName.has(pod.node)) {
      /** @type {Node} */ (nodeByName.get(pod.node)).occupants.push(o);
      if (o.job) placedJobs.add(o.job.id);
    } else
      waiting.push({
        ...o,
        repo: o.job?.repo ?? o.pod?.repo,
        since: t(o.job?.startedAt) || t(o.pod?.startedAt),
      });
  }
  // Running jobs GitHub knows about but whose pod we didn't see: put them where there's room.
  for (const j of running) {
    if (placedJobs.has(j.id)) continue;
    // A plain runner is its own node: the job goes in the runner GitHub says it's on.
    const n =
      nodes.find((x) => x.runner && x.name === j.runner) ?? nodes.find((x) => x.occupants.length < x.slots) ?? nodes[0];
    if (n) {
      n.occupants.push({ job: j });
      placedJobs.add(j.id);
    }
  }
  for (const n of nodes) {
    n.occupants.sort(
      (a, b) => (t(a.job?.startedAt) || t(a.pod?.startedAt)) - (t(b.job?.startedAt) || t(b.pod?.startedAt)),
    );
    n.bays = Array.from({ length: Math.max(n.slots, n.occupants.length) }, (_, i) => {
      const o = n.occupants[i];
      if (!o) return { idle: true, lastDone, since: NaN, expected: NaN };
      const since = t(o.job?.startedAt) || t(o.pod?.startedAt);
      // A runner with no job yet. Only data that is still fresh can say it's stuck.
      const starting = !o.job;
      return {
        idle: false,
        job: o.job,
        pod: o.pod,
        repo: o.job?.repo ?? o.pod?.repo,
        // Someone else's job under the author filter: drawn faint, never as an empty bay.
        muted: filter ? !(o.job && shown(o.job)) : false,
        since,
        expected: o.job ? expected(o.job) : NaN,
        ghost: o.job ? bestRun(passedBy.get(`${o.job.repo}::${o.job.name}`) ?? [], o.job) : null,
        starting,
        stuck: starting && !loading && T.ok && now - since > STUCK_MS,
      };
    });
    n.busy = n.occupants.length;
  }
  const bays = /** @type {Bay[]} */ (nodes.flatMap((n) => n.bays));
  const slots = bays.length; // a target that's down offers none

  // Queue, oldest first: each queued job takes the next bay to free up. Played three times,
  // with every job at its quick, typical and slow run time, to give each start a range.
  const queued = jobs.filter((j) => j.kind === "queued").sort((a, b) => t(a.createdAt) - t(b.createdAt));
  /**
   * @param {number} q
   * @returns {{ at: number, lane: number, run: number }[]}
   */
  const play = (q) => {
    /** @param {Job} j @returns {number} */
    const run = (j) => {
      const d = expected(j, q);
      return Number.isFinite(d) ? d : UNKNOWN_RUN;
    };
    const freeAt = bays.length
      ? bays.map((b) =>
          b.idle ? now : Math.max(now + 30e3, /** @type {number} */ (b.since) + (b.job ? run(b.job) : UNKNOWN_RUN)),
        )
      : [now];
    return queued.map((j) => {
      const lane = freeAt.indexOf(Math.min(...freeAt));
      const at = freeAt[lane];
      const d = run(j);
      freeAt[lane] = at + d;
      return { at, lane, run: d };
    });
  };
  const typical = play(0.5),
    quick = play(0.25),
    slow = play(0.75);
  // Runners are up but GitHub isn't handing them jobs: no estimate means anything until that changes.
  const stalled = bays.some((b) => b.stuck);
  const queue = queued
    .map((j, k) => ({
      job: j,
      stalled,
      since: t(j.createdAt),
      lane: typical[k].lane,
      runMs: typical[k].run,
      startsAt: typical[k].at,
      startsLow: Math.min(quick[k].at, typical[k].at),
      startsHigh: Math.max(slow[k].at, typical[k].at),
    }))
    // Every waiting job takes its turn in the estimates; the filter only hides the others.
    .filter((q) => shown(q.job));

  // Timeline lanes, one per bay. Each job goes to the lane that freed up first; GitHub
  // timestamps can overlap back-to-back jobs by a few seconds, so overlaps never add lanes.
  const spans = jobs
    .filter((j) => j.startedAt)
    .map(
      (j) =>
        /** @type {Span} */ ({
          job: j,
          start: t(j.startedAt),
          end: j.completedAt ? t(j.completedAt) : now,
          ...(filter && !shown(j) ? { muted: true } : {}),
        }),
    )
    .filter((s) => s.end >= from && s.end - s.start > 0)
    .sort((a, b) => a.start - b.start);
  // Runner pods holding a bay without a job yet take lane time too: it's why a bay looks busy.
  const holding = bays
    .filter((b) => b.starting && Number.isFinite(b.since))
    .map(
      (b) =>
        /** @type {Span} */ ({
          pod: b.pod,
          repo: b.repo,
          start: /** @type {number} */ (b.since),
          end: now,
          starting: true,
          stuck: b.stuck,
          ...(filter ? { muted: true } : {}),
        }),
    );
  const laneCount = Math.max(1, slots);
  /** @type {number[]} */
  const laneEnds = Array(laneCount).fill(-Infinity);
  /** @type {Span[][]} */
  const lanes = Array.from({ length: laneCount }, () => []);
  for (const s of [...spans, ...holding].sort((a, b) => a.start - b.start)) {
    const li = laneEnds.indexOf(Math.min(...laneEnds));
    laneEnds[li] = Math.max(laneEnds[li], s.end);
    lanes[li].push(s);
  }

  // Busy means a bay is taken, so a runner pod still picking up its job counts too.
  const busyBays = nodes.reduce((sum, n) => sum + /** @type {number} */ (n.busy), 0);
  const stuck = bays.filter((b) => b.stuck);
  return {
    ...T,
    nodes,
    waiting,
    queue,
    lanes,
    spans,
    holding,
    slots,
    runningCount: nodes.length ? busyBays : running.length,
    // Runners up for a while with no job, while jobs wait: the runners aren't being given work.
    stuck: stuck.length
      ? {
          runners: stuck.length,
          since: Math.min(...stuck.map((b) => /** @type {number} */ (b.since))),
          queued: queue.length,
        }
      : null,
  };
}

/**
 * The window's numbers: jobs, pass rate, waits, run times, and the share of bay time used.
 * @param {Job[]} all
 * @param {TargetView[]} targets
 * @param {{ from: number, windowMs: number, shown: (j: Job) => boolean }} ctx
 * @returns {[Metrics, number]}
 */
function windowMetrics(all, targets, { from, windowMs, shown }) {
  const inWindow = all.filter((j) => t(j.createdAt) >= from && shown(j));
  const done = inWindow.filter(counted);
  const passed = done.filter((j) => j.kind === "success").length;
  const waits = inWindow
    .filter((j) => j.startedAt)
    .map(waitMs)
    .filter((x) => x >= 0)
    .sort((a, b) => a - b);
  const runs = done.map(runMs).filter((x) => x > 0);
  const totalSlots = targets.reduce((sum, T) => sum + T.slots, 0) || 1;
  const busy = targets
    .flatMap((T) => [...T.spans, ...T.holding])
    .filter((s) => !s.muted) // under the filter: the share of bay time those authors used
    .reduce((sum, s) => sum + Math.max(0, s.end - Math.max(s.start, from)), 0);
  const metrics = {
    jobs: inWindow.length,
    failed: done.length - passed,
    finished: done.length,
    cancelled: inWindow.filter((j) => j.kind === "cancelled").length,
    // Cancelled before a runner ever took them: a sign of a queue nothing is draining.
    neverStarted: inWindow.filter((j) => j.kind === "cancelled" && !j.startedAt).length,
    started: inWindow.filter((j) => j.startedAt).length,
    waiting: inWindow.filter((j) => j.kind === "queued").length,
    passRate: done.length ? passed / done.length : NaN,
    waitP50: quantileSorted(waits, 0.5),
    waitP90: quantileSorted(waits, 0.9),
    runP50: median(runs),
    busy: Math.min(1, busy / (windowMs * totalSlots)),
  };

  return [metrics, totalSlots];
}

/**
 * Per repo: its jobs, the latest one, pass rate and typical waits, split into the active
 * (some job shown) and the quiet.
 * @param {Job[]} all
 * @param {{ repos: { owner: string, name: string, url: string }[] }} data
 * @param {{ shown: (j: Job) => boolean, filter: AuthorKind | null }} ctx
 * @returns {{ activeRepos: RepoView[], quietRepos: RepoView[] }}
 */
function repoViews(all, data, { shown, filter }) {
  /** @type {Map<string, Job[]>} */
  const jobsByRepo = new Map();
  for (const j of all) {
    if (!shown(j)) continue;
    /** @type {Job[]} */ (jobsByRepo.get(j.repoFull) ?? jobsByRepo.set(j.repoFull, []).get(j.repoFull)).push(j);
  }
  const repos = data.repos.map(({ owner, name, url }) => {
    const js = jobsByRepo.get(`${owner}/${name}`) ?? [];
    const done = js.filter(counted);
    const pass = done.filter((j) => j.kind === "success").length;
    // Waiting jobs belong to the queue, not to history. Running ones lead the list.
    const ran = js
      .filter((j) => j.kind !== "queued")
      .sort((a, b) => Number(b.kind === "running") - Number(a.kind === "running"));
    const started = ran.filter((j) => j.startedAt); // got a runner: these are the results worth a glance
    return {
      owner,
      name,
      url,
      jobs: js,
      ran,
      started,
      running: js.filter((j) => j.kind === "running").length,
      queued: js.filter((j) => j.kind === "queued").length,
      oldestQueuedAt: Math.min(...js.filter((j) => j.kind === "queued").map((j) => t(j.createdAt))),
      last: started[0] ?? ran[0] ?? js[0],
      passRate: done.length ? pass / done.length : NaN,
      runP50: median(done.map(runMs).filter((x) => x > 0)),
      waitP50: median(
        js
          .filter((j) => j.startedAt)
          .map(waitMs)
          .filter((x) => x >= 0),
      ),
      lastAt: js.length ? Math.max(...js.map((j) => t(j.createdAt))) : -Infinity,
    };
  });
  const activeRepos = repos
    .filter((r) => r.jobs.length)
    .sort((a, b) => Number(b.running + b.queued > 0) - Number(a.running + a.queued > 0) || b.lastAt - a.lastAt);
  // Under the filter a repo without those authors' jobs isn't quiet, just someone else's.
  const quietRepos = filter ? [] : repos.filter((r) => !r.jobs.length);
  return { activeRepos, quietRepos };
}

/**
 * @param {Data} data
 * @param {number} now
 * @param {number} windowMs
 * @param {HistoryRun[]} [history]
 * @param {{ authors?: AuthorFilter }} [opts]
 * @returns {Model}
 */
export function buildModel(data, now, windowMs, history = [], opts = {}) {
  const filter = opts.authors && opts.authors !== "all" ? opts.authors : null;
  /** @param {Job} j @returns {boolean} */
  const shown = (j) => authorMatches(j, filter);
  const all = Object.entries(data.jobs).flatMap(([full, js]) =>
    js.map((j) => ({ ...j, repo: full.split("/").at(-1) ?? full, repoFull: full, kind: kind(j) })),
  );

  // Run times per job name, falling back to the repo's, for estimates. Stored history has
  // more of them than the runs GitHub still lists, so it comes first.
  /** @type {Map<string, number[]>} */
  const runsBy = new Map();
  /** @param {string} repo @param {string} name @param {number} d */
  const note = (repo, name, d) => {
    for (const k of [`${repo}::${name}`, repo]) {
      const xs = /** @type {number[]} */ (runsBy.get(k) ?? runsBy.set(k, []).get(k));
      xs.push(d);
    }
  };
  /** @type {Set<number>} */
  const inHistory = new Set();
  /** @type {Map<string, HistoryRun[]>} */
  const passedBy = new Map(); // passing runs per job, where the ghost cars come from
  for (const r of history) {
    inHistory.add(r.id);
    if (r.result === "success") {
      const k = `${r.repo.split("/").at(-1) ?? r.repo}::${r.name}`;
      /** @type {HistoryRun[]} */ (passedBy.get(k) ?? passedBy.set(k, []).get(k)).push(r);
    }
    const d = (r.completed ?? 0) - (r.started ?? 0);
    if (r.started && d > 0 && (r.result === "success" || r.result === "failure"))
      note(r.repo.split("/").at(-1) ?? r.repo, r.name, d);
  }
  for (const j of all) {
    const d = runMs(j);
    if (counted(j) && d > 0 && !inHistory.has(j.id)) note(j.repo, j.name, d);
  }
  for (const xs of runsBy.values()) xs.sort((a, b) => a - b);
  /**
   * A job's run time at quantile q of what it has taken before (the median unless asked).
   * @param {Job} j
   * @param {number} [q]
   * @returns {number}
   */
  const expected = (j, q = 0.5) => quantileSorted(runsBy.get(`${j.repo}::${j.name}`) ?? runsBy.get(j.repo) ?? [], q);
  const loading = !data.github.checkedAt;
  const lastDone = all.filter((j) => j.completedAt).reduce((m, j) => Math.max(m, t(j.completedAt)), NaN);
  const from = now - windowMs;

  // ---- Per target: nodes with bays, the queue, and timeline lanes
  const targets = data.targets.map((T) =>
    targetView(T, { all, now, filter, shown, from, expected, loading, lastDone, passedBy }),
  );

  // ---- Metrics for the window, across all targets
  const [metrics, totalSlots] = windowMetrics(all, targets, { from, windowMs, shown });

  // ---- Repos: active ones first, then by latest activity; idle ones folded away.
  const { activeRepos, quietRepos } = repoViews(all, data, { shown, filter });

  const lastFinished = all
    .filter(counted)
    .reduce(
      (best, j) => (!best || t(j.completedAt) > t(best.completedAt) ? j : best),
      /** @type {Job | null} */ (null),
    );
  // Jobs actually running: a runner still waiting for a job takes a bay but runs nothing.
  const runningCount = all.filter((j) => j.kind === "running" && shown(j)).length;
  const outdated = staleRuns(all);
  const stale = {
    runs: outdated,
    jobs: outdated.reduce((n, r) => n + r.queued.length + r.running.length, 0),
    // Bay time the queued ones would have taken.
    freesMs: outdated
      .flatMap((r) => r.queued)
      .reduce((sum, j) => {
        const d = expected(j);
        return sum + (Number.isFinite(d) ? d : UNKNOWN_RUN);
      }, 0),
  };
  const queueCount = targets.reduce((n, T) => n + T.queue.length, 0);
  // Who is behind the jobs on the wall, so the filter only appears when there is something to filter.
  const authors = { human: 0, bot: 0, agent: 0 };
  /** @type {Map<string, { kind: AuthorKind, name: string, jobs: number }>} */
  const names = new Map();
  for (const j of all) {
    const k = j.author?.kind ?? "human";
    authors[k] += 1;
    if (k === "human") continue;
    const author = /** @type {Author} */ (j.author);
    const key = `${k}:${author.name}`;
    names.set(key, { kind: k, name: author.name, jobs: (names.get(key)?.jobs ?? 0) + 1 });
  }
  return {
    loading,
    authorFilter: filter ?? "all",
    authors,
    authorsNamed: [...names.values()].sort((a, b) => b.jobs - a.jobs),
    multi: targets.length > 1,
    targets,
    from,
    metrics,
    activeRepos,
    quietRepos,
    expected,
    runningCount,
    queueCount,
    totalSlots,
    lastFinished,
    stale,
  };
}
