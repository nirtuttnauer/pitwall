// The machine page's numbers: a target host's health samples (see health.js) folded into
// even time buckets for the graphs, and what went wrong in a span (power, heat, restarts).

const MIN = 60_000;

/** The readings that are averaged and peaked per bucket. */
export const FIELDS = [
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
export const FLAGS = ["under", "capped", "throttled", "soft"];

/** A bucket size that gives a range about 240 points, on a round number of minutes. */
export function stepFor(rangeMs) {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360].map((m) => m * MIN);
  return steps.find((s) => rangeMs / s <= 260) ?? steps[steps.length - 1];
}

/**
 * Samples between from and to, in buckets of `step`: one row per bucket, oldest first,
 * { t (bucket start), n (samples), <field> (average), <field>Max (peak), <flag> (samples with it),
 *   restarted (k3s restarted in it) }. A bucket without samples has n 0 and nulls, so a graph
 * shows the gap instead of drawing a line across a time nobody was watching.
 */
export function bucketHealth(samples, from, to, step) {
  const start = Math.floor(from / step) * step;
  const count = Math.max(1, Math.ceil((to - start) / step));
  const rows = Array.from({ length: count }, (_, i) => ({ t: start + i * step, n: 0, restarted: false }));
  const sums = rows.map(() => ({}));
  let lastRestarts = null;
  for (const s of [...samples].sort((a, b) => a.t - b.t)) {
    if (s.t < start || s.t >= start + count * step) continue;
    const i = Math.floor((s.t - start) / step),
      row = rows[i],
      sum = sums[i];
    row.n++;
    for (const f of FIELDS) {
      const v = s[f];
      if (!Number.isFinite(v)) continue;
      sum[f] = (sum[f] ?? 0) + v;
      sum[`${f}#`] = (sum[`${f}#`] ?? 0) + 1;
      row[`${f}Max`] = Math.max(row[`${f}Max`] ?? -Infinity, v);
    }
    for (const f of FLAGS) if (s[f]) row[f] = (row[f] ?? 0) + 1;
    // The restart counter only moves when k3s restarted (or resets when the host rebooted).
    if (Number.isFinite(s.restarts)) {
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
 */
export function healthSummary(samples) {
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const minutes = (f) => sorted.filter((s) => s[f]).length;
  let restarts = 0;
  let last = null;
  for (const s of sorted) {
    if (!Number.isFinite(s.restarts)) continue;
    if (last !== null && s.restarts !== last) restarts++;
    last = s.restarts;
  }
  const peak = (f) => {
    let best = null;
    for (const s of sorted) if (Number.isFinite(s[f]) && (!best || s[f] > best[f])) best = s;
    return best ? { v: best[f], t: best.t } : null;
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
