// @ts-check
// The machine page's numbers: a target host's health samples (see health.js) folded into
// even time buckets for the graphs, and what went wrong in a span (power, heat, restarts).

const MIN = 60_000;

/**
 * A health sample (see health.js): a time, its readings, the Pi's flags and the restart count.
 * @typedef {{ t: number, restarts?: number, under?: boolean, capped?: boolean, throttled?: boolean, soft?: boolean, [key: string]: unknown }} Sample
 */

/**
 * One graph bucket: the averages and peaks for its window.
 * @typedef {{ t: number, n: number, restarted: boolean, [key: string]: unknown }} Bucket
 */

/** The readings that are averaged and peaked per bucket. */
const FIELDS = [
  "cpu",
  "mem",
  "load",
  "temp",
  "freq",
  "disk",
  "swap",
  "rx",
  "tx",
  "rd",
  "wr",
  "runners",
  "runnerCpu",
  "runnerMem",
];
/** The Raspberry Pi's "now" power flags, counted per bucket. */
const FLAGS = ["under", "capped", "throttled", "soft"];

/**
 * A bucket size that gives a range about 240 points, on a round number of minutes.
 * @param {number} rangeMs
 * @returns {number}
 */
export function stepFor(rangeMs) {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360].map((m) => m * MIN);
  return steps.find((s) => rangeMs / s <= 260) ?? steps[steps.length - 1];
}

/**
 * Samples between from and to, in buckets of `step`: one row per bucket, oldest first,
 * { t (bucket start), n (samples), <field> (average), <field>Max (peak), <flag> (samples with it),
 *   restarted (k3s restarted in it) }. A bucket without samples has n 0 and nulls, so a graph
 * shows the gap instead of drawing a line across a time nobody was watching.
 * @param {Sample[]} samples
 * @param {number} from
 * @param {number} to
 * @param {number} step
 * @returns {Bucket[]}
 */
export function bucketHealth(samples, from, to, step) {
  const start = Math.floor(from / step) * step;
  const count = Math.max(1, Math.ceil((to - start) / step));
  /** @type {Bucket[]} */
  const rows = Array.from({ length: count }, (_, i) => ({ t: start + i * step, n: 0, restarted: false }));
  /** @type {Record<string, number>[]} */
  const sums = rows.map(() => ({}));
  /** @type {number | null} */
  let lastRestarts = null;
  for (const s of [...samples].sort((a, b) => a.t - b.t)) {
    if (s.t < start || s.t >= start + count * step) continue;
    const i = Math.floor((s.t - start) / step),
      row = rows[i],
      sum = sums[i];
    row.n++;
    for (const f of FIELDS) {
      const v = s[f];
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      sum[f] = (sum[f] ?? 0) + v;
      sum[`${f}#`] = (sum[`${f}#`] ?? 0) + 1;
      const max = row[`${f}Max`];
      row[`${f}Max`] = Math.max(typeof max === "number" ? max : -Infinity, v);
    }
    for (const f of FLAGS)
      if (s[f]) {
        const cur = row[f];
        row[f] = (typeof cur === "number" ? cur : 0) + 1;
      }
    // The restart counter only moves when k3s restarted (or resets when the host rebooted).
    if (typeof s.restarts === "number" && Number.isFinite(s.restarts)) {
      if (lastRestarts !== null && s.restarts !== lastRestarts) row.restarted = true;
      lastRestarts = s.restarts;
    }
  }
  rows.forEach((row, i) => {
    for (const f of FIELDS) {
      const k = sums[i][`${f}#`];
      row[f] = k ? sums[i][f] / k : null;
      if (!k) row[`${f}Max`] = null;
    }
    for (const f of FLAGS) row[f] = row[f] ?? 0;
  });
  return rows;
}

/**
 * What the host went through in the samples: minutes with each power flag, k3s restarts,
 * the hottest and busiest moments, and how much of the span was watched at all.
 * @param {Sample[]} samples
 * @returns {{ samples: number, under: number, capped: number, throttled: number, soft: number, restarts: number, hottest: { v: number, t: number } | null, busiest: { v: number, t: number } | null, hasFlags: boolean }}
 */
export function healthSummary(samples) {
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  /** @param {string} f */
  const minutes = (f) => sorted.filter((s) => s[f]).length;
  let restarts = 0;
  /** @type {number | null} */
  let last = null;
  for (const s of sorted) {
    if (typeof s.restarts !== "number" || !Number.isFinite(s.restarts)) continue;
    if (last !== null && s.restarts !== last) restarts++;
    last = s.restarts;
  }
  /** @param {string} f @returns {{ v: number, t: number } | null} */
  const peak = (f) => {
    /** @type {Sample | null} */
    let best = null;
    for (const s of sorted) {
      const v = s[f];
      if (typeof v === "number" && Number.isFinite(v) && (!best || v > Number(best[f]))) best = s;
    }
    if (!best) return null;
    const v = best[f];
    return { v: typeof v === "number" ? v : NaN, t: best.t };
  };
  return {
    samples: sorted.length,
    under: minutes("under"),
    capped: minutes("capped"),
    throttled: minutes("throttled"),
    soft: minutes("soft"),
    restarts,
    hottest: peak("temp"),
    busiest: peak("cpu"),
    hasFlags: sorted.some((s) => typeof s.under === "boolean"),
  };
}
