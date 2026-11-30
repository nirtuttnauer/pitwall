// Turns the poller's raw state into what the screen shows: bays, queue with start
// estimates, timeline lanes, metrics for a time window, and per-repo summaries.

const t = (s) => (s ? Date.parse(s) : NaN);
const median = (xs) => quantile(xs, 0.5);
function quantile(xs, q) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** running | queued | success | failure | cancelled | skipped */
export function kind(j) {
  if (j.status === "in_progress") return "running";
  if (["queued", "waiting", "pending", "requested"].includes(j.status)) return "queued";
  if (j.conclusion === "success") return "success";
  if (j.conclusion === "failure" || j.conclusion === "timed_out") return "failure";
  return j.conclusion === "skipped" ? "skipped" : "cancelled";
}
export const KIND_LABEL = { running: "Running", queued: "Queued", success: "Passed", failure: "Failed", cancelled: "Cancelled", skipped: "Skipped" };

/** Where a job is in its steps: { total, done, current, currentIndex, failed } or null. */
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

const counted = (j) => j.status === "completed" && j.conclusion !== "skipped" && j.conclusion !== "cancelled";
export const waitMs = (j) => t(j.startedAt) - t(j.createdAt);
export const runMs = (j) => t(j.completedAt) - t(j.startedAt);

export function buildModel(data, now, windowMs) {
  const slots = Math.max(1, data.pi.slots || 2);
  const all = Object.entries(data.jobs).flatMap(([full, js]) => js.map((j) => ({ ...j, repo: full.split("/")[1], kind: kind(j) })));

  // Typical run time per job name, falling back to the repo's, for ETAs.
  const runsBy = new Map();
  for (const j of all) {
    if (!counted(j)) continue;
    const d = runMs(j);
    if (!(d > 0)) continue;
    for (const k of [`${j.repo}::${j.name}`, j.repo]) (runsBy.get(k) ?? runsBy.set(k, []).get(k)).push(d);
  }
  const expected = (j) => median(runsBy.get(`${j.repo}::${j.name}`) ?? runsBy.get(j.repo) ?? []);

  // ---- Bays: one per live runner pod, padded to the Pi-wide capacity
  const running = all.filter((j) => j.kind === "running").sort((a, b) => t(a.startedAt) - t(b.startedAt));
  const byRunner = new Map(running.filter((j) => j.runner).map((j) => [j.runner, j]));
  const live = data.pi.pods.filter((p) => p.phase === "Running" || p.phase === "Pending");
  const occupants = live.map((pod) => ({ pod, job: byRunner.get(pod.name) }));
  for (const j of running) if (!occupants.some((o) => o.job?.id === j.id)) occupants.push({ job: j });
  occupants.sort((a, b) => (t(a.job?.startedAt) || t(a.pod?.startedAt)) - (t(b.job?.startedAt) || t(b.pod?.startedAt)));
  const lastDone = all.filter((j) => j.completedAt).reduce((m, j) => Math.max(m, t(j.completedAt)), NaN);
  const bayCount = Math.max(slots, occupants.length);
  const bays = Array.from({ length: bayCount }, (_, i) => {
    const o = occupants[i];
    if (!o) return { idle: true, lastDone };
    const since = t(o.job?.startedAt) || t(o.pod?.startedAt);
    return { idle: false, job: o.job, pod: o.pod, repo: o.job?.repo ?? o.pod?.repo, since, expected: o.job ? expected(o.job) : NaN };
  });

  // ---- Queue, oldest first, with a rough start estimate: each queued job takes the
  // next bay to free up (running jobs free at start + typical run).
  const queued = all.filter((j) => j.kind === "queued").sort((a, b) => t(a.createdAt) - t(b.createdAt));
  const freeAt = bays.map((b) => (b.idle ? now : Math.max(now + 30e3, b.since + (Number.isFinite(b.expected) ? b.expected : 10 * 60e3))));
  const queue = queued.map((j) => {
    const i = freeAt.indexOf(Math.min(...freeAt));
    const startsAt = freeAt[i];
    const exp = expected(j);
    freeAt[i] = startsAt + (Number.isFinite(exp) ? exp : 10 * 60e3);
    return { job: j, since: t(j.createdAt), startsAt };
  });

  // ---- Timeline lanes for the window, one per bay. Each job goes to the bay that freed up
  // first; GitHub timestamps can overlap back-to-back jobs by a few seconds, so overlaps
  // never open extra lanes.
  const from = now - windowMs;
  const spans = all
    .filter((j) => j.startedAt)
    .map((j) => ({ job: j, start: t(j.startedAt), end: j.completedAt ? t(j.completedAt) : now }))
    .filter((s) => s.end >= from && s.end - s.start > 0)
    .sort((a, b) => a.start - b.start);
  const laneEnds = Array(slots).fill(-Infinity);
  const lanes = Array.from({ length: slots }, () => []);
  for (const s of spans) {
    const li = laneEnds.indexOf(Math.min(...laneEnds));
    laneEnds[li] = Math.max(laneEnds[li], s.end);
    lanes[li].push(s);
  }

  // ---- Metrics for the window
  const inWindow = all.filter((j) => t(j.createdAt) >= from);
  const done = inWindow.filter(counted);
  const passed = done.filter((j) => j.kind === "success").length;
  const waits = inWindow.filter((j) => j.startedAt).map(waitMs).filter((x) => x >= 0);
  const runs = done.map(runMs).filter((x) => x > 0);
  const busy = spans.reduce((sum, s) => sum + Math.max(0, s.end - Math.max(s.start, from)), 0);
  const metrics = {
    jobs: inWindow.length,
    failed: done.length - passed,
    passRate: done.length ? passed / done.length : NaN,
    waitP50: median(waits),
    waitP90: quantile(waits, 0.9),
    runP50: median(runs),
    busy: busy / (windowMs * slots),
  };

  // ---- Repos: active ones first, then by latest activity; idle ones folded away.
  const repos = data.repos.map(({ owner, name, url }) => {
    const js = (data.jobs[`${owner}/${name}`] ?? []).map((j) => ({ ...j, repo: name, kind: kind(j) }));
    const done = js.filter(counted);
    const pass = done.filter((j) => j.kind === "success").length;
    return {
      name, url, jobs: js,
      running: js.filter((j) => j.kind === "running").length,
      queued: js.filter((j) => j.kind === "queued").length,
      last: js[0],
      passRate: done.length ? pass / done.length : NaN,
      runP50: median(done.map(runMs).filter((x) => x > 0)),
      waitP50: median(js.filter((j) => j.startedAt).map(waitMs).filter((x) => x >= 0)),
      lastAt: js.length ? Math.max(...js.map((j) => t(j.createdAt))) : -Infinity,
    };
  });
  const activeRepos = repos
    .filter((r) => r.jobs.length)
    .sort((a, b) => (b.running + b.queued > 0) - (a.running + a.queued > 0) || b.lastAt - a.lastAt);
  const quietRepos = repos.filter((r) => !r.jobs.length);

  return { loading: !data.github.checkedAt, slots, bays, queue, lanes, from, metrics, activeRepos, quietRepos, expected, runningCount: running.length };
}
