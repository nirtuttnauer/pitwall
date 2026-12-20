// @ts-check
// The maths behind the Insights screen, over stored history records (see historyRecord
// in poller.js). Everything answers one question: is CI getting slower or flakier?

import { median, quantileSorted } from "./model.js";

const DAY = 864e5;

/**
 * A stored history record, as far as insights reads it.
 * @typedef {Object} HistoryLine
 * @property {string} repo
 * @property {string} name
 * @property {number | null} [completed]
 * @property {number | null} [started]
 * @property {number | null} [created]
 * @property {string | null} [result]
 * @property {string | null} [sha]
 * @property {string | null} [failed]
 * @property {[string, number][]} [steps]
 * @property {number} [cpuAvg]
 * @property {number} [cpuPeak]
 * @property {number} [memPeak]
 * @property {number} [eta]
 */
/** @param {HistoryLine} r @returns {boolean} */
const passed = (r) => r.result === "success";
/** @param {HistoryLine} r @returns {boolean} */
const failed = (r) => r.result === "failure" || r.result === "timed_out";
/** @param {HistoryLine} r @returns {boolean} */
const counted = (r) => passed(r) || failed(r);
/** @param {HistoryLine} r @returns {number} */
const wait = (r) => (r.started && r.created ? r.started - r.created : NaN);
/** @param {HistoryLine} r @returns {number} */
const run = (r) => (r.completed && r.started ? r.completed - r.started : NaN);
/** @param {number} x @returns {boolean} */
const good = (x) => Number.isFinite(x) && x >= 0;
/** @param {number} ms @returns {number} */
const startOfDay = (ms) => new Date(ms).setHours(0, 0, 0, 0);

/** @param {HistoryLine[]} records */
function summary(records) {
  const c = records.filter(counted);
  const waits = c
    .map(wait)
    .filter(good)
    .sort((a, b) => a - b);
  return {
    jobs: records.length,
    counted: c.length,
    failed: c.filter(failed).length,
    passRate: c.length ? c.filter(passed).length / c.length : NaN,
    waitP50: quantileSorted(waits, 0.5),
    waitP90: quantileSorted(waits, 0.9),
    runP50: median(c.map(run).filter(good)),
  };
}

/** @param {HistoryLine[]} history @param {number} now @param {number} [days] */
export function buildInsights(history, now, days = 30) {
  const today = startOfDay(now);
  const from = today - (days - 1) * DAY;
  const inRange = history.filter((r) => typeof r.completed === "number" && r.completed >= from && r.completed <= now);

  // ---- One bucket per calendar day
  /** @type {{ day: number, records: HistoryLine[] }[]} */
  const daily = Array.from({ length: days }, (_, i) => {
    const day = new Date(from).setDate(new Date(from).getDate() + i); // calendar days, DST-safe
    return { day, records: [] };
  });
  for (const r of inRange) {
    const i = Math.round((startOfDay(r.completed ?? 0) - from) / DAY);
    daily[Math.min(days - 1, Math.max(0, i))].records.push(r);
  }
  const dailyOut = daily.map(({ day, records }) => ({ day, ...summary(records) }));

  // ---- This half of the window against the half before it
  const half = Math.floor(days / 2);
  const mid = today - (half - 1) * DAY;
  const recent = summary(inRange.filter((r) => (r.completed ?? 0) >= mid));
  const before = summary(inRange.filter((r) => (r.completed ?? 0) < mid));

  // ---- Flaky: the same job on the same commit both failed and passed
  /** @type {Map<string, HistoryLine[]>} */
  const bySha = new Map();
  for (const r of inRange) {
    if (!r.sha || !counted(r)) continue;
    const key = `${r.repo}\n${r.name}\n${r.sha}`;
    const rs0 = bySha.get(key);
    if (rs0) rs0.push(r);
    else bySha.set(key, [r]);
  }
  /** @type {Map<string, { repo: string, name: string, commits: number, flakyCommits: number, lastAt: number, failedSteps: Map<string, number> }>} */
  const flakyBy = new Map();
  for (const [key, rs] of bySha) {
    const [repo, name] = key.split("\n");
    const k = `${repo}\n${name}`;
    const f = flakyBy.get(k) ?? { repo, name, commits: 0, flakyCommits: 0, lastAt: 0, failedSteps: new Map() };
    f.commits++;
    if (rs.some(passed) && rs.some(failed)) {
      f.flakyCommits++;
      f.lastAt = Math.max(f.lastAt, ...rs.map((r) => r.completed ?? 0));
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
  /** @type {Map<string, { repo: string, job: string, step: string, recent: number[], before: number[] }>} */
  const stepBy = new Map();
  for (const r of inRange) {
    if (!passed(r)) continue; // failed jobs cut steps short
    for (const [step, ms] of r.steps ?? []) {
      const key = `${r.repo}\n${r.name}\n${step}`;
      const s = stepBy.get(key) ?? { repo: r.repo, job: r.name, step, recent: [], before: [] };
      ((r.completed ?? 0) >= mid ? s.recent : s.before).push(ms);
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
  /** @type {{ hour: number, jobs: number, waits: number[] }[]} */
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, jobs: 0, waits: [] }));
  for (const r of inRange) {
    if (!r.created) continue;
    const h = hours[new Date(r.created).getHours()];
    h.jobs++;
    if (counted(r) && good(wait(r))) h.waits.push(wait(r));
  }
  const hoursOut = hours.map(({ hour, jobs, waits }) => ({ hour, jobs, waitP50: median(waits) }));

  // ---- What each job costs the runner (only jobs whose pod was sampled)
  /** @type {Map<string, { repo: string, name: string, cpuAvg: number[], cpuPeak: number[], memPeak: number[] }>} */
  const useBy = new Map();
  for (const r of inRange) {
    if (!Number.isFinite(r.cpuAvg)) continue;
    const key = `${r.repo}\n${r.name}`;
    const u = useBy.get(key) ?? { repo: r.repo, name: r.name, cpuAvg: [], cpuPeak: [], memPeak: [] };
    u.cpuAvg.push(r.cpuAvg ?? NaN);
    u.cpuPeak.push(r.cpuPeak ?? NaN);
    u.memPeak.push(r.memPeak ?? NaN);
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
  const misses = inRange
    .filter((r) => Number.isFinite(r.eta) && r.started)
    .map((r) => Math.abs((r.started ?? 0) - (r.eta ?? 0)));
  const etaError = { typical: median(misses), jobs: misses.length };

  return {
    days,
    from,
    total: summary(inRange),
    recent,
    before,
    half,
    etaError,
    daily: dailyOut,
    flaky,
    steps,
    hours: hoursOut,
    usage,
    daysOfData: Number.isFinite(first)
      ? Math.max(1, Math.round((today - startOfDay(Math.max(first, from))) / DAY) + 1)
      : 0,
  };
}
