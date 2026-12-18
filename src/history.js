// @ts-check
// The stored history of finished jobs: one JSON object per line (see historyRecord in
// poller.js), kept for 90 days.

export const KEEP_MS = 90 * 864e5;

/**
 * A stored history record: at least an id and repo, plus whatever historyRecord wrote.
 * @typedef {Object} HistoryLine
 * @property {number} id
 * @property {string} repo
 * @property {number} [created]
 * @property {number} [completed]
 */

/**
 * Parse a JSONL file, skipping blank or damaged lines.
 * @param {unknown} text
 * @returns {HistoryLine[]}
 */
export function parseLines(text) {
  /** @type {HistoryLine[]} */
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && Number.isSafeInteger(r.id) && typeof r.repo === "string") out.push(r);
    } catch {}
  }
  return out;
}

/**
 * @param {HistoryLine[]} records
 * @returns {string[]}
 */
export const toLines = (records) => records.map((r) => JSON.stringify(r));

/**
 * Drop records older than the keep window and duplicate ids (latest wins).
 * @param {HistoryLine[]} records
 * @param {number} now
 * @returns {HistoryLine[]}
 */
export function prune(records, now) {
  /** @type {Map<number, HistoryLine>} */
  const byId = new Map();
  for (const r of records) if ((r.completed ?? r.created ?? 0) >= now - KEEP_MS) byId.set(r.id, r);
  return [...byId.values()];
}

/**
 * A finished job as kept in history: small, flat, times in ms.
 * usage is the runner pod's sampled CPU (millicores) and memory (bytes), when it was seen running.
 * seen: { eta, baysBusy } — the start time first predicted for it, and how many bays were busy when it started.
 * @param {string} repo
 * @param {any} j
 * @param {any} usage
 * @param {{ eta?: number, baysBusy?: number }} [seen]
 * @returns {Record<string, unknown>}
 */
export function historyRecord(repo, j, usage, seen = {}) {
  /** @param {string | null | undefined} s @returns {number | null} */
  const t = (s) => (s ? Date.parse(s) : null);
  /** @type {{ name: string, ms?: number | null, conclusion?: string | null }[]} */
  const steps = j.steps;
  return {
    id: j.id,
    repo,
    name: j.name,
    branch: j.branch,
    sha: j.sha ?? null,
    target: j.targetId,
    attempt: j.attempt ?? 1,
    result: j.conclusion,
    failed: steps.find((s) => s.conclusion === "failure")?.name ?? null,
    // A re-run keeps the first attempt's creation time; its own wait starts when it was re-queued,
    // which GitHub doesn't report, so it is counted from its start (a wait of zero, not a negative one).
    created:
      t(j.startedAt) !== null && /** @type {number} */ (t(j.startedAt)) < /** @type {number} */ (t(j.createdAt))
        ? t(j.startedAt)
        : t(j.createdAt),
    started: t(j.startedAt),
    completed: t(j.completedAt),
    steps: steps.filter((s) => /** @type {number} */ (s.ms) > 0).map((s) => [s.name, s.ms]),
    // Who ran it (authors.js), so per-author numbers (failure rate, compute, loops) work over time.
    ...(j.author ? { author: { kind: j.author.kind, name: j.author.name, login: j.author.login } } : {}),
    ...(Number.isFinite(seen.eta) ? { eta: Math.round(/** @type {number} */ (seen.eta)) } : {}),
    ...(Number.isFinite(seen.baysBusy) ? { baysBusy: seen.baysBusy } : {}),
    ...(usage
      ? {
          cpuAvg: Math.round(usage.cpuSum / usage.n),
          cpuPeak: Math.round(usage.cpuPeak),
          memPeak: Math.round(usage.memPeak),
        }
      : {}),
  };
}
