// @ts-check
// How the browser version sends the poller's state to the page. The page asks every couple of
// seconds, and nearly all of an answer is the job list, which changes at most once per GitHub
// pass. So each answer names its job list with a tag; the page asks with the tag it holds
// (/api/state?jobs=<tag>) and the list is left out while that is still the current one.
// Asked without a tag, /api/state is whole, as it always was.

/**
 * @typedef {Record<string, unknown> & { now: number, jobs?: Record<string, unknown>, jobsTag?: string }} StateAnswer
 */

/**
 * The server's half: makes the answer for a page that holds the job list `held`.
 * The poller replaces state.jobs when it changes, so a list is hashed once, however often it is asked for.
 * @param {(text: string) => string} hash
 * @returns {(state: { jobs: Record<string, unknown> }, now: number, held: string | null) => StateAnswer}
 */
export function stateAnswers(hash) {
  /** @type {WeakMap<object, string>} */
  const tags = new WeakMap();
  return (state, now, held) => {
    const { jobs, ...rest } = state;
    let jobsTag = tags.get(jobs);
    if (jobsTag === undefined) {
      jobsTag = hash(JSON.stringify(jobs));
      tags.set(jobs, jobsTag);
    }
    return { ...rest, now, jobsTag, ...(held === jobsTag ? {} : { jobs }) };
  };
}

/**
 * The page's half: asks for the state and puts back a job list that was left out. When nothing
 * but the clock moved, the parts of the last answer are handed back as they were, so
 * sameState() can tell that there is nothing to draw.
 * @param {(query: string) => Promise<StateAnswer>} ask gets "" or "?jobs=<tag>"
 * @returns {() => Promise<StateAnswer>}
 */
export function stateReader(ask) {
  /** @type {StateAnswer | null} */
  let last = null;
  let lastRest = "";
  return async () => {
    const held = last?.jobsTag;
    const answer = await ask(held ? `?jobs=${encodeURIComponent(held)}` : "");
    const { jobs, now, ...rest } = answer;
    const text = JSON.stringify(rest);
    if (last && !jobs && text === lastRest) return { ...last, now };
    // An answer without the list is only ever for the tag that was sent.
    last = { ...rest, now, jobs: jobs ?? last?.jobs ?? {} };
    lastRest = text;
    return { ...last };
  };
}

/**
 * Whether two states share every part but the clock.
 * @param {object | null} a
 * @param {object} b
 * @returns {boolean}
 */
export function sameState(a, b) {
  if (!a) return false;
  const x = /** @type {Record<string, unknown>} */ (a);
  const y = /** @type {Record<string, unknown>} */ (b);
  const keys = Object.keys(y);
  return keys.length === Object.keys(x).length && keys.every((k) => k === "now" || x[k] === y[k]);
}
