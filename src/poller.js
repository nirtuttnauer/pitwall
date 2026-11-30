// Shared data layer for Pitwall, used by both the Node server and the Tauri app.
//
// The caller supplies what differs between them:
//   piSnapshot(hosts) -> { host, stdout }  a target's cluster snapshot (throws with a readable message)
//   ghToken()         -> string            a GitHub token (from `gh auth token`)
//   getConfig()       -> { targets }       the targets to watch (see config.js)

/** "Run actions/checkout@3d3c…" -> "actions/checkout" */
const stepName = (name) => name.replace(/^Run (\S+?)@[0-9a-f]{7,}$/, "$1").replace(/^Run (\S+?)@v[\d.]+$/, "$1");

/** Kubernetes quantities -> millicores / bytes */
export function cpuM(q) {
  if (q == null) return NaN;
  const s = String(q), n = parseFloat(s);
  if (s.endsWith("n")) return n / 1e6;
  if (s.endsWith("u")) return n / 1e3;
  if (s.endsWith("m")) return n;
  return n * 1000;
}
export function bytes(q) {
  if (q == null) return NaN;
  const m = String(q).match(/^([\d.]+)([KMGTE]i?|[kmgte])?$/);
  if (!m) return NaN;
  const pow = { K: 1, M: 2, G: 3, T: 4, E: 5, k: 1, m: 2, g: 3, t: 4, e: 5 };
  const unit = m[2] ?? "";
  return parseFloat(m[1]) * (unit ? (unit.endsWith("i") ? 1024 : 1000) ** pow[unit[0]] : 1);
}

export const DEFAULTS = { runsPerRepo: 30, piEveryMs: 15_000, ghEveryMs: 15_000 };

export function createPoller({ piSnapshot, ghToken, getConfig, fetch = globalThis.fetch, headers = {}, repoCache = {}, onRepos, ...opts }) {
  const cfg = { ...DEFAULTS, ...opts };
  const state = {
    targets: [], // one entry per enabled target, in config order
    github: { ok: false, error: "Not checked yet", checkedAt: null, rateRemaining: null },
    repos: [], // union across targets: { owner, name, url, targetIds }
    jobs: {}, // "owner/name" -> [job]
  };
  const cache = { ...repoCache }; // targetId -> repos, so GitHub can start before the first SSH returns

  // ---------- Targets ----------

  function blankTarget(t) {
    return {
      id: t.id, name: t.name, label: t.label, hosts: t.hosts, slotsPerNode: t.slotsPerNode,
      ok: false, error: null, checkedAt: null, host: null,
      nodes: [], pods: [], vitals: null, runnerCpuM: NaN, repos: cache[t.id] ?? [],
    };
  }

  function syncTargets() {
    const enabled = (getConfig()?.targets ?? []).filter((t) => t.enabled !== false);
    state.targets = enabled.map((t) => {
      const prev = state.targets.find((p) => p.id === t.id);
      const same = prev && prev.hosts.join() === t.hosts.join();
      return same ? { ...prev, name: t.name, label: t.label, slotsPerNode: t.slotsPerNode } : blankTarget(t);
    });
  }

  function parse(t, host, data) {
    const repoOf = (s) => {
      const [owner, name] = new URL(s.spec.githubConfigUrl).pathname.split("/").filter(Boolean);
      return { owner, name, url: s.spec.githubConfigUrl };
    };
    const repos = data.ars.items.map(repoOf).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    const nsToRepo = Object.fromEntries(data.ars.items.map((s) => [s.metadata.namespace, repoOf(s).name]));
    // What one runner pod reserves: pod-level resources, else the sum of its containers.
    const runnerCpuM = Math.max(
      0,
      ...data.ars.items.map((s) => {
        const spec = s.spec.template?.spec ?? {};
        const pod = cpuM(spec.resources?.requests?.cpu);
        return Number.isFinite(pod) ? pod : (spec.containers ?? []).reduce((sum, c) => sum + (cpuM(c.resources?.requests?.cpu) || 0), 0);
      }),
    );
    const usage = Object.fromEntries((data.nodeMetrics?.items ?? []).map((m) => [m.metadata.name, { cpuM: cpuM(m.usage.cpu), mem: bytes(m.usage.memory) }]));
    const nodes = data.nodes.items
      .map((n) => ({
        name: n.metadata.name,
        cpuM: cpuM(n.status.allocatable.cpu),
        mem: bytes(n.status.allocatable.memory),
        ready: (n.status.conditions ?? []).some((c) => c.type === "Ready" && c.status === "True"),
        control: Object.keys(n.metadata.labels ?? {}).some((l) => /node-role\.kubernetes\.io\/(control-plane|master)/.test(l)),
        arch: n.metadata.labels?.["kubernetes.io/arch"],
        schedulable: !n.spec.unschedulable,
        usage: usage[n.metadata.name] ?? null,
      }))
      .sort((a, b) => b.control - a.control || a.name.localeCompare(b.name));
    const pods = data.pods.items
      .filter((p) => nsToRepo[p.metadata.namespace])
      .map((p) => ({
        name: p.metadata.name,
        repo: nsToRepo[p.metadata.namespace],
        phase: p.status.phase,
        node: p.spec.nodeName || null,
        startedAt: p.status.startTime || p.metadata.creationTimestamp,
      }));
    Object.assign(t, { ok: true, error: null, checkedAt: Date.now(), host, nodes, pods, vitals: data.vitals ?? null, runnerCpuM, repos });
    if (JSON.stringify(cache[t.id]) !== JSON.stringify(repos)) {
      cache[t.id] = repos;
      onRepos?.(cache);
    }
  }

  async function pollTargets() {
    syncTargets();
    await Promise.all(
      state.targets.map(async (t) => {
        try {
          const { host, stdout } = await piSnapshot(t.hosts);
          parse(t, host, JSON.parse(stdout));
        } catch (e) {
          Object.assign(t, { ok: false, error: String(e?.message ?? e), checkedAt: Date.now() });
        }
      }),
    );
    // Union of repos, remembering which targets serve each.
    const byKey = new Map();
    for (const t of state.targets) {
      for (const r of t.repos) {
        const key = `${r.owner}/${r.name}`;
        const entry = byKey.get(key) ?? { ...r, targetIds: [] };
        entry.targetIds.push(t.id);
        byKey.set(key, entry);
      }
    }
    state.repos = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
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

  /** Every job of the repo's recent runs, with its labels; filtered by target label later. */
  async function repoJobs({ owner, name }) {
    const { workflow_runs: runs } = await gh(`/repos/${owner}/${name}/actions/runs?per_page=${cfg.runsPerRepo}`);
    const perRun = await limit(runs, 4, async (r) => {
      const hit = jobCache.get(r.id);
      if (hit && hit.done) return hit.jobs;
      const { jobs } = await gh(`/repos/${owner}/${name}/actions/runs/${r.id}/jobs?per_page=100`);
      const mapped = jobs.map((j) => ({
        id: j.id,
        runId: r.id,
        name: j.name,
        workflow: r.name,
        title: r.display_title,
        branch: r.head_branch,
        event: r.event,
        actor: r.actor?.login,
        labels: j.labels || [],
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
      jobCache.set(r.id, { done: r.status === "completed", jobs: mapped });
      return mapped;
    });
    return perRun.flat().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  async function pollGitHub() {
    if (!state.repos.length) {
      state.jobs = {}; // no targets left: drop their old jobs
      return;
    }
    try {
      const results = await limit(state.repos, 3, async (r) => {
        const labelToTarget = new Map(state.targets.filter((t) => r.targetIds.includes(t.id)).map((t) => [t.label, t.id]));
        const jobs = (await repoJobs(r))
          .map((j) => {
            const label = j.labels.find((l) => labelToTarget.has(l));
            return label ? { ...j, label, targetId: labelToTarget.get(label) } : null;
          })
          .filter(Boolean);
        return [`${r.owner}/${r.name}`, jobs];
      });
      state.jobs = Object.fromEntries(results);
      state.github = { ...state.github, ok: true, error: null, checkedAt: Date.now() };
    } catch (e) {
      state.github = { ...state.github, ok: false, error: String(e?.message ?? e), checkedAt: Date.now() };
    }
  }

  // ---------- Loop ----------

  const timers = {};
  function every(key, ms, fn) {
    const tick = async () => {
      clearTimeout(timers[key]);
      try { await fn(); } finally { timers[key] = setTimeout(tick, ms); }
    };
    return tick;
  }
  const targetsTick = every("targets", cfg.piEveryMs, pollTargets);
  const githubTick = every("github", cfg.ghEveryMs, pollGitHub);

  return {
    state,
    start() {
      targetsTick().then(githubTick);
    },
    /** Config changed: refresh targets now, then GitHub. */
    reload() {
      targetsTick().then(githubTick);
    },
  };
}
