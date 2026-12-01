// The maths behind the Insights screen, over stored history records (see historyRecord
// in poller.js). Everything answers one question: is CI getting slower or flakier?

const DAY = 864e5;
const median = (xs) => quantile(xs, 0.5);
function quantile(xs, q) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}
const passed = (r) => r.result === "success";
const failed = (r) => r.result === "failure" || r.result === "timed_out";
const counted = (r) => passed(r) || failed(r);
const wait = (r) => (r.started && r.created ? r.started - r.created : NaN);
const run = (r) => (r.completed && r.started ? r.completed - r.started : NaN);
const good = (x) => Number.isFinite(x) && x >= 0;
const startOfDay = (ms) => new Date(ms).setHours(0, 0, 0, 0);

function summary(records) {
  const c = records.filter(counted);
  return {
    jobs: records.length,
    counted: c.length,
    failed: c.filter(failed).length,
    passRate: c.length ? c.filter(passed).length / c.length : NaN,
    waitP50: median(c.map(wait).filter(good)),
    waitP90: quantile(c.map(wait).filter(good), 0.9),
    runP50: median(c.map(run).filter(good)),
  };
}

export function buildInsights(history, now, days = 30) {
  const today = startOfDay(now);
  const from = today - (days - 1) * DAY;
  const inRange = history.filter((r) => r.completed >= from && r.completed <= now);

  // ---- One bucket per calendar day
  const daily = Array.from({ length: days }, (_, i) => {
    const day = new Date(from).setDate(new Date(from).getDate() + i); // calendar days, DST-safe
    return { day, records: [] };
  });
  for (const r of inRange) {
    const i = Math.round((startOfDay(r.completed) - from) / DAY);
    daily[Math.min(days - 1, Math.max(0, i))].records.push(r);
  }
  for (const d of daily) Object.assign(d, summary(d.records), { records: undefined });

  // ---- This half of the window against the half before it
  const half = Math.floor(days / 2);
  const mid = today - (half - 1) * DAY;
  const recent = summary(inRange.filter((r) => r.completed >= mid));
  const before = summary(inRange.filter((r) => r.completed < mid));

  // ---- Flaky: the same job on the same commit both failed and passed
  const bySha = new Map();
  for (const r of inRange) {
    if (!r.sha || !counted(r)) continue;
    const key = `${r.repo}\n${r.name}\n${r.sha}`;
    (bySha.get(key) ?? bySha.set(key, []).get(key)).push(r);
  }
  const flakyBy = new Map();
  for (const [key, rs] of bySha) {
    const [repo, name] = key.split("\n");
    const k = `${repo}\n${name}`;
    const f = flakyBy.get(k) ?? { repo, name, commits: 0, flakyCommits: 0, lastAt: 0, failedSteps: new Map() };
    f.commits++;
    if (rs.some(passed) && rs.some(failed)) {
      f.flakyCommits++;
      f.lastAt = Math.max(f.lastAt, ...rs.map((r) => r.completed));
      for (const r of rs.filter(failed))
        if (r.failed) f.failedSteps.set(r.failed, (f.failedSteps.get(r.failed) ?? 0) + 1);
    }
    flakyBy.set(k, f);
  }
  const flaky = [...flakyBy.values()]
    .filter((f) => f.flakyCommits > 0)
    .map((f) => ({
      ...f,
      failedSteps: undefined,
      step: [...f.failedSteps].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
    }))
    .sort((a, b) => b.flakyCommits - a.flakyCommits || b.lastAt - a.lastAt);

  // ---- Slowest steps: typical duration now, and in the half before
  const stepBy = new Map();
  for (const r of inRange) {
    if (!passed(r)) continue; // failed jobs cut steps short
    for (const [step, ms] of r.steps ?? []) {
      const key = `${r.repo}\n${r.name}\n${step}`;
      const s = stepBy.get(key) ?? { repo: r.repo, job: r.name, step, recent: [], before: [] };
      (r.completed >= mid ? s.recent : s.before).push(ms);
      stepBy.set(key, s);
    }
  }
  const steps = [...stepBy.values()]
    .filter((s) => s.recent.length + s.before.length >= 2)
    .map((s) => ({
      repo: s.repo,
      job: s.job,
      step: s.step,
      runs: s.recent.length + s.before.length,
      p50: median(s.recent.length ? s.recent : s.before),
      before: s.recent.length ? median(s.before) : NaN,
    }))
    .sort((a, b) => b.p50 - a.p50)
    .slice(0, 8);

  // ---- Hours of the day: when jobs arrive and how long they wait
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, jobs: 0, waits: [] }));
  for (const r of inRange) {
    if (!r.created) continue;
    const h = hours[new Date(r.created).getHours()];
    h.jobs++;
    if (counted(r) && good(wait(r))) h.waits.push(wait(r));
  }
  for (const h of hours) Object.assign(h, { waitP50: median(h.waits), waits: undefined });

  // ---- What each job costs the runner (only jobs whose pod was sampled)
  const useBy = new Map();
  for (const r of inRange) {
    if (!Number.isFinite(r.cpuAvg)) continue;
    const key = `${r.repo}\n${r.name}`;
    const u = useBy.get(key) ?? { repo: r.repo, name: r.name, cpuAvg: [], cpuPeak: [], memPeak: [] };
    u.cpuAvg.push(r.cpuAvg);
    u.cpuPeak.push(r.cpuPeak);
    u.memPeak.push(r.memPeak);
    useBy.set(key, u);
  }
  const usage = [...useBy.values()]
    .map((u) => ({
      repo: u.repo,
      name: u.name,
      runs: u.cpuAvg.length,
      cpuAvg: median(u.cpuAvg),
      cpuPeak: Math.max(...u.cpuPeak),
      memPeak: Math.max(...u.memPeak),
    }))
    .sort((a, b) => b.cpuAvg - a.cpuAvg);

  const first = history.reduce((m, r) => Math.min(m, r.completed ?? Infinity), Infinity);
  // How far off the first start estimate was, for jobs that waited with one on record.
  const misses = inRange.filter((r) => Number.isFinite(r.eta) && r.started).map((r) => Math.abs(r.started - r.eta));
  const etaError = { typical: median(misses), jobs: misses.length };

  return {
    days,
    from,
    total: summary(inRange),
    recent,
    before,
    half,
    etaError,
    daily,
    flaky,
    steps,
    hours,
    usage,
    daysOfData: Number.isFinite(first)
      ? Math.max(1, Math.round((today - startOfDay(Math.max(first, from))) / DAY) + 1)
      : 0,
  };
}
