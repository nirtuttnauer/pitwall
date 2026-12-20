// What a GitHub target found in each of its repos, and the fix in plain words when it found
// nothing. Pure, so the poller and the settings screen share it and the tests can read it.

/**
 * @typedef {Object} ListedRunner
 * @property {{ name: string }[]} [labels]
 */

/**
 * The outcome of listing one repo's runners. `error` is what the request threw (null when it
 * answered); `runners` the runners it listed; `label` the target's runs-on label.
 * Returns { status, runners, labels } where status is one of:
 *   "ok"                  at least one runner with the label
 *   "no-matching-runners" GitHub answered, but none of its runners has the label
 *   "no-admin"            403: the token can't list runners there (not an admin, or no repo scope)
 *   "not-found"           404: no such repo, or not one the token can see
 *   "bad-token"           401: GitHub turned the token down
 *   "unreachable"         anything else (a time-out, a 5xx)
 * @param {{ error?: unknown, runners?: ListedRunner[], label?: string }} found
 * @returns {{ status: "ok" | "no-matching-runners" | "no-admin" | "not-found" | "bad-token" | "unreachable", runners: number, labels: string[] }}
 */
export function repoAccess({ error = null, runners = [], label }) {
  if (error) {
    const text = String(/** @type {{ message?: unknown }} */ (error)?.message ?? error);
    const status = /GitHub 403\b/.test(text)
      ? "no-admin"
      : /GitHub 404\b/.test(text)
        ? "not-found"
        : /GitHub 401\b/.test(text)
          ? "bad-token"
          : "unreachable";
    return { status, runners: 0, labels: [] };
  }
  const matching = runners.filter((r) => (r.labels ?? []).some((l) => l.name === label)).length;
  // The labels the listed runners do have, to show next to the one that matched none.
  const labels = [...new Set(runners.flatMap((r) => (r.labels ?? []).map((l) => l.name)))].sort();
  return { status: matching ? "ok" : "no-matching-runners", runners: matching, labels };
}

/**
 * The fix for one repo's outcome: { title, fix, command? }, or null when there is nothing to fix.
 * `access` is { repo, status, labels? }; `label` the target's runs-on label.
 * @param {{ repo?: string, status?: string, labels?: string[] } | null | undefined} access
 * @param {string} [label]
 * @returns {{ title: string, fix: string, command?: string } | null}
 */
export function fixFor(access, label = "") {
  const repo = access?.repo ?? "";
  switch (access?.status) {
    case "no-admin":
      return {
        title: "Can't list its runners",
        fix: "GitHub lists a repo's runners only to its admins, and only with the repo scope. If you're an admin, add the scope; if not, set Bays to how many runners you have and the bays will follow its running jobs.",
        command: "gh auth refresh -s repo",
      };
    case "not-found":
      return {
        title: "Repo not found",
        fix: "Check the owner/name, and that the account gh is signed in to can see it.",
        command: repo ? `gh repo view ${repo}` : "gh auth status",
      };
    case "bad-token":
      return {
        title: "GitHub turned the token down",
        fix: "Sign gh in again, then Pitwall picks up the new token on its next poll.",
        command: "gh auth login",
      };
    case "no-matching-runners": {
      const labels = (access.labels ?? []).filter((l) => l !== label);
      return {
        title: `No runner with the label ${label}`,
        fix: labels.length
          ? `Its runners have ${labels.join(", ")}. Change the runner label to the one your workflows use in runs-on.`
          : "GitHub lists no runners for it. Org-level runners aren't listed per repo: set Bays to how many you have.",
      };
    }
    case "unreachable":
      return { title: "GitHub didn't answer for it", fix: "Pitwall asks again on the next poll." };
    default:
      return null;
  }
}
