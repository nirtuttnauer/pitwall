// The stored history of finished jobs: one JSON object per line (see historyRecord in
// poller.js), kept for 90 days.

export const KEEP_MS = 90 * 864e5;

/** Parse a JSONL file, skipping blank or damaged lines. */
export function parseLines(text) {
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

export const toLines = (records) => records.map((r) => JSON.stringify(r));

/** Drop records older than the keep window and duplicate ids (latest wins). */
export function prune(records, now) {
  const byId = new Map();
  for (const r of records) if ((r.completed ?? r.created ?? 0) >= now - KEEP_MS) byId.set(r.id, r);
  return [...byId.values()];
}
