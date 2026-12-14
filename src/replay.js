// Replay: a past day of stored job history, played back like race footage. The bays fill and
// empty, the queue grows and drains, and the scrubber marks every failure. Everything here is
// worked out from history records (see historyRecord in poller.js); records don't say which
// runner took a job, so each job is put in the first bay that was free when it started.

const MIN = 60_000,
  DAY = 864e5;

/** Local midnight of the day holding `t`. */
export const dayStart = (t) => new Date(t).setHours(0, 0, 0, 0);
/** Local midnight of the day after the one holding `t` (days are not always 24h long). */
const nextDay = (t) => {
  const d = new Date(dayStart(t));
  d.setDate(d.getDate() + 1);
  return d.getTime();
};

/** How long a finished job stays shown in its bay, with its result, after it ends. */
export const BOXED_MS = 3 * MIN;

/** Playback speeds: replay milliseconds per real second. */
export const SPEEDS = [
  { key: "1m", label: "1 min/s", ms: MIN },
  { key: "5m", label: "5 min/s", ms: 5 * MIN },
  { key: "15m", label: "15 min/s", ms: 15 * MIN },
  { key: "1h", label: "1 hr/s", ms: 60 * MIN },
];

/** The kind a finished record is drawn as (the same words the live screens use). */
export function resultKind(result) {
  if (result === "success") return "success";
  if (result === "failure" || result === "timed_out" || result === "startup_failure") return "failure";
  if (result === "skipped") return "skipped";
  return "cancelled";
}

const usable = (r) => Number.isFinite(r.created) && Number.isFinite(r.completed) && r.completed >= r.created;

/**
 * The days that have something to replay, newest first: [{ day, jobs, failed }]. `day` is
 * local midnight. Today counts once it has a finished job.
 */
export function replayDays(history, now, max = 30) {
  const by = new Map();
  for (const r of history) {
    if (!usable(r) || r.created > now) continue;
    const d = dayStart(r.started ?? r.created);
    const x = by.get(d) ?? { day: d, jobs: 0, failed: 0 };
    x.jobs++;
    if (resultKind(r.result) === "failure") x.failed++;
    by.set(d, x);
  }
  return [...by.values()].sort((a, b) => b.day - a.day).slice(0, max);
}

/**
 * Lay out one stretch of history for playback.
 *   history  finished-job records
 *   from,to  the stretch (ms)
 *   targets  [{ id, name, slots }] as the live model knows them, for bay counts and names
 * → { from, to, targets: [{ id, name, slots, lanes: Job[][] }], jobs: Job[], failures: Job[],
 *     depth: number[], busy: number[], bucketMs, peak: { queue, at } }
 * A Job is { id, repo, name, branch, sha, target, kind, failed, created, started, completed, lane }.
 * `started` is null for a job cancelled before a runner took it: it only ever waited.
 * More bays than a target has today appear when history needs them (it had more bays then).
 */
export function buildReplay(history, from, to, targets = [], buckets = 240) {
  const known = new Map(targets.map((T) => [T.id, T]));
  const jobs = history
    .filter((r) => usable(r) && r.created < to && r.completed > from)
    .map((r) => ({
      id: r.id,
      repo: r.repo,
      name: r.name,
      branch: r.branch,
      sha: r.sha ?? null,
      target: r.target ?? (targets.length === 1 ? targets[0].id : "unknown"),
      kind: resultKind(r.result),
      failed: r.failed ?? null,
      created: r.created,
      // A start before creation (a re-run) or after the end is GitHub's bookkeeping, not a wait.
      started: Number.isFinite(r.started) ? Math.min(Math.max(r.started, r.created), r.completed) : null,
      completed: r.completed,
      lane: -1,
    }))
    .sort((a, b) => (a.started ?? a.created) - (b.started ?? b.created) || a.id - b.id);

  const groups = new Map();
  for (const j of jobs) {
    if (!groups.has(j.target)) groups.set(j.target, []);
    groups.get(j.target).push(j);
  }
  // Targets in the live order first, then any that only history remembers.
  const ids = [
    ...targets.map((T) => T.id).filter((id) => groups.has(id)),
    ...[...groups.keys()].filter((id) => !known.has(id)),
  ];
  const outTargets = ids.map((id) => {
    const T = known.get(id);
    const slots = Math.max(1, T?.slots ?? 0);
    const freeAt = Array.from({ length: slots }, () => -Infinity);
    for (const j of groups.get(id)) {
      if (j.started === null) continue;
      let lane = freeAt.findIndex((f) => f <= j.started);
      if (lane < 0) lane = freeAt.push(-Infinity) - 1;
      freeAt[lane] = j.completed;
      j.lane = lane;
    }
    const lanes = freeAt.map(() => []);
    const groupJobs = groups.get(id);
    for (const j of groupJobs) if (j.lane >= 0) lanes[j.lane].push(j);
    const byCreated = [...groupJobs].sort((a, b) => a.created - b.created || a.id - b.id);
    return { id, name: T?.name ?? id, slots, lanes, byCreated };
  });

  const bucketMs = Math.max(1, (to - from) / buckets);
  const depth = new Array(buckets).fill(0);
  const busy = new Array(buckets).fill(0);
  const mark = (series, a, b) => {
    const i0 = Math.max(0, Math.floor((a - from) / bucketMs));
    const i1 = Math.min(buckets - 1, Math.ceil((b - from) / bucketMs) - 1);
    for (let i = i0; i <= i1; i++) series[i]++;
  };
  for (const j of jobs) {
    const waitEnd = j.started ?? j.completed;
    if (waitEnd > j.created) mark(depth, j.created, waitEnd);
    if (j.started !== null && j.completed > j.started) mark(busy, j.started, j.completed);
  }
  // The longest the queue got, found exactly: +1 as each job arrives, -1 as it leaves the queue.
  const moves = jobs
    .filter((j) => (j.started ?? j.completed) > j.created)
    .flatMap((j) => [
      [Math.max(j.created, from), 1],
      [j.started ?? j.completed, -1],
    ])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let peak = { queue: 0, at: from };
  let n = 0;
  for (const [at, d] of moves) {
    n += d;
    if (n > peak.queue && at < to) peak = { queue: n, at };
  }
  const failures = jobs.filter((j) => j.kind === "failure" && j.completed >= from && j.completed <= to);
  return { from, to, targets: outTargets, jobs, failures, depth, busy, bucketMs, peak };
}

const HOUR = 60 * MIN;

/**
 * The replay of the local day that holds `day`, cut off at `now` when it is today. The
 * scrubber spans the hours that saw jobs (with half an hour either side, to whole hours), so
 * a day of office-hours CI isn't squeezed into a third of it.
 */
export function replayDay(history, day, now, targets = []) {
  const start = dayStart(day);
  const end = Math.min(nextDay(start), Math.max(now, start + MIN));
  const inDay = history.filter((r) => usable(r) && r.created < end && r.completed > start);
  if (!inDay.length) return buildReplay(history, start, end, targets);
  const first = Math.min(...inDay.map((r) => r.created)) - HOUR / 2;
  const last = Math.max(...inDay.map((r) => r.completed)) + HOUR / 2;
  const from = Math.max(start, start + Math.floor((first - start) / HOUR) * HOUR);
  const to = Math.min(end, start + Math.ceil((last - start) / HOUR) * HOUR);
  return buildReplay(history, from, Math.max(to, from + HOUR), targets);
}

/**
 * The wall at one moment: what each bay holds, who is waiting, and the score so far.
 * → { t, targets: [{ id, name, bays: Bay[], waiting: Job[] }], running, waiting, passed,
 *     failed, cancelled, finished }
 * A Bay is { lane, job, state: "running" | "boxed" | "free", progress (0..1), elapsed }.
 * "boxed" is a job that ended in the last BOXED_MS, still shown with its result.
 */
export function frameAt(rp, t) {
  let running = 0,
    waiting = 0,
    passed = 0,
    failed = 0,
    cancelled = 0;
  for (const j of rp.jobs) {
    if (j.completed <= t && j.completed >= rp.from) {
      if (j.kind === "success") passed++;
      else if (j.kind === "failure") failed++;
      else cancelled++;
    }
  }
  const targets = rp.targets.map((T) => {
    const bays = T.lanes.map((lane, i) => {
      // Each lane's jobs are ordered by `started` and non-overlapping, so a single scan with
      // early exit finds either the running job or the latest job that ended within BOXED_MS.
      let on = null;
      let last = null;
      for (const j of lane) {
        if (j.started > t) break;
        if (t < j.completed) {
          on = j;
          break;
        }
        if (t - j.completed < BOXED_MS) last = j;
      }
      if (on) {
        running++;
        const len = on.completed - on.started;
        return {
          lane: i,
          job: on,
          state: "running",
          elapsed: t - on.started,
          progress: len > 0 ? (t - on.started) / len : 1,
        };
      }
      if (last) return { lane: i, job: last, state: "boxed", elapsed: last.completed - last.started, progress: 1 };
      return { lane: i, job: null, state: "free", elapsed: 0, progress: 0 };
    });
    const queue = [];
    const targetJobs = T.byCreated ?? rp.jobs;
    for (const j of targetJobs) {
      if (j.created > t) break;
      if ((T.byCreated || j.target === T.id) && t < (j.started ?? j.completed)) queue.push(j);
    }
    waiting += queue.length;
    return { id: T.id, name: T.name, bays, waiting: queue };
  });
  return { t, targets, running, waiting, passed, failed, cancelled, finished: passed + failed + cancelled };
}

/**
 * Where playback goes next from `t` after `step` ms. Long quiet stretches (nothing running or
 * waiting) are skipped, landing a minute before the next job arrives, so a day plays in
 * seconds rather than minutes. Returns rp.to at the end.
 */
export function advance(rp, t, step) {
  const next = Math.min(rp.to, t + step);
  const active = (x) => rp.jobs.some((j) => j.created <= x && x < j.completed);
  if (active(t) || active(next)) return next;
  const upcoming = rp.jobs.map((j) => j.created).filter((c) => c > next);
  if (!upcoming.length) return rp.to;
  const land = Math.min(...upcoming) - MIN;
  return land - next > 10 * MIN ? Math.min(rp.to, land) : next;
}

/** The first moment worth showing: a minute before the first job of the stretch arrives. */
export function firstMoment(rp) {
  const c = rp.jobs.map((j) => Math.max(j.created, rp.from));
  return c.length ? Math.max(rp.from, Math.min(...c) - MIN) : rp.from;
}

const pad = (n) => String(n).padStart(2, "0");

/** A link-able moment: "#replay=2026-12-10T14:32" in local time. */
export function replayHash(t) {
  const d = new Date(t);
  return `#replay=${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The moment in a "#replay=…" hash (or a bare date for its first moment), or null. */
export function parseReplayHash(hash) {
  const m = /^#?replay=(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(String(hash ?? "").trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map((x) => (x === undefined ? undefined : Number(x)));
  const t = new Date(y, mo - 1, d, h ?? 0, mi ?? 0).getTime();
  if (!Number.isFinite(t) || new Date(t).getDate() !== d) return null;
  return { day: dayStart(t), t: h === undefined ? null : t };
}

export { DAY };
