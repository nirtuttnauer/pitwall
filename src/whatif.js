// @ts-check
// "What if there were more bays?" Replays the jobs in stored history, in the order they
// arrived and with the time each really took, through a given number of bays.

/**
 * @param {number[]} xs
 * @param {number} q
 * @returns {number}
 */
const quantile = (xs, q) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

/**
 * → { jobs, waitP50, waitP90, memOver } for `bays` bays over the last `days`.
 * memOver: the share of job starts at which the jobs running together had peak memory
 * adding up to more than nodeMem (only jobs with a recorded peak count; NaN without any).
 * It assumes every job would take as long as it did, which flatters crowded bays: jobs
 * sharing an overloaded host run slower.
 * @param {{ created?: number | null, started?: number | null, completed?: number | null, memPeak?: number | null }[]} history
 * @param {number} bays
 * @param {number} now
 * @param {{ days?: number, nodeMem?: number }} [opts]
 * @returns {{ jobs: number, waitP50: number, waitP90: number, memOver: number }}
 */
export function replay(history, bays, now, { days = 30, nodeMem = NaN } = {}) {
  const jobs = history
    .filter(
      (r) =>
        typeof r.created === "number" &&
        typeof r.started === "number" &&
        typeof r.completed === "number" &&
        r.completed > r.started &&
        r.created >= now - days * 864e5,
    )
    .sort((a, b) => (a.created ?? 0) - (b.created ?? 0));
  const free = Array(Math.max(1, bays)).fill(-Infinity); // when each bay is next free
  /** @type {{ end: number, mem?: number }[]} */
  const running = []; // { end, mem } of jobs in progress, for the memory check
  /** @type {number[]} */
  const waits = [];
  let withMem = 0,
    over = 0;
  for (const r of jobs) {
    const bay = free.indexOf(Math.min(...free));
    const start = Math.max(r.created ?? 0, free[bay]);
    const end = start + ((r.completed ?? 0) - (r.started ?? 0));
    free[bay] = end;
    waits.push(start - (r.created ?? 0));
    for (let i = running.length - 1; i >= 0; i--) if (running[i].end <= start) running.splice(i, 1);
    running.push({ end, mem: r.memPeak ?? undefined });
    if (Number.isFinite(r.memPeak)) {
      withMem++;
      const mem = running.reduce(
        (sum, x) => sum + (typeof x.mem === "number" && Number.isFinite(x.mem) ? x.mem : 0),
        0,
      );
      if (mem > nodeMem) over++;
    }
  }
  return {
    jobs: jobs.length,
    waitP50: quantile(waits, 0.5),
    waitP90: quantile(waits, 0.9),
    memOver: withMem && Number.isFinite(nodeMem) ? over / withMem : NaN,
  };
}
