// What Pitwall can do to a job besides watch it. Shared by the app (which calls GitHub
// itself) and the browser server (which runs these for its page).

const PATHS = {
  rerunJob: (repo, id) => `/repos/${repo}/actions/jobs/${id}/rerun`,
  rerunFailed: (repo, id) => `/repos/${repo}/actions/runs/${id}/rerun-failed-jobs`,
  cancelRun: (repo, id) => `/repos/${repo}/actions/runs/${id}/cancel`,
};
export const ACTIONS = Object.keys(PATHS);

/** Throws unless the action is known, the repo is one a target serves, and the id is a plain number. */
export function checkAction(state, { action, repo, id }) {
  if (!Object.hasOwn(PATHS, action)) throw new Error("Unknown action.");
  if (!state.repos.some((r) => `${r.owner}/${r.name}` === repo))
    throw new Error("That repo isn't served by any target.");
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Bad job or run id.");
  return PATHS[action](repo, id);
}

/** Run an action, then refresh GitHub so the result shows up quickly. */
export async function runAction(poller, req) {
  const path = checkAction(poller.state, req);
  await poller.request("POST", path);
  setTimeout(() => poller.refresh(), 1500).unref?.(); // GitHub needs a moment to reflect it
}
