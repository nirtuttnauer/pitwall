// @ts-check
// Jobs grouped by the change that triggered them: a pull request, or a branch that was
// pushed to without one. Shared by the Pull requests screen, the menu bar, notifications
// and the desk display (src/display.js).

/**
 * How a run reads: anything still moving wins, then failure, then success.
 * @typedef {"running" | "queued" | "failure" | "success" | "cancelled"} RunKind
 */

/**
 * A job as grouping reads it: the poller's fields a change key and a run need.
 * @typedef {Object} ChangeJob
 * @property {string} repo
 * @property {string} repoFull
 * @property {string} [branch]
 * @property {number | null} [pr]
 * @property {number} runId
 * @property {string} [title]
 * @property {string} createdAt
 * @property {string} kind
 */

/**
 * One workflow run: the jobs a single push started.
 * @typedef {Object} Run
 * @property {number} id
 * @property {string} title
 * @property {number} at
 * @property {ChangeJob[]} jobs
 * @property {RunKind} kind
 */

/**
 * A change: one pull request, or one branch without one.
 * @typedef {Object} Change
 * @property {string} key
 * @property {string} repo
 * @property {string} repoFull
 * @property {string} branch
 * @property {number | null} pr
 * @property {Run[]} runs
 */

/**
 * A run's overall state: anything still moving wins, then failure, then success.
 * @param {ChangeJob[]} jobs
 * @returns {RunKind}
 */
export function rollup(jobs) {
  /** @param {string} k @returns {boolean} */
  const has = (k) => jobs.some((j) => j.kind === k);
  if (has("running")) return "running";
  if (has("queued")) return "queued";
  if (has("failure")) return "failure";
  return has("success") ? "success" : "cancelled";
}

/** @param {{ repoFull: string, pr?: number | null, branch?: string }} j @returns {string} */
export const changeKey = (j) => `${j.repoFull}#${j.pr ?? `branch:${j.branch ?? ""}`}`;

/**
 * Newest change first; within a change, newest run first.
 * @param {ChangeJob[]} jobs
 * @returns {Change[]}
 */
export function groupChanges(jobs) {
  /** @type {Map<string, Change>} */
  const changes = new Map();
  /** @type {Map<string, Run>} */
  const runs = new Map(); // by change and run id
  for (const j of jobs) {
    const key = changeKey(j);
    let c = changes.get(key);
    if (!c) {
      c = { key, repo: j.repo, repoFull: j.repoFull, branch: j.branch ?? "", pr: j.pr ?? null, runs: [] };
      changes.set(key, c);
    }
    const runKey = `${key}/${j.runId}`;
    let run = runs.get(runKey);
    if (!run) {
      run = { id: j.runId, title: j.title ?? "", at: Date.parse(j.createdAt), jobs: [], kind: "cancelled" };
      runs.set(runKey, run);
      c.runs.push(run);
    }
    run.jobs.push(j);
    run.at = Math.min(run.at, Date.parse(j.createdAt));
  }
  for (const c of changes.values()) {
    for (const r of c.runs) r.kind = rollup(r.jobs);
    c.runs.sort((a, b) => b.at - a.at);
  }
  return [...changes.values()].sort((a, b) => b.runs[0].at - a.runs[0].at);
}

/** @param {Change} c @returns {string} */
export const changeName = (c) => (c.pr ? `#${c.pr}` : c.branch);
