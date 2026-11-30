// Shared data layer for Pi CI, used by both the Node server and the Tauri app.
//
// The caller supplies the two things that differ between them:
//   piSnapshot() -> { host, stdout }   kubectl JSON from the Pi (throws with a readable message)
//   ghToken()    -> string             a GitHub token (from `gh auth token`)

/** "Run actions/checkout@3d3c…" -> "actions/checkout" */
const stepName = (name) => name.replace(/^Run (\S+?)@[0-9a-f]{7,}$/, "$1").replace(/^Run (\S+?)@v[\d.]+$/, "$1");

export const DEFAULTS = { label: "pi-k3s", slots: 3, runsPerRepo: 30, piEveryMs: 15_000, ghEveryMs: 15_000 };

export function createPoller({ piSnapshot, ghToken, fetch = globalThis.fetch, headers = {}, onRepos, repos = [], ...opts }) {
  const cfg = { ...DEFAULTS, ...opts };
  const state = {
    pi: { host: null, ok: false, error: "Not checked yet", checkedAt: null, pods: [], slots: cfg.slots },
    github: { ok: false, error: "Not checked yet", checkedAt: null, rateRemaining: null },
    repos, // [{ owner, name, url }]
    jobs: {}, // "owner/name" -> [job]
    label: cfg.label,
  };

  // ---------- The Pi ----------

  async function pollPi() {
    try {
      const { host, stdout } = await piSnapshot();
      const data = JSON.parse(stdout);
      const repoOf = (s) => {
        const [owner, name] = new URL(s.spec.githubConfigUrl).pathname.split("/").filter(Boolean);
        return { owner, name, url: s.spec.githubConfigUrl };
      };
      const repos = data.ars.items.map(repoOf).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
      const nsToRepo = Object.fromEntries(data.ars.items.map((s) => [s.metadata.namespace, repoOf(s).name]));
      const pods = data.pods.items
        .filter((p) => nsToRepo[p.metadata.namespace])
        .map((p) => ({
          name: p.metadata.name,
          repo: nsToRepo[p.metadata.namespace],
          phase: p.status.phase,
          startedAt: p.status.startTime || p.metadata.creationTimestamp,
          ready: (p.status.containerStatuses || []).every((c) => c.ready),
        }));
      state.pi = { host, ok: true, error: null, checkedAt: Date.now(), pods, slots: cfg.slots, vitals: data.vitals ?? null };
      if (JSON.stringify(repos) !== JSON.stringify(state.repos)) {
        state.repos = repos;
        onRepos?.(repos);
      }
    } catch (e) {
      state.pi = { ...state.pi, ok: false, error: String(e?.message ?? e), checkedAt: Date.now() };
    }
  }

  // ---------- GitHub ----------

  let token = null;
  const etags = new Map(); // url -> { etag, body }
  const jobCache = new Map(); // runId -> { done, jobs }

  async function gh(path) {
    if (!token) token = (await ghToken()).trim();
    const url = `https://api.github.com${path}`;
    const cached = etags.get(url);
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...headers,
        ...(cached ? { "If-None-Match": cached.etag } : {}),
      },
      cache: "no-store",
    });
    const remaining = res.headers.get("x-ratelimit-remaining");
    if (remaining) state.github.rateRemaining = Number(remaining);
    if (res.status === 304 && cached) return cached.body; // conditional hits don't spend rate limit
    if (res.status === 401) token = null;
    if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}`);
    const body = await res.json();
    const etag = res.headers.get("etag");
    if (etag) etags.set(url, { etag, body });
    return body;
  }

  async function limit(items, n, fn) {
    const out = [];
    let i = 0;
    await Promise.all(
      Array.from({ length: n }, async () => {
        while (i < items.length) {
          const idx = i++;
          out[idx] = await fn(items[idx]);
        }
      }),
    );
    return out;
  }

  async function repoJobs({ owner, name }) {
    const { workflow_runs: runs } = await gh(`/repos/${owner}/${name}/actions/runs?per_page=${cfg.runsPerRepo}`);
    const perRun = await limit(runs, 4, async (r) => {
      const hit = jobCache.get(r.id);
      if (hit && hit.done) return hit.jobs;
      const { jobs } = await gh(`/repos/${owner}/${name}/actions/runs/${r.id}/jobs?per_page=100`);
      const mine = jobs
        .filter((j) => (j.labels || []).includes(cfg.label))
        .map((j) => ({
          id: j.id,
          runId: r.id,
          name: j.name,
          workflow: r.name,
          title: r.display_title,
          branch: r.head_branch,
          event: r.event,
          actor: r.actor?.login,
          status: j.status,
          conclusion: j.conclusion,
          createdAt: j.created_at || r.created_at,
          startedAt: j.status === "queued" || j.status === "waiting" ? null : j.started_at,
          completedAt: j.completed_at,
          runner: j.runner_name || null,
          url: j.html_url,
          // Cleanup steps ("Post …", "Complete job") would only pad the count.
          steps: (j.steps || [])
            .filter((s) => !/^(Post |Complete job)/.test(s.name))
            .map((s) => ({ name: stepName(s.name), status: s.status, conclusion: s.conclusion })),
        }));
      jobCache.set(r.id, { done: r.status === "completed", jobs: mine });
      return mine;
    });
    return perRun.flat().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  async function pollGitHub() {
    if (!state.repos.length) return;
    try {
      const results = await limit(state.repos, 3, async (r) => [`${r.owner}/${r.name}`, await repoJobs(r)]);
      state.jobs = Object.fromEntries(results);
      state.github = { ...state.github, ok: true, error: null, checkedAt: Date.now() };
    } catch (e) {
      state.github = { ...state.github, ok: false, error: String(e?.message ?? e), checkedAt: Date.now() };
    }
  }

  // ---------- Loop ----------

  function every(ms, fn) {
    const tick = async () => {
      try { await fn(); } finally { setTimeout(tick, ms); }
    };
    tick();
  }

  return {
    state,
    start() {
      every(cfg.piEveryMs, pollPi);
      setTimeout(() => every(cfg.ghEveryMs, pollGitHub), 1500);
    },
  };
}
