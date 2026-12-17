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
