// @ts-check
// Turns a raw GitHub Actions job log into something readable: one section per step.

/**
 * A step as the poller stores it.
 * @typedef {Object} LogStep
 * @property {string} name
 * @property {string | null} [conclusion]
 * @property {string | null} [at] ISO start
 * @property {number | null} [ms]
 */

/**
 * One line of a section.
 * @typedef {Object} LogLine
 * @property {string} text
 * @property {"error" | "warning" | "group" | "command" | ""} kind
 */

/**
 * One section: a step, a cleanup, or the whole log.
 * @typedef {Object} LogSection
 * @property {string} name
 * @property {string | null} conclusion
 * @property {number | null} ms
 * @property {LogLine[]} lines
 * @property {number} errors
 * @property {number} skipped
 */

const STAMP = /^\uFEFF?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?Z /;
/** Lines kept per step (the last ones: that is where a step says how it ended). */
const PER_STEP = 1500;

/**
 * @param {string} t
 * @returns {LogLine["kind"]}
 */
const classify = (t) =>
  t.startsWith("##[error]")
    ? "error"
    : t.startsWith("##[warning]")
      ? "warning"
      : t.startsWith("##[group]")
        ? "group"
        : t.startsWith("[command]") || t.startsWith("##[command]")
          ? "command"
          : "";

/**
 * Split a log into the job's steps, using each line's timestamp and each step's start time.
 * steps: [{ name, conclusion, at (ISO start), ms }] as the poller stores them.
 * → [{ name, conclusion, ms, lines: [{ text, kind }], errors, skipped }]
 * Lines after the last step ended (GitHub's own cleanup) go in a final "Clean up" section.
 * Without step times there is one section holding everything.
 * @param {unknown} raw
 * @param {LogStep[]} [steps]
 * @returns {LogSection[]}
 */
export function sections(raw, steps = []) {
  // Drop color codes and other control characters (tabs stay).
  const clean = String(raw ?? "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the escape character is what starts a color code
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what this removes
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
  const all = clean.split("\n");
  while (all.length && !all[all.length - 1].trim()) all.pop();

  const timed = steps
    .filter((s) => s.at)
    .map((s) => ({ ...s, start: Date.parse(s.at ?? "") }))
    .sort((a, b) => a.start - b.start);
  /** @type {LogSection[]} */
  const out = timed.length
    ? timed.map((s) => ({
        name: s.name,
        conclusion: s.conclusion ?? null,
        ms: s.ms ?? null,
        lines: [],
        errors: 0,
        skipped: 0,
      }))
    : [{ name: "Log", conclusion: null, ms: null, lines: [], errors: 0, skipped: 0 }];
  const last = timed.at(-1);
  // Step times are whole seconds.
  const end = last && typeof last.ms === "number" && Number.isFinite(last.ms) ? last.start + last.ms + 999 : Infinity;
  /** @type {LogSection | null} */
  let cleanup = null;

  let at = 0; // index of the section the current line belongs to; lines without a time stay with the one before
  for (const line of all) {
    const m = STAMP.exec(line);
    const text = m ? line.slice(m[0].length) : line;
    if (m && timed.length) {
      const time = Date.parse(`${m[1]}.${(m[2] ?? "0").slice(0, 3)}Z`);
      while (at + 1 < timed.length && timed[at + 1].start <= time) at++;
      if (time > end && !cleanup) {
        cleanup = { name: "Clean up", conclusion: null, ms: null, lines: [], errors: 0, skipped: 0 };
        out.push(cleanup);
      }
    }
    if (text.startsWith("##[endgroup]")) continue;
    const kind = classify(text);
    const section = cleanup ?? out[at];
    section.lines.push({
      kind,
      text: text.replace(/^##\[(error|warning|group|command)\]/, "").replace(/^\[command\]/, "$ "),
    });
    if (kind === "error") section.errors++;
  }
  for (const s of out) {
    if (s.lines.length > PER_STEP) {
      s.skipped = s.lines.length - PER_STEP;
      s.lines = s.lines.slice(-PER_STEP);
    }
  }
  return out;
}
