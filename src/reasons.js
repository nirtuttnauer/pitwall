// @ts-check
// Why a job failed, as far as the stored history and the host's health can tell.
// Records are history records (see historyRecord in poller.js); samples are health samples.

import { healthSpans } from "./health.js";

/**
 * A history record (see historyRecord in poller.js), as far as reasons read it.
 * @typedef {Object} HistoryLine
 * @property {number} id
 * @property {string} repo
 * @property {string} name
 * @property {string | null} [result]
 * @property {string | null} [sha]
 * @property {string | null} [branch]
 * @property {string | null} [failed]
 * @property {string} [target]
 * @property {number | null} [started]
 * @property {number | null} [completed]
 */

/**
 * One ("what to fix first") group while it is built.
 * @typedef {Object} FixGroup
 * @property {string} repo
 * @property {string} name
 * @property {string | null} step
 * @property {number} count
 * @property {number} lostMs
 * @property {number} lastAt
 * @property {Record<string, number>} why
 */

export const REASON_LABEL = { starved: "runner starved", flaky: "flaky", broken: "broken" };
/** Load per core above this while a job ran means it was fighting for CPU. */
const STARVED_LOAD = 3;

/**
 * → Map of job id → "starved" | "flaky" | "broken" for failed jobs it can explain.
 *   starved: k3s restarted while it ran, or the host's load per core passed 3
 *   flaky:   the same job on the same commit also passed
 *   broken:  the same job failed at the same step on the commit before, too
 * A failure it can't place is left out, not guessed at.
 * @param {HistoryLine[]} history
 * @param {{ t: number, target: string, restarts?: number, load?: number, under?: boolean }[]} [samples]
 * @returns {Map<number, "starved" | "flaky" | "broken">}
 */
export function failureReasons(history, samples = []) {
  /** @param {HistoryLine} r */
  const failed = (r) => r.result === "failure" || r.result === "timed_out";
  /** @type {Map<string, HistoryLine[]>} */
  const byJob = new Map(); // repo + job name -> its records, oldest first
  for (const r of history) {
    const key = `${r.repo}::${r.name}`;
    const records = byJob.get(key);
    if (records) records.push(r);
    else byJob.set(key, [r]);
  }
  /** @type {Map<number, "starved" | "flaky" | "broken">} */
  const reasons = new Map();
  const during = healthSpans(samples);
  for (const records of byJob.values()) {
    records.sort((a, b) => (a.completed ?? 0) - (b.completed ?? 0));
    const passedOn = new Set(records.filter((r) => r.result === "success" && r.sha).map((r) => r.sha));
    for (const [i, r] of records.entries()) {
      if (!failed(r)) continue;
      const host = r.started && r.completed ? during(r.target ?? "", r.started, r.completed) : null;
      if (host && (host.restarted || host.maxLoad > STARVED_LOAD)) {
        reasons.set(r.id, "starved");
        continue;
      }
      if (r.sha && passedOn.has(r.sha)) {
        reasons.set(r.id, "flaky");
        continue;
      }
      // The run before it on a different commit of the same branch.
      let k = i - 1;
      while (
        k >= 0 &&
        (records[k].branch !== r.branch || records[k].sha === r.sha || records[k].result === "cancelled")
      )
        k--;
      const before = records[k];
      if (before && failed(before) && before.failed && before.failed === r.failed) reasons.set(r.id, "broken");
    }
  }
  return reasons;
}

/**
 * What to fix first: failures grouped by job and failed step over the last `days`, ranked by
 * the bay time they burned. → [{ repo, name, step, count, lostMs, lastAt, reason }]
 * @param {HistoryLine[]} history
 * @param {Map<number, "starved" | "flaky" | "broken">} reasons
 * @param {number} now
 * @param {number} [days]
 * @returns {(Omit<FixGroup, "why"> & { reason: "starved" | "flaky" | "broken" | null })[]}
 */
export function fixFirst(history, reasons, now, days = 30) {
  /** @type {Map<string, FixGroup>} */
  const groups = new Map();
  for (const r of history) {
    if (
      !(r.result === "failure" || r.result === "timed_out") ||
      !r.started ||
      !r.completed ||
      r.completed < now - days * 864e5
    )
      continue;
    const key = `${r.repo}::${r.name}::${r.failed ?? ""}`;
    const g =
      groups.get(key) ??
      groups
        .set(key, { repo: r.repo, name: r.name, step: r.failed ?? null, count: 0, lostMs: 0, lastAt: 0, why: {} })
        .get(key);
    if (!g) continue;
    g.count++;
    g.lostMs += r.completed - r.started;
    g.lastAt = Math.max(g.lastAt, r.completed);
    const why = reasons.get(r.id);
    if (why) g.why[why] = (g.why[why] ?? 0) + 1;
  }
  return [...groups.values()]
    .map(({ why, ...g }) => ({
      ...g,
      reason: /** @type {"starved" | "flaky" | "broken" | null} */ (
        Object.entries(why).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
      ),
    }))
    .sort((a, b) => b.lostMs - a.lostMs);
}
