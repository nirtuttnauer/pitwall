// @ts-check
// Team sync: one bundle of the local data, and the merge that `pitwall import` (Rust,
// crates/cli/src/ops.rs) and the browser server's /api/bundle share. Both read the same
// fixture (test/fixtures/import-merge.json), so the two implementations can't drift apart.

import { validateConfig } from "./config.js";
import { KEEP_MS as HEALTH_KEEP_MS } from "./health.js";
import { KEEP_MS as HISTORY_KEEP_MS } from "./history.js";

/**
 * The local data a bundle merges into: what the app has now.
 * @typedef {Object} LocalData
 * @property {import("./history.js").HistoryLine[]} history
 * @property {import("./health.js").HealthEntry[]} health
 * @property {import("./config.js").Config | null} config
 */

/**
 * A parsed Pitwall bundle: what `pitwall export` writes.
 * @typedef {Object} Bundle
 * @property {number} v
 * @property {number} at
 * @property {import("./config.js").Config | null} [config]
 * @property {import("./history.js").HistoryLine[]} history
 * @property {import("./health.js").HealthEntry[]} health
 */

/**
 * The same counts `pitwall import` reports.
 * @typedef {Object} MergeSummary
 * @property {{ added: number, present: number }} history
 * @property {{ added: number, present: number }} health
 * @property {{ written: boolean }} config
 */

/**
 * What a merge gives: the merged records, the config to write (null when it wasn't asked
 * for) and the summary. Nothing has been written anywhere.
 * @typedef {Object} MergeResult
 * @property {import("./history.js").HistoryLine[]} history
 * @property {import("./health.js").HealthEntry[]} health
 * @property {import("./config.js").Config | null} config
 * @property {MergeSummary} summary
 */

/**
 * A target list's problems as one line, like the Rust side's config errors.
 * @param {Record<string, string>} errors
 * @returns {string}
 */
const problems = (errors) =>
  Object.entries(errors)
    .map(([field, why]) => `${field}: ${why}`)
    .join("; ");

/**
 * Check a bundle's config when it has one (the same rule as every other read of it).
 * @param {unknown} value
 */
function checkConfig(value) {
  const { errors } = validateConfig(value);
  if (Object.keys(errors).length) throw new Error(`The export's config isn't valid: ${problems(errors)}`);
}

/**
 * Check a parsed bundle the way `pitwall import` does: version 1, history and health lists of
 * records, and a valid config when it has one. One readable error otherwise.
 * @param {unknown} bundle
 * @returns {Bundle}
 */
function checkedBundle(bundle) {
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle))
    throw new Error("This isn't a Pitwall export: it should be one JSON object.");
  const b = /** @type {Record<string, any>} */ (bundle);
  if (b.v !== 1) {
    if (typeof b.v === "number") throw new Error(`This export is version ${b.v}; this pitwall reads version 1.`);
    throw new Error('This isn\'t a Pitwall export: "v" should be 1.');
  }
  if (!Array.isArray(b.history)) throw new Error('This export is damaged: "history" should be a list.');
  b.history.forEach((/** @type {unknown} */ r, /** @type {number} */ i) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) throw new Error(`History record ${i + 1} isn't an object.`);
    if (!Number.isSafeInteger(/** @type {any} */ (r).id) || /** @type {any} */ (r).id < 0)
      throw new Error(`History record ${i + 1} has no id.`);
  });
  if (!Array.isArray(b.health)) throw new Error('This export is damaged: "health" should be a list.');
  b.health.forEach((/** @type {unknown} */ s, /** @type {number} */ i) => {
    const sample = /** @type {any} */ (s);
    if (!sample || typeof sample !== "object" || typeof sample.target !== "string" || !Number.isFinite(sample.t))
      throw new Error(`Health sample ${i + 1} needs a target and a time (t).`);
  });
  if (b.config !== undefined && b.config !== null) checkConfig(b.config);
  return /** @type {Bundle} */ (b);
}

/**
 * Merge bundle history into the local records by id: a record already here is kept, and the
 * bundle's copy only fills fields it is missing. Returns the records and how many were added
 * or already there.
 * @param {any[]} local
 * @param {any[]} imported
 * @returns {{ history: any[], added: number, present: number }}
 */
function mergeHistory(local, imported) {
  const history = local.map((r) => ({ ...r }));
  /** @type {Map<number, number>} */
  const at = new Map();
  history.forEach((r, i) => {
    at.set(r.id, i);
  });
  let added = 0;
  let present = 0;
  for (const rec of imported) {
    const i = at.get(rec.id);
    if (i === undefined) {
      at.set(rec.id, history.length);
      history.push({ ...rec });
      added += 1;
    } else {
      present += 1;
      for (const [k, v] of Object.entries(rec)) if (!Object.hasOwn(history[i], k)) history[i][k] = v;
    }
  }
  return { history, added, present };
}

/**
 * A health sample's identity: one target at one time.
 * @param {{ target: string, t: number }} s
 * @returns {string}
 */
const healthKey = (s) => `${s.target}\u0000${s.t}`;

/**
 * Merge health samples by (target, t): the local sample is kept when both have one. Returns
 * the samples and how many were added or already there.
 * @param {import("./health.js").HealthEntry[]} local
 * @param {import("./health.js").HealthEntry[]} imported
 * @returns {{ health: import("./health.js").HealthEntry[], added: number, present: number }}
 */
function mergeHealth(local, imported) {
  const health = local.map((s) => ({ ...s }));
  const seen = new Set(health.map(healthKey));
  let added = 0;
  let present = 0;
  for (const s of imported) {
    const key = healthKey(s);
    if (seen.has(key)) {
      present += 1;
    } else {
      seen.add(key);
      health.push({ ...s });
      added += 1;
    }
  }
  return { health, added, present };
}

/**
 * The config a bundle brings, when it is being imported: checked again. Throws when it was
 * asked for but the bundle has none, like `pitwall import --config`.
 * @param {unknown} value
 * @returns {import("./config.js").Config}
 */
function importConfig(value) {
  if (value === undefined || value === null) throw new Error("This export has no config to import.");
  const { config, errors } = validateConfig(value);
  if (Object.keys(errors).length) throw new Error(`The export's config isn't valid: ${problems(errors)}`);
  return config;
}

/**
 * Merge a bundle into local data with `pitwall import`'s rules: history by id (the local
 * record wins, the bundle fills its gaps) and health by (target, t) (the local sample wins),
 * both pruned to their keep windows; the config only with `withConfig`, and then it replaces
 * the local one. It changes nothing: no file is read or written, and the local data is left
 * as it was.
 * @param {LocalData} local
 * @param {unknown} bundle
 * @param {boolean} [withConfig]
 * @param {number} [now]
 * @returns {MergeResult}
 */
export function mergeBundle(local, bundle, withConfig = false, now = Date.now()) {
  const b = checkedBundle(bundle);
  const config = withConfig ? importConfig(b.config) : null;
  const h = mergeHistory(local.history, b.history);
  const s = mergeHealth(local.health, b.health);
  return {
    // The keep windows are the app's own (src/history.js, src/health.js): 90 days, 30 days.
    history: /** @type {import("./history.js").HistoryLine[]} */ (
      h.history.filter((r) => (r.completed ?? r.created ?? 0) >= now - HISTORY_KEEP_MS)
    ),
    health: s.health.filter((x) => x.t >= now - HEALTH_KEEP_MS),
    config,
    summary: {
      history: { added: h.added, present: h.present },
      health: { added: s.added, present: s.present },
      config: { written: config !== null },
    },
  };
}
