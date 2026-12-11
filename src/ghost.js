// Ghost cars: every running job races the fastest passing run of the same job that came
// before it. The ghost is a finished record from history (see historyRecord in poller.js);
// its step times line up with the live job's steps by name, so the step bar can show where
// the ghost crossed each step boundary and which step is losing the time.

/** How long a live step took, or has taken so far; null when it hasn't started or GitHub gave no times. */
export function stepMs(s, now) {
  if (s.status === "in_progress") {
    const at = Date.parse(s.at ?? "");
    return Number.isFinite(at) ? Math.max(0, now - at) : null;
  }
  return s.status === "completed" && Number.isFinite(s.ms) ? s.ms : null;
}

const runTime = (r) => r.completed - r.started;
const passed = (r) => r.result === "success" && r.started && r.completed > r.started && r.steps?.length;

/**
 * The fastest passing run of `job` in history (repo and job name match), preferring runs on the
 * job's own branch, then main (or master), then any branch. Null when there is none.
 * Returns { id, ms, branch, completed, sameBranch, steps: [[name, ms], ...] }.
 */
export function bestRun(history, job) {
  const repo = job.repoFull ?? job.repo;
  const mine = history.filter(
    (r) =>
      r.id !== job.id && r.name === job.name && (r.repo === repo || r.repo.split("/")[1] === job.repo) && passed(r),
  );
  if (!mine.length) return null;
  const fastest = (rs) => rs.reduce((a, b) => (runTime(b) < runTime(a) ? b : a), rs[0]);
  const pick = (branch) => {
    const rs = mine.filter((r) => r.branch === branch);
    return rs.length ? fastest(rs) : null;
  };
  const r = pick(job.branch) ?? pick("main") ?? pick("master") ?? fastest(mine);
  return {
    id: r.id,
    ms: runTime(r),
    branch: r.branch,
    completed: r.completed,
    sameBranch: r.branch === job.branch,
    steps: r.steps,
  };
}

/**
 * The ghost's time for each live step, matched by name (the nth step called X in the live job
 * gets the nth step called X in the ghost). Null where the ghost has no such step. When fewer
 * than half the live steps match, the workflow has changed too much to compare, and it returns null.
 */
export function ghostSteps(steps, ghost) {
  if (!ghost?.steps?.length || !steps.length) return null;
  const pool = new Map();
  for (const [name, ms] of ghost.steps) (pool.get(name) ?? pool.set(name, []).get(name)).push(ms);
  const seen = new Map();
  const out = steps.map((s) => {
    const n = seen.get(s.name) ?? 0;
    seen.set(s.name, n + 1);
    const ms = pool.get(s.name)?.[n];
    return Number.isFinite(ms) ? ms : null;
  });
  return out.filter((x) => x !== null).length * 2 >= steps.length ? out : null;
}

/**
 * Where to draw a running job's steps, in milliseconds along one time axis. Steps that ran are as
 * long as they took (a sliver at least: 3% of the time so far). Steps still to come share the time
 * the job typically has left (`left`), weighted by how long the ghost spent on each when there is
 * one; with no typical run, each gets an average step. Ghost ticks mark where the ghost finished
 * each step, so a tick left of a step's end means the ghost was through it sooner.
 *
 * Returns { total, segments: [{ start, len, took, ghost }], ticks: [{ at, index }] }.
 */
export function stepLayout(steps, now, left, ghost) {
  const took = steps.map((s) => stepMs(s, now));
  const g = ghostSteps(steps, ghost);
  const spent = took.reduce((sum, x) => sum + (x ?? 0), 0);
  const slim = Math.max(1, spent * 0.03);
  const toCome = took.map((x, k) => (x === null ? k : -1)).filter((k) => k >= 0);
  const ran = steps.length - toCome.length;
  const even = left !== null ? left / Math.max(1, toCome.length) : spent / Math.max(1, ran);
  // The ghost's share of each step still to come; steps it didn't have count as its average one.
  const known = g ? toCome.map((k) => g[k]).filter((x) => x !== null) : [];
  const avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
  const weight = (k) => (g && avg > 0 ? (g[k] ?? avg) : 1);
  const weights = toCome.reduce((sum, k) => sum + weight(k), 0);
  const ahead = (k) => Math.max(slim, left !== null && weights > 0 ? (left * weight(k)) / weights : even);

  let at = 0;
  const segments = steps.map((_, k) => {
    const len = took[k] === null ? ahead(k) : Math.max(took[k], slim);
    const seg = { start: at, len, took: took[k], ghost: g ? g[k] : null };
    at += len;
    return seg;
  });
  const ticks = [];
  if (g) {
    let c = 0;
    g.forEach((ms, index) => {
      if (ms === null) return;
      c += ms;
      ticks.push({ at: c, index });
    });
  }
  const total = Math.max(at, ticks.at(-1)?.at ?? 0, 1);
  return { total, segments, ticks };
}

/**
 * How far behind (positive ms) or ahead (negative) of the ghost the job is so far: finished steps
 * count what they took against the ghost's time; the step in progress counts only once it has
 * run past the ghost's time, since it may still finish quicker. `worst` is the step that has lost
 * the most time, when any has. Null without a ghost to compare with.
 */
export function ghostGap(steps, now, ghost) {
  const g = ghostSteps(steps, ghost);
  if (!g) return null;
  let ms = 0;
  let compared = 0;
  let worst = null;
  steps.forEach((s, k) => {
    const took = stepMs(s, now);
    if (took === null || g[k] === null) return;
    const d = s.status === "in_progress" ? Math.max(0, took - g[k]) : took - g[k];
    if (s.status !== "in_progress") compared++;
    ms += d;
    if (d > 0 && (!worst || d > worst.ms)) worst = { name: s.name, index: k, ms: d };
  });
  if (!compared && ms === 0) return null;
  return { ms, worst };
}
