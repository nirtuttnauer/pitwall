// Giving a repo runners from the dashboard, or taking them away: what replaces running
// runner-setup/add-repo.sh by hand. Shared by the page (desktop app) and the browser server.
// The work itself happens on the target's host (pi-repo.sh, over SSH); this file checks
// requests and lists the GitHub repos that could be added.

/** A GitHub owner or repo name, safe to put in a shell command unquoted. */
const SLUG = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
export const isSlug = (s) => typeof s === "string" && SLUG.test(s) && !s.endsWith(".git");

/** How long one change may take on the host: helm waits up to 3 minutes, then the listener check. */
export const REPO_CHANGE_TIMEOUT_MS = 6 * 60_000;

/**
 * Checks a change against what Pitwall knows: the target is configured and enabled, the names
 * are plain, and the repo has (remove) or hasn't (add) runners on that target.
 * Returns { hosts, label, owner, repo, op } for the caller to run.
 */
export function checkRepoChange(state, config, { op, targetId, owner, repo } = {}) {
  if (op !== "add" && op !== "remove") throw new Error("Unknown change.");
  const conf = config?.targets?.find((t) => t.id === targetId && t.enabled !== false);
  const live = state?.targets?.find((t) => t.id === targetId);
  if (!conf || !live) throw new Error("That target isn't configured.");
  if (conf.source === "github")
    throw new Error(
      `${conf.name} reads its runners from GitHub: add its repos in Settings, and register runners on GitHub.`,
    );
  if (!isSlug(owner) || !isSlug(repo)) throw new Error("That isn't a GitHub repo name.");
  const has = (live.repos ?? []).some(
    (r) => r.owner.toLowerCase() === owner.toLowerCase() && r.name.toLowerCase() === repo.toLowerCase(),
  );
  if (op === "add" && has) throw new Error(`${owner}/${repo} already has runners on ${conf.name}.`);
  if (op === "remove" && !has) throw new Error(`${owner}/${repo} has no runners on ${conf.name}.`);
  return { op, owner, repo, hosts: conf.hosts, label: conf.label };
}

/** The command sent over SSH: the checked names as variables, then the script. */
export function repoCommand(script, { op, owner, repo, label }) {
  if (!isSlug(owner) || !isSlug(repo) || !isSlug(label) || (op !== "add" && op !== "remove"))
    throw new Error("Bad repo change.");
  return `OP=${op} OWNER=${owner} REPO=${repo} LABEL=${label}\n${script}`;
}

const PAGES = 5; // up to 500 repos

/**
 * The repos you administer that could get runners, most recently pushed first. The page
 * leaves out the ones a target serves already, from its live snapshot, so a repo moves
 * between its lists the moment a change shows up. `get` is a GitHub API GET (the poller's).
 */
export async function addableRepos(get, state, targetId) {
  if (!state?.targets?.some((t) => t.id === targetId)) throw new Error("That target isn't configured.");
  const all = [];
  for (let page = 1; page <= PAGES; page++) {
    const batch = await get(
      `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`,
    );
    if (!Array.isArray(batch)) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return (
    all
      // Registering runners needs admin rights on the repo; archived repos can't run workflows.
      .filter((r) => r.permissions?.admin && !r.archived)
      .map((r) => ({
        owner: r.owner.login,
        name: r.name,
        private: !!r.private,
        description: r.description ?? "",
        pushedAt: r.pushed_at ?? null,
      }))
  );
}

/** Splits streamed text into whole lines, keeping the unfinished end for the next chunk. */
export function lineSplitter(onLine) {
  let rest = "";
  return {
    push(chunk) {
      const parts = (rest + chunk).split("\n");
      rest = parts.pop();
      for (const p of parts) if (p.trim()) onLine(p.trim());
    },
    end() {
      if (rest.trim()) onLine(rest.trim());
      rest = "";
    },
  };
}
