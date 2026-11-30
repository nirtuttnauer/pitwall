// Turns the poller's raw state into what the screen shows: per target, its nodes and
// their bays, the queue with start estimates and timeline lanes; plus metrics for a time
// window and per-repo summaries across all targets.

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

/** Bays a node offers: the target's override, else how many runner requests fit in ~95% of its CPU. */
function nodeSlots(target, node) {
  if (!node.ready || !node.schedulable) return 0;
  if (target.slotsPerNode) return target.slotsPerNode;
  return target.runnerCpuM > 0 ? Math.max(1, Math.floor((node.cpuM * 0.95) / target.runnerCpuM)) : 1;
}

export function buildModel(data, now, windowMs) {
  const all = Object.entries(data.jobs).flatMap(([full, js]) => js.map((j) => ({ ...j, repo: full.split("/")[1], repoFull: full, kind: kind(j) })));

  // Typical run time per job name, falling back to the repo's, for ETAs.
  const runsBy = new Map();
  for (const j of all) {
    if (!counted(j)) continue;
    const d = runMs(j);
    if (!(d > 0)) continue;
    for (const k of [`${j.repo}::${j.name}`, j.repo]) (runsBy.get(k) ?? runsBy.set(k, []).get(k)).push(d);
  }
  const expected = (j) => median(runsBy.get(`${j.repo}::${j.name}`) ?? runsBy.get(j.repo) ?? []);
  const lastDone = all.filter((j) => j.completedAt).reduce((m, j) => Math.max(m, t(j.completedAt)), NaN);
  const from = now - windowMs;

  // ---- Per target: nodes with bays, the queue, and timeline lanes
  const targets = data.targets.map((T) => {
    const jobs = all.filter((j) => j.targetId === T.id);
    const running = jobs.filter((j) => j.kind === "running").sort((a, b) => t(a.startedAt) - t(b.startedAt));
    const byRunner = new Map(running.filter((j) => j.runner).map((j) => [j.runner, j]));
    const live = T.pods.filter((p) => p.phase === "Running" || p.phase === "Pending");

    const nodes = T.nodes.map((n) => ({
      ...n,
      slots: nodeSlots(T, n),
      occupants: [],
      vitals: T.vitals && (T.vitals.hostname === n.name || T.nodes.length === 1) ? T.vitals : null,
    }));
    const nodeByName = new Map(nodes.map((n) => [n.name, n]));
    const waiting = []; // runner pods the scheduler hasn't placed yet
    for (const pod of live) {
      const o = { pod, job: byRunner.get(pod.name) };
      if (pod.node && nodeByName.has(pod.node)) nodeByName.get(pod.node).occupants.push(o);
      else waiting.push(o);
    }
    // Running jobs GitHub knows about but whose pod we didn't see: put them where there's room.
    for (const j of running) {
      if (nodes.some((n) => n.occupants.some((o) => o.job?.id === j.id))) continue;
      const n = nodes.find((x) => x.occupants.length < x.slots) ?? nodes[0];
      n?.occupants.push({ job: j });
    }
    for (const n of nodes) {
      n.occupants.sort((a, b) => (t(a.job?.startedAt) || t(a.pod?.startedAt)) - (t(b.job?.startedAt) || t(b.pod?.startedAt)));
      n.bays = Array.from({ length: Math.max(n.slots, n.occupants.length) }, (_, i) => {
        const o = n.occupants[i];
        if (!o) return { idle: true, lastDone };
        const since = t(o.job?.startedAt) || t(o.pod?.startedAt);
        return { idle: false, job: o.job, pod: o.pod, repo: o.job?.repo ?? o.pod?.repo, since, expected: o.job ? expected(o.job) : NaN };
      });
      n.busy = n.occupants.length;
    }
    const bays = nodes.flatMap((n) => n.bays);
    const slots = bays.length; // a target that's down offers none

    // Queue, oldest first: each queued job takes the next bay to free up.
    const freeAt = bays.length
      ? bays.map((b) => (b.idle ? now : Math.max(now + 30e3, b.since + (Number.isFinite(b.expected) ? b.expected : 10 * 60e3))))
      : [now];
    const queue = jobs
      .filter((j) => j.kind === "queued")
      .sort((a, b) => t(a.createdAt) - t(b.createdAt))
      .map((j) => {
        const i = freeAt.indexOf(Math.min(...freeAt));
        const startsAt = freeAt[i];
        const exp = expected(j);
        freeAt[i] = startsAt + (Number.isFinite(exp) ? exp : 10 * 60e3);
        return { job: j, since: t(j.createdAt), startsAt };
      });

    // Timeline lanes, one per bay. Each job goes to the lane that freed up first; GitHub
    // timestamps can overlap back-to-back jobs by a few seconds, so overlaps never add lanes.
    const spans = jobs
      .filter((j) => j.startedAt)
      .map((j) => ({ job: j, start: t(j.startedAt), end: j.completedAt ? t(j.completedAt) : now }))
      .filter((s) => s.end >= from && s.end - s.start > 0)
      .sort((a, b) => a.start - b.start);
    const laneCount = Math.max(1, slots);
    const laneEnds = Array(laneCount).fill(-Infinity);
    const lanes = Array.from({ length: laneCount }, () => []);
    for (const s of spans) {
      const li = laneEnds.indexOf(Math.min(...laneEnds));
      laneEnds[li] = Math.max(laneEnds[li], s.end);
      lanes[li].push(s);
    }

    // Busy means a bay is taken, so a runner pod still picking up its job counts too.
    const busyBays = nodes.reduce((sum, n) => sum + n.busy, 0);
    return { ...T, nodes, waiting, queue, lanes, spans, slots, runningCount: nodes.length ? busyBays : running.length };
  });

  // ---- Metrics for the window, across all targets
  const inWindow = all.filter((j) => t(j.createdAt) >= from);
  const done = inWindow.filter(counted);
  const passed = done.filter((j) => j.kind === "success").length;
  const waits = inWindow.filter((j) => j.startedAt).map(waitMs).filter((x) => x >= 0);
  const runs = done.map(runMs).filter((x) => x > 0);
  const totalSlots = targets.reduce((sum, T) => sum + T.slots, 0) || 1;
  const busy = targets.flatMap((T) => T.spans).reduce((sum, s) => sum + Math.max(0, s.end - Math.max(s.start, from)), 0);
  const metrics = {
    jobs: inWindow.length,
    failed: done.length - passed,
    passRate: done.length ? passed / done.length : NaN,
    waitP50: median(waits),
    waitP90: quantile(waits, 0.9),
    runP50: median(runs),
    busy: Math.min(1, busy / (windowMs * totalSlots)),
  };

  // ---- Repos: active ones first, then by latest activity; idle ones folded away.
  const repos = data.repos.map(({ owner, name, url }) => {
    const js = (data.jobs[`${owner}/${name}`] ?? []).map((j) => ({ ...j, repo: name, repoFull: `${owner}/${name}`, kind: kind(j) }));
    const done = js.filter(counted);
    const pass = done.filter((j) => j.kind === "success").length;
    // Waiting jobs belong to the queue, not to history. Running ones lead the list.
    const ran = js.filter((j) => j.kind !== "queued").sort((a, b) => (b.kind === "running") - (a.kind === "running"));
    const started = ran.filter((j) => j.startedAt); // got a runner: these are the results worth a glance
    return {
      name, url, jobs: js, ran, started,
      running: js.filter((j) => j.kind === "running").length,
      queued: js.filter((j) => j.kind === "queued").length,
      last: started[0] ?? ran[0] ?? js[0],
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

  const lastFinished = all.filter(counted).reduce((best, j) => (!best || t(j.completedAt) > t(best.completedAt) ? j : best), null);
  const runningCount = targets.reduce((n, T) => n + T.runningCount, 0);
  const queueCount = targets.reduce((n, T) => n + T.queue.length, 0);
  return {
    loading: !data.github.checkedAt,
    multi: targets.length > 1,
    targets, from, metrics, activeRepos, quietRepos, expected,
    runningCount, queueCount, totalSlots, lastFinished,
  };
}
