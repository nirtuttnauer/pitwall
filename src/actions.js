// @ts-check
// What Pitwall can do to a job besides watch it. Shared by the app (which calls GitHub
// itself) and the browser server (which runs these for its page).

/**
 * The little of the poller state an action needs. The page types its repos loosely, so
 * checkAction narrows each one itself.
 * @typedef {Object} ActionState
 * @property {unknown[]} repos
 */

/**
 * @typedef {Object} ActionRequest
 * @property {string} action
 * @property {string} repo
 * @property {number} id
 */

/**
 * What runAction calls: the poller's state, its GitHub write, and its refresh.
 * @typedef {Object} ActionPoller
 * @property {ActionState} state
 * @property {(method: string, path: string) => Promise<unknown>} request
 * @property {() => void} refresh
 */

/** @type {Record<string, (repo: string, id: number) => string>} */
const PATHS = {
  rerunJob: (repo, id) => `/repos/${repo}/actions/jobs/${id}/rerun`,
  rerunFailed: (repo, id) => `/repos/${repo}/actions/runs/${id}/rerun-failed-jobs`,
  cancelRun: (repo, id) => `/repos/${repo}/actions/runs/${id}/cancel`,
};
export const ACTIONS = Object.keys(PATHS);

/**
 * Throws unless the action is known, the repo is one a target serves, and the id is a plain number.
 * @param {ActionState} state
 * @param {ActionRequest} req
 * @returns {string}
 */
export function checkAction(state, { action, repo, id }) {
  if (!Object.hasOwn(PATHS, action)) throw new Error("Unknown action.");
  const serves = state.repos.some(
    (r) => typeof r === "object" && r !== null && "owner" in r && "name" in r && `${r.owner}/${r.name}` === repo,
  );
  if (!serves) throw new Error("That repo isn't served by any target.");
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Bad job or run id.");
  return PATHS[action](repo, id);
}

/**
 * Run an action, then refresh GitHub so the result shows up quickly.
 * @param {ActionPoller} poller
 * @param {ActionRequest} req
 * @returns {Promise<void>}
 */
export async function runAction(poller, req) {
  const path = checkAction(poller.state, req);
  await poller.request("POST", path);
  // GitHub needs a moment to reflect it. In Node the timer has unref (it must not hold the
  // process open); in the page setTimeout returns a number, where the optional call is a no-op.
  const timer = /** @type {{ unref?: () => void }} */ (
    /** @type {unknown} */ (setTimeout(() => poller.refresh(), 1500))
  );
  timer.unref?.();
}
