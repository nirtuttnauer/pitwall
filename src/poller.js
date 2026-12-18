// Shared data layer for Pitwall, used by both the Node server and the Tauri app.
//
// The caller supplies what differs between them:
//   piSnapshot(hosts, { full }) -> { host, stdout }  a target's cluster snapshot (throws with a readable
//                        message); full: false may leave out the scale sets and node list
//                        (targets with source "github" have no cluster: their runners come from GitHub)
//   ghToken()         -> string            a GitHub token (from `gh auth token`)
//   getConfig()       -> { targets }       the targets to watch (see config.js)
//   hostRunners()     -> { runners, usage } | null   optional: the runners registered on this machine
//                        ("This machine as a runner", hostrunner.js) and its CPU and memory now

import { authorOf } from "./authors.js";
import { repoAccess } from "./fixes.js";
import { EVERY_MS as HEALTH_EVERY_MS, healthSample } from "./health.js";
import { withLocal } from "./hostrunner.js";
import { buildModel } from "./model.js";

/** "Run actions/checkout@3d3c…" -> "actions/checkout" */
const stepName = (name) => name.replace(/^Run (\S+?)@[0-9a-f]{7,}$/, "$1").replace(/^Run (\S+?)@v[\d.]+$/, "$1");

/** Kubernetes quantities -> millicores / bytes */
export function cpuM(q) {
  if (q == null) return NaN;
  const s = String(q),
    n = parseFloat(s);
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

/** CPU readings kept per runner pod for its graph. */
const SERIES_MAX = 240;

const DEFAULTS = {
  runsPerRepo: 30,
  piEveryMs: 15_000,
  fullEveryMs: 5 * 60_000,
  ghEveryMs: 15_000,
  rateFloor: 50,
  // A snapshot or GitHub request that hasn't answered by then is given up on, so one stuck
  // connection can't freeze the screen on old data. Measured on the wall clock as well, which
  // keeps counting while a laptop sleeps (a plain timer pauses with it).
  piTimeoutMs: 45_000,
  ghTimeoutMs: 30_000,
};

class TimedOut extends Error {}

/**
 * Settles like `promise`, or rejects with TimedOut once `ms` have passed: by a timer, or by
 * the clock `now` (checked every second), whichever notices first.
 */
export function withDeadline(promise, ms, now, message) {
  const start = now();
  let timer, check;
  const late = new Promise((_, reject) => {
    const fail = () => reject(new TimedOut(message));
    timer = setTimeout(fail, ms);
    check = setInterval(() => {
      if (now() - start >= ms) fail();
    }, 1000);
  });
  return Promise.race([promise, late]).finally(() => {
    clearTimeout(timer);
    clearInterval(check);
  });
}

class RateLimited extends Error {
  constructor(until) {
    super("GitHub rate limit reached");
    this.until = until;
  }
}

/**
 * A finished job as kept in history: small, flat, times in ms.
 * usage is the runner pod's sampled CPU (millicores) and memory (bytes), when it was seen running.
 */
/** seen: { eta, baysBusy } — the start time first predicted for it, and how many bays were busy when it started. */
export function historyRecord(repo, j, usage, seen = {}) {
  const t = (s) => (s ? Date.parse(s) : null);
  return {
    id: j.id,
    repo,
    name: j.name,
    branch: j.branch,
    sha: j.sha ?? null,
    target: j.targetId,
    attempt: j.attempt ?? 1,
    result: j.conclusion,
    failed: j.steps.find((s) => s.conclusion === "failure")?.name ?? null,
    // A re-run keeps the first attempt's creation time; its own wait starts when it was re-queued,
    // which GitHub doesn't report, so it is counted from its start (a wait of zero, not a negative one).
    created: t(j.startedAt) !== null && t(j.startedAt) < t(j.createdAt) ? t(j.startedAt) : t(j.createdAt),
    started: t(j.startedAt),
    completed: t(j.completedAt),
    steps: j.steps.filter((s) => s.ms > 0).map((s) => [s.name, s.ms]),
    // Who ran it (authors.js), so per-author numbers (failure rate, compute, loops) work over time.
    ...(j.author ? { author: { kind: j.author.kind, name: j.author.name, login: j.author.login } } : {}),
    ...(Number.isFinite(seen.eta) ? { eta: Math.round(seen.eta) } : {}),
    ...(Number.isFinite(seen.baysBusy) ? { baysBusy: seen.baysBusy } : {}),
    ...(usage
      ? {
          cpuAvg: Math.round(usage.cpuSum / usage.n),
          cpuPeak: Math.round(usage.cpuPeak),
          memPeak: Math.round(usage.memPeak),
        }
      : {}),
  };
}

export function createPoller({
  piSnapshot,
  ghToken,
  getConfig,
  fetch = globalThis.fetch,
  now = Date.now,
  headers = {},
  repoCache = {},
  onRepos,
  recorded = [],
  onHistory,
  getHistory,
  onHealth,
  hostRunners,
  ...opts
}) {
  const cfg = { ...DEFAULTS, ...opts };
  const state = {
    targets: [], // one entry per enabled target, in config order
    // warning: some repos failed but others loaded; pausedUntil: waiting out GitHub's rate limit
    github: {
      ok: false,
      error: "Not checked yet",
      warning: null,
      checkedAt: null,
      rateRemaining: null,
      pausedUntil: null,
    },
    repos: [], // union across targets: { owner, name, url, targetIds }
    jobs: {}, // "owner/name" -> [job]
  };
  const cache = { ...repoCache }; // targetId -> repos, so GitHub can start before the first SSH returns
  const usageByRunner = new Map(); // runner pod name -> CPU/memory samples while it ran
  const inHistory = new Set(recorded); // job ids already written to history
  const firstEta = new Map(); // job id -> the start time predicted when it was first seen waiting
  const busyAtStart = new Map(); // job id -> bays busy on its target when it was first seen running
  const healthAt = new Map(); // targetId -> { t, vitals } at its last health sample, for rates since then
  const shapes = new Map(); // targetId -> { ars, nodes, at }: the slow-changing part of its last full snapshot
  const asked = new Map(); // targetId -> number of the latest snapshot asked for, so a late answer can't overwrite a newer one

  // ---------- Targets ----------

  /** A GitHub target's repos, from its config: they serve no scale sets to read them from. */
  const configRepos = (t) =>
    (t.repos ?? []).map((full) => {
      const [owner, name] = full.split("/");
      return { owner, name, url: `https://github.com/${owner}/${name}` };
    });

  function blankTarget(t) {
    const github = t.source === "github";
    return {
      id: t.id,
      name: t.name,
      source: github ? "github" : "ssh",
      label: t.label,
      hosts: github ? [] : t.hosts,
      slotsPerNode: t.slotsPerNode,
      ok: false,
      error: null,
      checkedAt: null,
      lastOkAt: null, // when it last answered with a snapshot
      askedAt: null, // when the snapshot in flight was asked for; null between polls
      host: null,
      nodes: [],
      pods: [],
      vitals: null,
      runnerCpuM: NaN,
      runnerRequests: [],
      repos: github ? configRepos(t) : (cache[t.id] ?? []),
      access: [], // GitHub targets: what listing each repo's runners found (see fixes.js)
    };
  }

  function syncTargets() {
    const enabled = (getConfig()?.targets ?? []).filter((t) => t.enabled !== false);
    state.targets = enabled.map((t) => {
      const prev = state.targets.find((p) => p.id === t.id);
      const github = t.source === "github";
      const same =
        prev &&
        prev.source === (github ? "github" : "ssh") &&
        (github ? JSON.stringify(prev.repos) === JSON.stringify(configRepos(t)) : prev.hosts.join() === t.hosts.join());
      if (!same) shapes.delete(t.id);
      return same ? { ...prev, name: t.name, label: t.label, slotsPerNode: t.slotsPerNode } : blankTarget(t);
    });
  }

  function parse(t, host, data) {
    // A light snapshot leaves out the scale sets and nodes: fill them in from the last full one.
    if (data.ars && data.nodes) shapes.set(t.id, { ars: data.ars, nodes: data.nodes, at: now() });
    else data = { ...data, ...shapes.get(t.id) };
    const repoOf = (s) => {
      // An org-level scale set (https://github.com/acme) names no repo, and a broken URL names
      // nothing usable: skip that scale set rather than failing the whole target (poller.rs does).
      let parts;
      try {
        parts = new URL(s.spec.githubConfigUrl).pathname.split("/").filter(Boolean);
      } catch {
        return null;
      }
      const [owner, name] = parts;
      return name ? { owner, name, url: s.spec.githubConfigUrl } : null;
    };
    const arsEntries = data.ars.items.map((s) => ({ s, r: repoOf(s) })).filter(({ r }) => r);
    const repos = arsEntries
      .map(({ r }) => r)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    const nsToRepo = Object.fromEntries(arsEntries.map(({ s, r }) => [s.metadata.namespace, r.name]));
    // What one runner pod reserves: pod-level resources, else the sum of its containers.
    // Per repo's scale set, memory too: what Insights' right-sizing compares use against.
    const request = (spec, key, parse) => {
      const pod = parse(spec.resources?.requests?.[key]);
      if (Number.isFinite(pod)) return pod;
      const each = (spec.containers ?? []).map((c) => parse(c.resources?.requests?.[key])).filter(Number.isFinite);
      return each.length ? each.reduce((a, b) => a + b, 0) : null;
    };
    const runnerRequests = arsEntries.map(({ s, r }) => {
      const spec = s.spec.template?.spec ?? {};
      return { repo: `${r.owner}/${r.name}`, cpuM: request(spec, "cpu", cpuM), mem: request(spec, "memory", bytes) };
    });
    const runnerCpuM = runnerRequests.reduce((max, r) => (Number.isFinite(r.cpuM) ? Math.max(max, r.cpuM) : max), 0);
    const usage = Object.fromEntries(
      (data.nodeMetrics?.items ?? []).map((m) => [
        m.metadata.name,
        { cpuM: cpuM(m.usage.cpu), mem: bytes(m.usage.memory) },
      ]),
    );
    const nodes = data.nodes.items
      .map((n) => ({
        name: n.metadata.name,
        cpuM: cpuM(n.status.allocatable.cpu),
        mem: bytes(n.status.allocatable.memory),
        ready: (n.status.conditions ?? []).some((c) => c.type === "Ready" && c.status === "True"),
        control: Object.keys(n.metadata.labels ?? {}).some((l) =>
          /node-role\.kubernetes\.io\/(control-plane|master)/.test(l),
        ),
        arch: n.metadata.labels?.["kubernetes.io/arch"],
        schedulable: !n.spec.unschedulable,
        usage: usage[n.metadata.name] ?? null,
      }))
      .sort((a, b) => b.control - a.control || a.name.localeCompare(b.name));
    // Live usage per runner pod (all its containers), also sampled for the job's history record.
    const podUse = Object.fromEntries(
      (data.podMetrics?.items ?? []).map((m) => [
        m.metadata.name,
        {
          cpuM: m.containers.reduce((s, c) => s + (cpuM(c.usage.cpu) || 0), 0),
          mem: m.containers.reduce((s, c) => s + (bytes(c.usage.memory) || 0), 0),
        },
      ]),
    );
    for (const [name, u] of Object.entries(podUse)) {
      const s = usageByRunner.get(name) ?? { n: 0, cpuSum: 0, cpuPeak: 0, memPeak: 0, seen: 0, series: [] };
      s.n++;
      s.cpuSum += u.cpuM;
      s.cpuPeak = Math.max(s.cpuPeak, u.cpuM);
      s.memPeak = Math.max(s.memPeak, u.mem);
      s.seen = now();
      // The recent CPU readings, for the small graph on the bay card (the last couple of hours at most).
      s.series.push(Math.round(u.cpuM));
      if (s.series.length > SERIES_MAX) s.series.shift();
      usageByRunner.set(name, s);
    }
    const pods = data.pods.items
      .filter((p) => nsToRepo[p.metadata.namespace])
      .map((p) => ({
        name: p.metadata.name,
        namespace: p.metadata.namespace,
        repo: nsToRepo[p.metadata.namespace],
        phase: p.status.phase,
        node: p.spec.nodeName || null,
        startedAt: p.status.startTime || p.metadata.creationTimestamp,
        usage: podUse[p.metadata.name]
          ? { ...podUse[p.metadata.name], cpuSeries: [...(usageByRunner.get(p.metadata.name)?.series ?? [])] }
          : null,
      }));
    Object.assign(t, {
      ok: true,
      error: null,
      checkedAt: now(),
      lastOkAt: now(),
      host,
      nodes,
      pods,
      vitals: data.vitals ?? null,
      runnerCpuM,
      runnerRequests,
      repos,
    });
    if (JSON.stringify(cache[t.id]) !== JSON.stringify(repos)) {
      cache[t.id] = repos;
      onRepos?.(cache);
    }
  }

  async function pollTargets() {
    syncTargets();
    // This machine's own runners and readings, once a pass, for the GitHub targets that show them.
    const local =
      hostRunners && state.targets.some((t) => t.source === "github") ? await hostRunners().catch(() => null) : null;
    await Promise.all(
      state.targets.map(async (t) => {
        if (t.source === "github") return pollRunners(t, local);
        const seq = (asked.get(t.id) ?? 0) + 1;
        asked.set(t.id, seq);
        t.askedAt = now();
        try {
          const shape = shapes.get(t.id);
          const { host, stdout } = await withDeadline(
            piSnapshot(t.hosts, { full: !shape || now() - shape.at >= cfg.fullEveryMs }),
            cfg.piTimeoutMs,
            now,
            `no answer within ${Math.round(cfg.piTimeoutMs / 1000)}s`,
          );
          if (asked.get(t.id) !== seq) return; // a newer ask has taken over
          parse(t, host, JSON.parse(stdout));
          // One health sample a minute per target, for the record of what the host went through.
          const last = healthAt.get(t.id);
          if (onHealth && now() - (last?.t ?? 0) >= HEALTH_EVERY_MS) {
            // Rates over more than a few minutes (the app was asleep) would smear a spike flat.
            const sample = healthSample(t, now(), last && now() - last.t < 5 * HEALTH_EVERY_MS ? last : null);
            healthAt.set(t.id, { t: now(), vitals: t.vitals });
            if (sample) onHealth([sample]);
          }
        } catch (e) {
          if (asked.get(t.id) !== seq) return;
          const error = String(e?.message ?? e);
          Object.assign(t, {
            ok: false,
            error: e instanceof TimedOut ? `${t.hosts.join(", ")}: ${error}` : error,
            checkedAt: now(),
          });
        } finally {
          if (asked.get(t.id) === seq) t.askedAt = null;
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

  // ---------- Plain self-hosted runners (no Kubernetes) ----------

  /**
   * A GitHub target: its runners are whatever GitHub lists for its repos with its label, each
   * one a node with one bay (a runner runs one job at a time). Listing runners needs admin
   * rights on the repo, and org-level runners aren't in a repo's list; with none found, the
   * target is one node of "Bays per node" bays (one when unset), filled from the jobs GitHub
   * reports running there. No SSH, so no host vitals, live usage or live logs, except for
   * runners on this very machine (`local`, see hostrunner.js), whose CPU and memory are read here.
   */
  async function pollRunners(t, local = null) {
    if (state.github.pausedUntil && now() < state.github.pausedUntil) return; // rate limited: keep the last list
    t.askedAt = now();
    try {
      // Each repo's runners and what listing them found, so the settings can say what to fix.
      const found = await limit(t.repos, 3, async (r) => {
        const repo = `${r.owner}/${r.name}`;
        try {
          const runners = (await gh(`/repos/${repo}/actions/runners?per_page=100`)).runners ?? [];
          return { runners, access: { repo, ...repoAccess({ runners, label: t.label }) } };
        } catch (e) {
          if (e instanceof RateLimited) throw e;
          // No admin rights there, or no such repo: its jobs still say what ran.
          return { runners: [], access: { repo, ...repoAccess({ error: e, label: t.label }) } };
        }
      });
      const byId = new Map();
      for (const r of found.flatMap((f) => f.runners))
        if ((r.labels ?? []).some((l) => l.name === t.label) && !byId.has(r.id)) byId.set(r.id, r);
      const runners = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const node = (name, extra) => ({
        name,
        cpuM: NaN,
        mem: NaN,
        ready: true,
        control: false,
        arch: undefined,
        schedulable: true,
        usage: null,
        ...extra,
      });
      const nodes = withLocal(
        runners.length
          ? runners.map((r) => node(r.name, { ready: r.status === "online", arch: r.os, slotsFixed: 1, runner: true }))
          : [node(t.name)],
        t,
        local,
        node,
      );
      const access = found.map((f) => f.access);
      Object.assign(t, {
        ok: true,
        error: null,
        checkedAt: now(),
        lastOkAt: now(),
        host: null,
        nodes,
        pods: [],
        access,
      });
    } catch (e) {
      // Rate limited: keep what was shown; the GitHub status explains the pause.
      t.checkedAt = now();
      if (!(e instanceof RateLimited)) Object.assign(t, { ok: false, error: String(e?.message ?? e) });
    } finally {
      t.askedAt = null;
    }
  }

  // ---------- GitHub ----------

  let token = null;
  let rateReset = 0; // when GitHub's hourly allowance refills
  const etags = new Map(); // url -> { etag, body }
  const jobCache = new Map(); // runId -> { done, jobs }
  // What the current GitHub pass asked for, so the two caches can drop everything else afterwards.
  let askedUrls = new Set();
  let listedRuns = new Set();

  /** fetch, given up on after ghTimeoutMs (a request that hangs would stall every later poll). */
  function withFetchDeadline(url, init) {
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    return withDeadline(
      fetch(url, ctl ? { ...init, signal: ctl.signal } : init),
      cfg.ghTimeoutMs,
      now,
      `GitHub didn't answer within ${Math.round(cfg.ghTimeoutMs / 1000)}s`,
    ).catch((e) => {
      ctl?.abort();
      throw e;
    });
  }

  async function gh(path) {
    if (!token) token = (await ghToken()).trim();
    const url = `https://api.github.com${path}`;
    askedUrls.add(url);
    const cached = etags.get(url);
    const res = await withFetchDeadline(url, {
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
    const resetAt = Number(res.headers.get("x-ratelimit-reset")) * 1000;
    if (resetAt) rateReset = resetAt;
    if (res.status === 304 && cached) return cached.body; // conditional hits don't spend rate limit
    if (res.status === 401) token = null;
    // Rate limited (primary: remaining 0; secondary: Retry-After): stop asking until it lifts.
    const retryAfter = Number(res.headers.get("retry-after"));
    if ((res.status === 403 || res.status === 429) && (remaining === "0" || retryAfter > 0)) {
      const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
      state.github.pausedUntil = retryAfter > 0 ? now() + retryAfter * 1000 : reset > now() ? reset : now() + 60_000;
      throw new RateLimited(state.github.pausedUntil);
    }
    if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}`);
    const body = await res.json();
    const etag = res.headers.get("etag");
    if (etag) etags.set(url, { etag, body });
    return body;
  }

  /** A write to GitHub (POST and friends). Resolves when GitHub accepts it. */
  async function request(method, path) {
    if (!token) token = (await ghToken()).trim();
    const res = await withFetchDeadline(`https://api.github.com${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...headers,
      },
    });
    if (res.status === 401) token = null;
    if (!res.ok) {
      let message = "";
      try {
        message = (await res.json()).message ?? "";
      } catch {}
      throw new Error(message || `GitHub ${res.status}`);
    }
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
    // Pull requests by head branch: GitHub often leaves a run's own pull_requests list empty.
    // Most recently updated wins when a branch has had more than one.
    const prByBranch = new Map();
    const prBySha = new Map(); // a commit names its pull request exactly; a branch can have had several
    try {
      const pulls = await gh(`/repos/${owner}/${name}/pulls?state=all&sort=updated&direction=desc&per_page=50`);
      const full = `${owner}/${name}`;
      // Iterate in reverse without mutating `pulls` (which may be cached in `etags` for 304s).
      for (let i = pulls.length - 1; i >= 0; i--) {
        const p = pulls[i];
        if (p.head?.repo?.full_name === full) {
          prByBranch.set(p.head.ref, p.number);
          if (p.head.sha) prBySha.set(p.head.sha, p.number);
        }
      }
    } catch (e) {
      if (e instanceof RateLimited) throw e; // otherwise the page just lists these runs by branch
    }
    for (const r of runs) listedRuns.add(r.id);
    const perRun = await limit(runs, 4, async (r) => {
      const hit = jobCache.get(r.id);
      // Finished runs never change, unless re-run: that bumps run_attempt.
      if (hit?.done && r.status === "completed" && hit.attempt === r.run_attempt) return hit.jobs;
      const { jobs } = await gh(`/repos/${owner}/${name}/actions/runs/${r.id}/jobs?per_page=100`);
      const mapped = jobs.map((j) => ({
        id: j.id,
        runId: r.id,
        name: j.name,
        workflow: r.name,
        title: r.display_title,
        pr: r.pull_requests?.[0]?.number ?? prBySha.get(r.head_sha) ?? prByBranch.get(r.head_branch) ?? null,
        branch: r.head_branch,
        sha: r.head_sha ?? null,
        attempt: r.run_attempt ?? 1,
        event: r.event,
        actor: r.actor?.login,
        author: authorOf({
          login: r.actor?.login,
          type: r.actor?.type,
          branch: r.head_branch,
          message: r.head_commit?.message,
        }),
        labels: j.labels || [],
        status: j.status,
        conclusion: j.conclusion,
        createdAt: j.created_at || r.created_at,
        // GitHub stamps started_at on jobs that never got a runner (cancelled or skipped while
        // queued: no runner, no steps). Those never started.
        startedAt:
          j.status === "queued" ||
          j.status === "waiting" ||
          (j.status === "completed" && !j.runner_name && !(j.steps || []).length)
            ? null
            : j.started_at,
        completedAt: j.completed_at,
        runner: j.runner_name || null,
        url: j.html_url,
        // Cleanup steps ("Post …", "Complete job") would only pad the count.
        steps: (j.steps || [])
          .filter((s) => !/^(Post |Complete job)/.test(s.name))
          .map((s) => ({
            name: stepName(s.name),
            status: s.status,
            conclusion: s.conclusion,
            at: s.started_at || null, // lets the log viewer file each log line under its step
            ms: s.started_at && s.completed_at ? Date.parse(s.completed_at) - Date.parse(s.started_at) : null,
          })),
      }));
      jobCache.set(r.id, { done: r.status === "completed", attempt: r.run_attempt, jobs: mapped });
      return mapped;
    });
    return perRun.flat().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  /** Note what was predicted for waiting jobs and how busy the bays were when jobs started, for history. */
  function trackEstimates() {
    const jobs = Object.values(state.jobs).flat();
    const needsEta = jobs.some(
      (j) =>
        (j.status === "queued" || j.status === "waiting" || j.status === "pending" || j.status === "requested") &&
        !firstEta.has(j.id),
    );
    if (needsEta) {
      const m = buildModel(state, now(), 6 * 3600_000, getHistory?.() ?? []);
      for (const T of m.targets)
        for (const q of T.queue) if (!firstEta.has(q.job.id)) firstEta.set(q.job.id, q.startsAt);
    }
    const busyByTarget = new Map();
    for (const j of jobs) {
      if (j.status === "in_progress") busyByTarget.set(j.targetId, (busyByTarget.get(j.targetId) ?? 0) + 1);
    }
    for (const j of jobs) {
      if (j.status !== "in_progress" || busyAtStart.has(j.id)) continue;
      busyAtStart.set(j.id, busyByTarget.get(j.targetId) ?? 0);
    }
    const ids = new Set(jobs.map((j) => j.id));
    for (const map of [firstEta, busyAtStart]) for (const id of map.keys()) if (!ids.has(id)) map.delete(id);
  }

  /** Hand each newly finished job to history once, with its runner's sampled usage. */
  function recordFinished() {
    const fresh = [];
    for (const [repo, jobs] of Object.entries(state.jobs)) {
      for (const j of jobs) {
        if (j.status !== "completed" || j.conclusion === "skipped" || !j.completedAt || inHistory.has(j.id)) continue;
        inHistory.add(j.id);
        fresh.push(
          historyRecord(repo, j, j.runner ? usageByRunner.get(j.runner) : null, {
            eta: firstEta.get(j.id),
            baysBusy: busyAtStart.get(j.id),
          }),
        );
        firstEta.delete(j.id);
        busyAtStart.delete(j.id);
        if (j.runner) usageByRunner.delete(j.runner);
      }
    }
    for (const [name, s] of usageByRunner) if (now() - s.seen > 6 * 3600_000) usageByRunner.delete(name); // pods that vanished
    if (fresh.length) onHistory?.(fresh);
  }

  const pausedMessage = (until) =>
    `GitHub's hourly request limit is nearly used up. Pitwall will try again at ${new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;

  async function pollGitHub() {
    if (!state.repos.length) {
      state.jobs = {}; // no targets left: drop their old jobs
      return;
    }
    if (state.github.pausedUntil && now() < state.github.pausedUntil) return; // still rate limited
    state.github.pausedUntil = null;

    // Each repo stands alone: one that fails keeps its last good jobs and is named in a warning.
    const failed = [];
    let limited = null;
    askedUrls = new Set();
    listedRuns = new Set();
    const results = await limit(state.repos, 3, async (r) => {
      const key = `${r.owner}/${r.name}`;
      if (limited) return [key, state.jobs[key] ?? []];
      try {
        const labelToTarget = new Map(
          state.targets.filter((t) => r.targetIds.includes(t.id)).map((t) => [t.label, t.id]),
        );
        const jobs = (await repoJobs(r))
          .map((j) => {
            const label = j.labels.find((l) => labelToTarget.has(l));
            return label ? { ...j, label, targetId: labelToTarget.get(label) } : null;
          })
          .filter(Boolean);
        return [key, jobs];
      } catch (e) {
        if (e instanceof RateLimited) limited = e;
        else failed.push({ name: r.name, error: String(e?.message ?? e) });
        return [key, state.jobs[key] ?? []];
      }
    });
    state.jobs = Object.fromEntries(results);
    // A clean pass saw everything still in use: forget runs GitHub no longer lists and URLs no longer asked for.
    if (!limited && !failed.length) {
      for (const id of jobCache.keys()) if (!listedRuns.has(id)) jobCache.delete(id);
      for (const url of etags.keys()) if (!askedUrls.has(url)) etags.delete(url);
    }
    const base = { ...state.github, checkedAt: now() };
    if (limited) state.github = { ...base, ok: false, error: pausedMessage(limited.until), warning: null };
    else if (failed.length === state.repos.length)
      state.github = { ...base, ok: false, error: failed[0].error, warning: null };
    else if (failed.length)
      state.github = {
        ...base,
        ok: true,
        error: null,
        warning: `Couldn't refresh ${failed.map((f) => f.name).join(", ")} (${failed[0].error}). Showing the last data for ${failed.length > 1 ? "them" : "it"}.`,
      };
    else state.github = { ...base, ok: true, error: null, warning: null };
    trackEstimates();
    recordFinished();
    // Nearly out of allowance: stop early and leave the rest for the user's own `gh` use.
    if (
      !limited &&
      state.github.rateRemaining !== null &&
      state.github.rateRemaining < cfg.rateFloor &&
      rateReset > now()
    ) {
      state.github.pausedUntil = rateReset;
      state.github.warning = pausedMessage(rateReset);
    }
  }

  // ---------- Loop ----------

  const timers = {};
  let stopped = false;
  function every(key, ms, fn) {
    const tick = async () => {
      clearTimeout(timers[key]);
      try {
        await fn();
      } finally {
        // Clear again: a tick started by hand (reload, nudge) while one was running would
        // otherwise leave two timer chains, and the source would be polled twice as often.
        clearTimeout(timers[key]);
        if (!stopped) timers[key] = setTimeout(tick, ms());
      }
    };
    return tick;
  }
  // Ask a target half as often when nothing is running or waiting there, or when its host is
  // overloaded: each snapshot is a handful of kubectl processes it could do without.
  const piInterval = () => {
    const active =
      state.targets.some((t) => t.pods.length) ||
      Object.values(state.jobs).some((jobs) => jobs.some((j) => j.status !== "completed"));
    const strained = state.targets.some((t) => t.vitals && t.vitals.load / t.vitals.cpus > 2);
    return active && !strained ? cfg.piEveryMs : cfg.piEveryMs * 2;
  };
  const targetsTick = every("targets", piInterval, pollTargets);
  const githubTick = every("github", () => cfg.ghEveryMs, pollGitHub);

  return {
    state,
    start() {
      targetsTick().then(githubTick);
    },
    /** Config changed: refresh targets now, then GitHub. */
    reload() {
      targetsTick().then(githubTick);
    },
    request,
    /** A GitHub API GET, for the odd question outside polling (the repos you could add). */
    get: gh,
    /** A repo was given runners or lost them: take full snapshots now, then ask GitHub. */
    rescan() {
      shapes.clear();
      return targetsTick().then(githubTick);
    },
    /**
     * The machine woke or came back online: ask any target that is overdue right away instead
     * of waiting out a timer (or a request that died with the old network).
     */
    nudge() {
      const overdue = state.targets.some((t) => !t.checkedAt || now() - t.checkedAt > cfg.piEveryMs * 2 + 5_000);
      if (overdue) return targetsTick();
    },
    /** Ask GitHub again now (after an action), without waiting for the next tick. */
    refresh() {
      return githubTick();
    },
    stop() {
      stopped = true;
      for (const t of Object.values(timers)) clearTimeout(t);
    },
    /** One full pass with no timers, for tests. */
    async pollOnce() {
      await pollTargets();
      await pollGitHub();
    },
  };
}
