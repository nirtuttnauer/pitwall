// @ts-check
// Shared data layer for Pitwall, used by both the Node server and the Tauri app.
//
// The caller supplies what differs between them:
//   piSnapshot(hosts, { full }) -> { host, stdout }  a target's cluster snapshot (throws with a readable
//                        message); full: false may leave out the scale sets and node list
//                        (targets with source "github" have no cluster: their runners come from GitHub)
//   ghToken()         -> string            a GitHub token (from `gh auth token`)
//   gitlabToken()     -> string            a GitLab token (GITLAB_TOKEN), for "gitlab" targets
//   getConfig()       -> { targets }       the targets to watch (see config.js)
//   hostRunners()     -> { runners, usage } | null   optional: the runners registered on this machine
//                        ("This machine as a runner", hostrunner.js) and its CPU and memory now

import { authorOf } from "./authors.js";
import { GITLAB_HOST } from "./config.js";
import { repoAccess } from "./fixes.js";
import { EVERY_MS as HEALTH_EVERY_MS, healthSample } from "./health.js";
import { historyRecord as record } from "./history.js";
import { withLocal } from "./hostrunner.js";
import { buildModel } from "./model.js";

// A group's project list comes one API page at a time; read at most this many projects' jobs.
const MAX_GROUP_PROJECTS = 50;

// GitLab answers a list one page at a time (x-next-page names the next): read at most this
// many pages (500 items), so a huge list stays bounded.
const MAX_GITLAB_PAGES = 5;

// What each online runner is executing is one API call per runner: ask at most this many,
// so a big fleet stays bounded.
const MAX_ONLINE_RUNNERS = 20;

// ---------- Types ----------

/**
 * A repo a target serves; in the poller's union of repos, also which targets serve it.
 * @typedef {Object} Repo
 * @property {string} owner
 * @property {string} name
 * @property {string} url
 * @property {string[]} [targetIds]
 */

/**
 * A node as the page shows it: a Kubernetes node, or a self-hosted runner shown as one.
 * @typedef {Object} NodeInfo
 * @property {string} name
 * @property {number} cpuM
 * @property {number} mem
 * @property {boolean} ready
 * @property {boolean} control
 * @property {string | undefined} arch
 * @property {boolean} schedulable
 * @property {{ cpuM: number, mem: number } | null} usage
 * @property {number} [slotsFixed]
 * @property {boolean} [runner]
 * @property {boolean} [local]
 */

/**
 * A runner pod as the page shows it.
 * @typedef {Object} PodInfo
 * @property {string} name
 * @property {string} namespace
 * @property {string} repo
 * @property {string} phase
 * @property {string | null} node
 * @property {string | null | undefined} startedAt
 * @property {{ cpuM: number, mem: number, cpuSeries: number[] } | null} usage
 */

/**
 * One target the poller watches, as it sends it to the page (see Target in model.js).
 * @typedef {Object} Target
 * @property {string} id
 * @property {string} name
 * @property {"ssh" | "github" | "gitlab"} source
 * @property {string} label
 * @property {string[]} hosts
 * @property {number | null} slotsPerNode
 * @property {boolean} ok
 * @property {string | null} error
 * @property {number | null} checkedAt
 * @property {number | null} lastOkAt
 * @property {number | null} askedAt
 * @property {string | null} host
 * @property {NodeInfo[]} nodes
 * @property {PodInfo[]} pods
 * @property {import("./health.js").Vitals | null} vitals
 * @property {number} runnerCpuM
 * @property {{ repo: string, cpuM: number | null, mem: number | null }[]} runnerRequests
 * @property {Repo[]} repos
 * @property {RepoAccess[]} access
 */

/**
 * What listing one repo's runners found (see fixes.js).
 * @typedef {Object} RepoAccess
 * @property {string} repo
 * @property {"ok" | "no-matching-runners" | "no-admin" | "not-found" | "bad-token" | "unreachable"} status
 * @property {number} runners
 * @property {string[]} labels
 */

/**
 * GitHub's side of the poller: the last pass and any rate-limit pause.
 * @typedef {Object} GithubStatus
 * @property {boolean} ok
 * @property {string | null} error
 * @property {string | null} warning
 * @property {number | null} checkedAt
 * @property {number | null} rateRemaining
 * @property {number | null} pausedUntil
 */

/**
 * One step of a job, as GitHub reports it and as the poller keeps it.
 * @typedef {Object} JobStep
 * @property {string} name
 * @property {string} status
 * @property {string | null} conclusion
 * @property {string | null} at
 * @property {number | null} ms
 */

/**
 * A job from GitHub, with its run's fields and its author, before its target label is matched.
 * @typedef {Object} RawJob
 * @property {number} id
 * @property {number} runId
 * @property {string} name
 * @property {string} workflow
 * @property {string} title
 * @property {number | null} pr
 * @property {string} branch
 * @property {string | null} sha
 * @property {number} attempt
 * @property {string} event
 * @property {string | undefined} actor
 * @property {import("./authors.js").Author} author
 * @property {string[]} labels
 * @property {string} status
 * @property {string | null} conclusion
 * @property {string | null} createdAt
 * @property {string | null} startedAt
 * @property {string | null} completedAt
 * @property {string | null} runner
 * @property {string} url
 * @property {JobStep[]} steps
 */

/**
 * A job with the target its label belongs to (see Job in model.js).
 * @typedef {RawJob & { label: string, targetId: string }} Job
 */

/**
 * The poller's state, what the page reads (see Data in model.js).
 * @typedef {Object} PollerState
 * @property {Target[]} targets
 * @property {GithubStatus} github
 * @property {(Repo & { targetIds: string[] })[]} repos
 * @property {Record<string, Job[]>} jobs
 */

/**
 * A runner pod's sampled usage while it runs: CPU (millicores) summed and peaked, memory peak (bytes).
 * @typedef {{ cpuSum: number, n: number, cpuPeak: number, memPeak: number }} Usage
 */

/**
 * What the poller keeps per runner pod: its samples so far, and when it was last seen.
 * @typedef {{ n: number, cpuSum: number, cpuPeak: number, memPeak: number, seen: number, series: number[] }} RunnerUsage
 */

/**
 * A finished job as kept in history: small, flat, times in ms (see historyRecord).
 * @typedef {Object} HistoryRecord
 * @property {number} id
 * @property {string} repo
 * @property {string} name
 * @property {string} branch
 * @property {string | null} sha
 * @property {string} target
 * @property {number} attempt
 * @property {string | null} result
 * @property {string | null} failed
 * @property {number | null} created
 * @property {number | null} started
 * @property {number | null} completed
 * @property {[string, number | null][]} steps
 * @property {import("./authors.js").Author} [author]
 * @property {number} [eta]
 * @property {number} [baysBusy]
 * @property {number} [cpuAvg]
 * @property {number} [cpuPeak]
 * @property {number} [memPeak]
 */

/**
 * A runner scale set as a snapshot reports it (the fields read here).
 * @typedef {Object} ScaleSet
 * @property {{ namespace: string }} metadata
 * @property {{ githubConfigUrl: string, template?: { spec?: WorkloadSpec } }} spec
 */

/**
 * What a runner pod's workload reserves, pod level or per container.
 * @typedef {Object} WorkloadSpec
 * @property {{ requests?: Record<string, string> }} [resources]
 * @property {{ resources?: { requests?: Record<string, string> } }[]} [containers]
 */

/**
 * A node in a snapshot.
 * @typedef {Object} SnapshotNode
 * @property {{ name: string, labels?: Record<string, string> }} metadata
 * @property {{ allocatable: { cpu: string, memory: string }, conditions?: { type: string, status: string }[] }} status
 * @property {{ unschedulable?: boolean }} spec
 */

/**
 * A pod in a snapshot.
 * @typedef {Object} SnapshotPod
 * @property {{ name: string, namespace: string, creationTimestamp?: string }} metadata
 * @property {{ phase: string, startTime?: string }} status
 * @property {{ nodeName?: string }} spec
 */

/**
 * One node's usage reading.
 * @typedef {{ metadata: { name: string }, usage: { cpu: string, memory: string } }} NodeMetric
 */

/**
 * One pod's usage reading, summed over its containers.
 * @typedef {{ metadata: { name: string }, containers: { usage: { cpu: string, memory: string } }[] }} PodMetric
 */

/**
 * A cluster snapshot, as piSnapshot gives it (the parts applySnapshot reads).
 * @typedef {Object} Snapshot
 * @property {{ items: ScaleSet[] }} ars
 * @property {{ items: SnapshotNode[] }} nodes
 * @property {{ items: SnapshotPod[] }} pods
 * @property {{ items: NodeMetric[] }} [nodeMetrics]
 * @property {{ items: PodMetric[] }} [podMetrics]
 * @property {import("./health.js").Vitals | null} [vitals]
 */

/**
 * The slow-changing part of a target's last full snapshot.
 * @typedef {{ ars: { items: ScaleSet[] }, nodes: { items: SnapshotNode[] }, at: number }} Shape
 */

/**
 * What applySnapshot needs from the poller: its caches and clock.
 * @typedef {Object} SnapshotCtx
 * @property {Map<string, Shape>} shapes
 * @property {Map<string, RunnerUsage>} usageByRunner
 * @property {Record<string, Repo[]>} cache
 * @property {((cache: Record<string, Repo[]>) => void) | undefined} [onRepos]
 * @property {() => number} now
 */

/**
 * A self-hosted runner as GitHub lists it.
 * @typedef {Object} GHRunner
 * @property {number} id
 * @property {string} name
 * @property {string} [status]
 * @property {string} [os]
 * @property {{ name: string }[]} [labels]
 */

/**
 * A pull request, as far as matching runs to them goes.
 * @typedef {Object} Pull
 * @property {number} number
 * @property {{ repo?: { full_name?: string }, ref: string, sha?: string }} [head]
 */

/**
 * A workflow run as GitHub lists it.
 * @typedef {Object} WorkflowRun
 * @property {number} id
 * @property {string} name
 * @property {string} display_title
 * @property {{ number: number }[]} [pull_requests]
 * @property {string} head_sha
 * @property {string} head_branch
 * @property {number} [run_attempt]
 * @property {string} event
 * @property {{ login?: string, type?: string }} [actor]
 * @property {{ message?: string }} [head_commit]
 * @property {string} created_at
 * @property {string} status
 */

/**
 * A job as GitHub reports it.
 * @typedef {Object} GHJob
 * @property {number} id
 * @property {string} name
 * @property {string[]} [labels]
 * @property {string} status
 * @property {string | null} conclusion
 * @property {string} created_at
 * @property {string | null} started_at
 * @property {string | null} completed_at
 * @property {string} [runner_name]
 * @property {string} html_url
 * @property {{ name: string, status: string, conclusion: string | null, started_at?: string | null, completed_at?: string | null }[]} [steps]
 */

/**
 * This machine's runners and readings, from hostrunner.js.
 * @typedef {Object} HostRunners
 * @property {{ name: string, label: string }[]} runners
 * @property {{ cores: number, busy?: number | null, mem: number, memUsed: number }} [usage]
 */

/**
 * What createPoller is given: the caller's snapshot, token, config and optional hooks.
 * The rest override DEFAULTS (poll intervals and timeouts).
 * @typedef {Object} PollerOptions
 * @property {(hosts: string[], opts: { full: boolean }) => Promise<{ host: string | null, stdout: string }>} piSnapshot
 * @property {() => Promise<string>} ghToken
 * @property {() => string | Promise<string>} [gitlabToken]
 * @property {() => { targets?: import("./config.js").Target[] } | null | undefined} getConfig
 * @property {typeof globalThis.fetch} [fetch]
 * @property {() => number} [now]
 * @property {Record<string, string>} [headers]
 * @property {Record<string, Repo[]>} [repoCache]
 * @property {(cache: Record<string, Repo[]>) => void} [onRepos]
 * @property {number[]} [recorded]
 * @property {(records: HistoryRecord[]) => void} [onHistory]
 * @property {() => import("./model.js").HistoryRun[]} [getHistory]
 * @property {(samples: import("./health.js").HealthEntry[]) => void} [onHealth]
 * @property {() => Promise<HostRunners | null>} [hostRunners]
 * @property {number} [runsPerRepo]
 * @property {number} [piEveryMs]
 * @property {number} [fullEveryMs]
 * @property {number} [ghEveryMs]
 * @property {number} [rateFloor]
 * @property {number} [piTimeoutMs]
 * @property {number} [ghTimeoutMs]
 */

/** "Run actions/checkout@3d3c…" -> "actions/checkout" */
/**
 * @param {string} name
 * @returns {string}
 */
export const stepName = (name) => name.replace(/^Run (\S+?)@[0-9a-f]{7,}$/, "$1").replace(/^Run (\S+?)@v[\d.]+$/, "$1");

/** Kubernetes quantities -> millicores / bytes */
/**
 * @param {unknown} q
 * @returns {number}
 */
export function cpuM(q) {
  if (q == null) return NaN;
  const s = String(q),
    n = parseFloat(s);
  if (s.endsWith("n")) return n / 1e6;
  if (s.endsWith("u")) return n / 1e3;
  if (s.endsWith("m")) return n;
  return n * 1000;
}
/**
 * @param {unknown} q
 * @returns {number}
 */
export function bytes(q) {
  if (q == null) return NaN;
  // One number, one optional unit: "1.5.5Gi" and "1ki" are not Kubernetes quantities.
  const m = String(q).match(/^(\d+(?:\.\d+)?)([KMGTE]i?|[kmgte])?$/);
  if (!m) return NaN;
  /** @type {Record<string, number>} */
  const pow = { K: 1, M: 2, G: 3, T: 4, E: 5, k: 1, m: 2, g: 3, t: 4, e: 5 };
  const unit = m[2] ?? "";
  return Number(m[1]) * (unit ? (unit.endsWith("i") ? 1024 : 1000) ** pow[unit[0]] : 1);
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
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {() => number} now
 * @param {string} message
 * @returns {Promise<T>}
 */
export function withDeadline(promise, ms, now, message) {
  const start = now();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let check;
  /** @type {Promise<never>} */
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

/**
 * Runs `fn` over `items`, `n` at a time, keeping the results in order.
 * @template T, R
 * @param {T[]} items
 * @param {number} n
 * @param {(item: T) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
async function limit(items, n, fn) {
  /** @type {R[]} */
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

class RateLimited extends Error {
  /** @param {number} until */
  constructor(until) {
    super("GitHub rate limit reached");
    this.until = until;
  }
}

/**
 * A finished job as kept in history: small, flat, times in ms. The record format lives in
 * history.js; this keeps the poller's own types on it.
 * @param {string} repo
 * @param {Job} j
 * @param {Usage | null | undefined} usage
 * @param {{ eta?: number, baysBusy?: number }} [seen]
 * @returns {HistoryRecord}
 */
export function historyRecord(repo, j, usage, seen = {}) {
  return /** @type {HistoryRecord} */ (record(repo, j, usage, seen));
}

/** The repo a scale set serves. An org-level scale set names none, and a broken URL names
 * nothing usable: those are skipped, not turned into a repo called "undefined". */
/**
 * @param {ScaleSet} s
 * @returns {Repo | null}
 */
const repoOf = (s) => {
  let parts;
  try {
    parts = new URL(s.spec.githubConfigUrl).pathname.split("/").filter(Boolean);
  } catch {
    return null;
  }
  const [owner, name] = parts;
  return name ? { owner, name, url: s.spec.githubConfigUrl } : null;
};

/**
 * @param {Target} t
 * @param {string | null} host
 * @param {Snapshot} data
 * @param {SnapshotCtx} ctx
 * @returns {void}
 */
export function applySnapshot(t, host, data, { shapes, usageByRunner, cache, onRepos, now }) {
  // A light snapshot leaves out the scale sets and nodes: fill them in from the last full one.
  if (data.ars && data.nodes) shapes.set(t.id, { ars: data.ars, nodes: data.nodes, at: now() });
  else data = { ...data, ...shapes.get(t.id) };
  const arsEntries = /** @type {{ s: ScaleSet, r: Repo }[]} */ (
    data.ars.items.map((s) => ({ s, r: repoOf(s) })).filter(({ r }) => r)
  );
  const repos = arsEntries
    .map(({ r }) => r)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const nsToRepo = Object.fromEntries(arsEntries.map(({ s, r }) => [s.metadata.namespace, r.name]));
  // What one runner pod reserves: pod-level resources, else the sum of its containers.
  // Per repo's scale set, memory too: what Insights' right-sizing compares use against.
  /**
   * @param {WorkloadSpec} spec
   * @param {string} key
   * @param {(q: unknown) => number} parse
   * @returns {number | null}
   */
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
  const runnerCpuM = runnerRequests.reduce(
    (max, r) => (Number.isFinite(r.cpuM) ? Math.max(max, /** @type {number} */ (r.cpuM)) : max),
    0,
  );
  /** @type {Record<string, { cpuM: number, mem: number }>} */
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
    .sort((a, b) => /** @type {any} */ (b.control) - /** @type {any} */ (a.control) || a.name.localeCompare(b.name));
  // Live usage per runner pod (all its containers), also sampled for the job's history record.
  /** @type {Record<string, { cpuM: number, mem: number }>} */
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
    /** @type {RunnerUsage} */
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

/**
 * @param {PollerOptions} options
 */
export function createPoller({
  piSnapshot,
  ghToken,
  gitlabToken,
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
  /** @type {PollerState} */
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
  /** @type {Map<string, Job[]>} */
  const glJobs = new Map(); // GitLab project "group/name" -> its jobs, merged into state.jobs
  /** @type {Map<string, Set<number>>} */
  const glRunnerIds = new Map(); // targetId -> the ids of the running jobs its runners reported, rebuilt each pass
  /** @type {Map<string, Set<string>>} */
  const glGroupProjects = new Map(); // targetId -> its group's projects from the last good list, kept when a call fails
  /** @type {Map<string, RunnerUsage>} */
  const usageByRunner = new Map(); // runner pod name -> CPU/memory samples while it ran
  const inHistory = new Set(recorded); // job ids already written to history
  /** @type {Map<number, number>} */
  const firstEta = new Map(); // job id -> the start time predicted when it was first seen waiting
  /** @type {Map<number, number>} */
  const busyAtStart = new Map(); // job id -> bays busy on its target when it was first seen running
  /** @type {Map<string, { t: number, vitals: import("./health.js").Vitals | null }>} */
  const healthAt = new Map(); // targetId -> { t, vitals } at its last health sample, for rates since then
  /** @type {Map<string, Shape>} */
  const shapes = new Map(); // targetId -> { ars, nodes, at }: the slow-changing part of its last full snapshot
  /** @type {SnapshotCtx} */
  const snapshotCtx = { shapes, usageByRunner, cache, onRepos, now };
  /** @type {Map<string, number>} */
  const asked = new Map(); // targetId -> number of the latest snapshot asked for, so a late answer can't overwrite a newer one

  // ---------- Targets ----------

  /** A GitHub or GitLab target's repos, from its config: they serve no scale sets to read them from. */
  /**
   * @param {import("./config.js").Target} t
   * @returns {Repo[]}
   */
  const configRepos = (t) =>
    (t.repos ?? []).map((full) => {
      // A GitHub repo is owner/name; a GitLab project may be group/subgroup/project. The
      // owner is every segment but the last, so full() stays the path GitLab knows.
      const parts = full.split("/");
      const name = parts.pop() ?? full;
      const owner = parts.join("/");
      const base = t.source === "gitlab" ? (t.host || GITLAB_HOST).replace(/\/+$/, "") : "https://github.com";
      return { owner, name, url: `${base}/${full}` };
    });

  /**
   * @param {import("./config.js").Target} t
   * @returns {Target}
   */
  function blankTarget(t) {
    const github = t.source === "github";
    const gitlab = t.source === "gitlab";
    return {
      id: t.id,
      name: t.name,
      source: github ? "github" : gitlab ? "gitlab" : "ssh",
      label: t.label,
      hosts: t.source === "github" || t.source === "gitlab" ? [] : t.hosts,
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
      repos: github || gitlab ? configRepos(t) : (cache[t.id] ?? []),
      access: [], // GitHub targets: what listing each repo's runners found (see fixes.js)
    };
  }

  function syncTargets() {
    const enabled = (getConfig()?.targets ?? []).filter((t) => t.enabled !== false);
    state.targets = enabled.map((t) => {
      const prev = state.targets.find((p) => p.id === t.id);
      const source = t.source === "github" ? "github" : t.source === "gitlab" ? "gitlab" : "ssh";
      const same =
        prev &&
        prev.source === source &&
        (source === "ssh"
          ? prev.hosts.join() === t.hosts.join()
          : JSON.stringify(prev.repos) === JSON.stringify(configRepos(t)));
      if (!same) shapes.delete(t.id);
      return same ? { ...prev, name: t.name, label: t.label, slotsPerNode: t.slotsPerNode } : blankTarget(t);
    });
  }

  /** @returns {Promise<void>} */
  async function pollTargets() {
    syncTargets();
    const configured = new Map((getConfig()?.targets ?? []).map((c) => [c.id, c]));
    // This machine's own runners and readings, once a pass, for the GitHub targets that show them.
    const local =
      hostRunners && state.targets.some((t) => t.source === "github") ? await hostRunners().catch(() => null) : null;
    await Promise.all(
      state.targets.map(async (t) => {
        if (t.source === "github") return pollRunners(t, local);
        if (t.source === "gitlab") return pollGitLab(t, configured.get(t.id));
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
          applySnapshot(t, host, JSON.parse(stdout), snapshotCtx);
          // One health sample a minute per target, for the record of what the host went through.
          const last = healthAt.get(t.id);
          if (onHealth && now() - (last?.t ?? 0) >= HEALTH_EVERY_MS) {
            // Rates over more than a few minutes (the app was asleep) would smear a spike flat.
            const sample = healthSample(
              t,
              now(),
              last && now() - last.t < 5 * HEALTH_EVERY_MS
                ? /** @type {{ t: number, vitals?: import("./health.js").Vitals }} */ (last)
                : null,
            );
            healthAt.set(t.id, { t: now(), vitals: t.vitals });
            if (sample) onHealth([sample]);
          }
        } catch (e) {
          if (asked.get(t.id) !== seq) return;
          const error = String(/** @type {{ message?: unknown } | null | undefined} */ (e)?.message ?? e);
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
    /** @type {Map<string, Repo & { targetIds: string[] }>} */
    const byKey = new Map();
    for (const t of state.targets) {
      for (const r of t.repos) {
        const key = `${r.owner}/${r.name}`;
        /** @type {Repo & { targetIds: string[] }} */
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
   * @param {Target} t
   * @param {HostRunners | null} [local]
   * @returns {Promise<void>}
   */
  async function pollRunners(t, local = null) {
    if (state.github.pausedUntil && now() < state.github.pausedUntil) return; // rate limited: keep the last list
    t.askedAt = now();
    try {
      // Each repo's runners and what listing them found, so the settings can say what to fix.
      const found = await limit(t.repos, 3, async (r) => {
        const repo = `${r.owner}/${r.name}`;
        try {
          const answer = /** @type {{ runners?: GHRunner[] }} */ (
            await gh(`/repos/${repo}/actions/runners?per_page=100`)
          );
          const runners = answer.runners ?? [];
          return { runners, access: { repo, ...repoAccess({ runners, label: t.label }) } };
        } catch (e) {
          if (e instanceof RateLimited) throw e;
          // No admin rights there, or no such repo: its jobs still say what ran.
          return {
            runners: /** @type {GHRunner[]} */ ([]),
            access: { repo, ...repoAccess({ error: e, label: t.label }) },
          };
        }
      });
      /** @type {Map<number, GHRunner>} */
      const byId = new Map();
      for (const r of found.flatMap((f) => f.runners))
        if ((r.labels ?? []).some((l) => l.name === t.label) && !byId.has(r.id)) byId.set(r.id, r);
      const runners = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      /**
       * @param {string} name
       * @param {Record<string, any>} [extra]
       * @returns {NodeInfo}
       */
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
      if (!(e instanceof RateLimited))
        Object.assign(t, {
          ok: false,
          error: String(/** @type {{ message?: unknown } | null | undefined} */ (e)?.message ?? e),
        });
    } finally {
      t.askedAt = null;
    }
  }

  // ---------- GitLab runners and jobs ----------

  /**
   * A GitLab runner's name: its description, or runner-<id> when it has none.
   * @param {any} r
   * @returns {string}
   */
  const runnerName = (r) => String(r.description ?? "").trim() || `runner-${r.id}`;

  /**
   * A GitLab job as the poller's Job. When the answer carries them, the commit fills the
   * title, sha and the author's message, and the user fills the actor and the author's
   * login; without them the title is the ref and the author comes from the ref alone.
   * @param {any} j
   * @param {Target} t
   * @returns {Job}
   */
  const gitlabJob = (j, t) => {
    const ref = String(j.ref ?? "");
    // GitLab doesn't always send a job's created_at: started_at minus the time it waited in
    // the queue is when it was created, and its pipeline's created_at is the last resort.
    const startedMs = j.started_at ? Date.parse(j.started_at) : Number.NaN;
    const queuedMs = typeof j.queued_duration === "number" ? j.queued_duration * 1000 : Number.NaN;
    const fromQueue =
      Number.isFinite(startedMs) && Number.isFinite(queuedMs) ? new Date(startedMs - queuedMs).toISOString() : null;
    const commit = j.commit;
    const user = j.user;
    const raw = String(j.status ?? "");
    const status =
      raw === "running"
        ? "in_progress"
        : raw === "pending" || raw === "created"
          ? "queued"
          : ["success", "failed", "canceled", "skipped"].includes(raw)
            ? "completed"
            : raw;
    const conclusion =
      raw === "success"
        ? "success"
        : raw === "failed"
          ? "failure"
          : raw === "canceled"
            ? "cancelled"
            : raw === "skipped"
              ? "skipped"
              : null;
    // A merge request pipeline runs on refs/merge-requests/<n>/head (or /merge).
    const mr = /^refs\/merge-requests\/(\d+)\/(?:head|merge)$/.exec(ref);
    const runner = j.runner;
    const runnerLabel = runner
      ? String(runner.description ?? "").trim() || (runner.id != null ? `runner-${runner.id}` : null)
      : null;
    return {
      id: j.id,
      runId: j.pipeline?.id ?? 0,
      name: String(j.name ?? ""),
      workflow: String(j.stage ?? ""),
      title: commit?.title ?? ref,
      pr: mr ? Number(mr[1]) : null,
      branch: ref || String(j.pipeline?.ref ?? ""),
      sha: commit?.id ?? j.pipeline?.sha ?? null,
      attempt: 1,
      event: "push",
      actor: user?.username ?? undefined,
      author: authorOf({
        login: user?.username,
        type: user?.bot ? "Bot" : "User",
        branch: ref,
        message: commit?.message,
      }),
      labels: Array.isArray(j.tag_list) ? j.tag_list.map(String) : [],
      label: t.label,
      targetId: t.id,
      status,
      conclusion,
      createdAt: j.created_at ?? fromQueue ?? j.pipeline?.created_at ?? null,
      startedAt: j.started_at ?? null,
      completedAt: j.finished_at ?? null,
      runner: runnerLabel,
      url: String(j.web_url ?? ""),
      steps: [],
    };
  };

  /** @param {Job} j @returns {number} */
  const jobAt = (j) => (j.createdAt ? Date.parse(j.createdAt) : -Infinity);

  /**
   * GitLab's jobs, once each, newest first.
   * @param {any[]} list
   * @param {Target} t
   * @returns {Job[]}
   */
  const gitlabJobs = (list, t) => {
    /** @type {Set<unknown>} */
    const seen = new Set();
    /** @type {Job[]} */
    const out = [];
    for (const j of list) {
      if (j?.id == null || seen.has(j.id)) continue;
      seen.add(j.id);
      out.push(gitlabJob(j, t));
    }
    return out.sort((a, b) => jobAt(b) - jobAt(a));
  };

  /**
   * A GitLab target: its instance's, group's and projects' runners, each a node with one bay
   * (a runner runs one job at a time), and its projects' jobs, which the model's queue and bays
   * then use.
   * @param {Target} t
   * @param {import("./config.js").Target | undefined} conf
   * @returns {Promise<void>}
   */
  async function pollGitLab(t, conf) {
    t.askedAt = now();
    try {
      const token = String((await gitlabToken?.()) ?? "").trim();
      if (!token) {
        Object.assign(t, { ok: false, error: "No GitLab token. Set GITLAB_TOKEN.", checkedAt: now() });
        return;
      }
      const host = (conf?.host || GITLAB_HOST).replace(/\/+$/, "");
      const group = String(conf?.group ?? "").trim();
      const instance = conf?.instance === true;
      /**
       * @param {string} url
       * @returns {Promise<Response>}
       */
      const ask = (url) => {
        const ctl = typeof AbortController === "function" ? new AbortController() : null;
        return withDeadline(
          fetch(url, {
            headers: { "PRIVATE-TOKEN": token },
            ...(ctl ? { signal: ctl.signal } : {}),
          }),
          cfg.ghTimeoutMs,
          now,
          `GitLab didn't answer within ${Math.round(cfg.ghTimeoutMs / 1000)}s`,
        ).catch((e) => {
          ctl?.abort();
          throw e;
        });
      };
      /**
       * A GitLab list endpoint's pages, concatenated. The base URL already carries
       * per_page=100, and each answer's x-next-page header names the page after it; at most
       * MAX_GITLAB_PAGES pages are read. A failed page fails the whole list, the pages already
       * read dropped, like a first-page failure.
       * @param {string} url
       * @param {string} name
       * @returns {Promise<any[]>}
       */
      const pages = async (url, name) => {
        /** @type {any[]} */
        const out = [];
        let page = "";
        for (let read = 0; read < MAX_GITLAB_PAGES; read++) {
          const res = await ask(page ? `${url}&page=${page}` : url);
          if (res.status === 401 || res.status === 403)
            throw new Error(`GitLab ${res.status} on ${name}: check GITLAB_TOKEN.`);
          if (!res.ok) throw new Error(`GitLab ${res.status} on ${name}`);
          const body = await res.json();
          if (Array.isArray(body)) out.push(...body);
          const next = String(res.headers.get("x-next-page") ?? "").trim();
          page = /^\d+$/.test(next) && Number(next) > 0 ? next : "";
          if (!page) break;
        }
        return out;
      };
      /** @type {{ name: string, error: string }[]} */
      const failed = [];
      /** @type {Map<number, any>} */
      const byId = new Map(); // runner id -> runner, once, even if the instance, a group and a project all list it
      /**
       * @param {string} name
       * @param {string} url
       * @returns {Promise<void>}
       */
      const addRunners = async (name, url) => {
        try {
          for (const run of await pages(url, name)) if (run?.id != null && !byId.has(run.id)) byId.set(run.id, run);
        } catch (e) {
          failed.push({
            name,
            error: String(/** @type {{ message?: unknown } | null | undefined} */ (e)?.message ?? e),
          });
        }
      };
      const sources = t.repos.length + (group ? 1 : 0) + (instance ? 1 : 0);
      // The instance's runners first: they are the broadest list, so its answer names a runner
      // listed by a group or a project too.
      if (instance) await addRunners("instance", `${host}/api/v4/runners?per_page=100`);
      if (group)
        await addRunners(`group ${group}`, `${host}/api/v4/groups/${encodeURIComponent(group)}/runners?per_page=100`);
      await limit(t.repos, 3, (r) => {
        const full = `${r.owner}/${r.name}`;
        return addRunners(full, `${host}/api/v4/projects/${encodeURIComponent(full)}/runners?per_page=100`);
      });
      if (failed.length === sources) {
        Object.assign(t, {
          ok: false,
          error: failed[0]?.error ?? "No GitLab runner source answered.",
          checkedAt: now(),
        });
        return;
      }
      // Last pass's runner jobs are rebuilt below: take them out first, so one that finished
      // doesn't linger (a project's own copy of the same job comes back with its list).
      const old = glRunnerIds.get(t.id);
      if (old?.size) {
        for (const [key, list] of glJobs) {
          const kept = list.filter((j) => !old.has(j.id));
          if (kept.length) glJobs.set(key, kept);
          else glJobs.delete(key);
        }
      }
      /** @type {Set<number>} */
      const runnerIds = new Set();
      glRunnerIds.set(t.id, runnerIds);
      const nodes = [...byId.values()]
        .map((r) => ({
          name: runnerName(r),
          cpuM: NaN,
          mem: NaN,
          ready: r.online === true || r.status === "online",
          control: false,
          arch: undefined,
          schedulable: true,
          usage: null,
          slotsFixed: 1, // a runner runs one job at a time
          runner: true,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      // The group's projects, newest activity first. Their jobs are read like a repo's, at
      // most MAX_GROUP_PROJECTS of them (the API page is 100, but a group can be huge).
      if (group) {
        try {
          const list = await pages(
            `${host}/api/v4/groups/${encodeURIComponent(group)}/projects?per_page=100&include_subgroups=true&archived=false&order_by=last_activity_at&sort=desc&simple=true`,
            `group ${group}`,
          );
          const paths = list
            .map((p) => {
              const full = String(p?.path_with_namespace ?? "").trim();
              if (full) return full;
              const ns = String(p?.namespace?.full_path ?? "").trim();
              const name = String(p?.path ?? "").trim();
              return ns && name ? `${ns}/${name}` : "";
            })
            .filter(Boolean)
            .slice(0, MAX_GROUP_PROJECTS);
          glGroupProjects.set(t.id, new Set(paths));
        } catch (e) {
          failed.push({
            name: `group ${group}`,
            error: String(/** @type {{ message?: unknown } | null | undefined} */ (e)?.message ?? e),
          });
        }
      }
      // The projects' jobs, under each project's full name: the target's repos, then the
      // group's projects, each once. A failed project keeps its last good list, and the
      // others still update.
      /** @type {Map<string, Job[]>} */
      const jobs = new Map();
      /** @type {string[]} */
      const projects = [];
      for (const full of [...t.repos.map((r) => `${r.owner}/${r.name}`), ...(glGroupProjects.get(t.id) ?? [])]) {
        if (!projects.includes(full)) projects.push(full);
      }
      await limit(projects, 3, async (full) => {
        try {
          const list = await pages(`${host}/api/v4/projects/${encodeURIComponent(full)}/jobs?per_page=100`, full);
          jobs.set(full, gitlabJobs(list, t));
        } catch (e) {
          failed.push({
            name: full,
            error: String(/** @type {{ message?: unknown } | null | undefined} */ (e)?.message ?? e),
          });
          const prev = glJobs.get(full);
          if (prev) jobs.set(full, prev);
        }
      });
      // What each online runner is executing, at most MAX_ONLINE_RUNNERS of them, one call
      // each. Their jobs join the projects', each id once (a project's copy comes first),
      // under the job's project when GitLab names one and the runner otherwise.
      /** @type {Set<unknown>} */
      const seen = new Set([...jobs.values()].flat().map((j) => j.id));
      const online = [...byId.entries()]
        .filter(([, r]) => r.online === true || r.status === "online")
        .sort((a, b) => runnerName(a[1]).localeCompare(runnerName(b[1]), undefined, { numeric: true }))
        .slice(0, MAX_ONLINE_RUNNERS);
      await limit(online, 3, async ([id, r]) => {
        try {
          const list = await pages(`${host}/api/v4/runners/${id}/jobs?status=running&per_page=100`, `runner ${id}`);
          const name = runnerName(r);
          for (const raw of list) {
            if (raw?.id == null || seen.has(raw.id)) continue;
            seen.add(raw.id);
            const j = gitlabJob(raw, t);
            j.runner = name; // the job may not name its runner
            j.status = "in_progress"; // it is running now
            j.conclusion = null;
            j.label = t.label;
            j.targetId = t.id;
            const key = String(raw.project?.path_with_namespace ?? "").trim() || `runner/${name}`;
            const prev = jobs.get(key) ?? [];
            prev.push(j);
            jobs.set(
              key,
              prev.sort((a, b) => jobAt(b) - jobAt(a)),
            );
            runnerIds.add(j.id);
          }
        } catch (e) {
          failed.push({
            name: `runner ${id}`,
            error: String(/** @type {{ message?: unknown } | null | undefined} */ (e)?.message ?? e),
          });
        }
      });
      // Forget projects no GitLab target serves any more; take the fresh lists.
      const gitlabTargets = state.targets.filter((x) => x.source === "gitlab");
      for (const id of [...glGroupProjects.keys()])
        if (!gitlabTargets.some((x) => x.id === id)) glGroupProjects.delete(id);
      for (const id of [...glRunnerIds.keys()]) if (!gitlabTargets.some((x) => x.id === id)) glRunnerIds.delete(id);
      const served = new Set(gitlabTargets.flatMap((x) => x.repos.map((r) => `${r.owner}/${r.name}`)));
      for (const list of glGroupProjects.values()) for (const full of list) served.add(full);
      for (const key of [...glJobs.keys()]) if (!served.has(key)) glJobs.delete(key);
      for (const [key, list] of jobs) {
        if (list.length) glJobs.set(key, list);
        else glJobs.delete(key);
      }
      const names = [...new Set(failed.map((f) => f.name))];
      Object.assign(t, {
        ok: true,
        error: failed.length ? `Couldn't refresh ${names.join(", ")} (${failed[0].error}). Showing the rest.` : null,
        checkedAt: now(),
        lastOkAt: now(),
        host: null,
        nodes,
        pods: [],
      });
    } finally {
      t.askedAt = null;
    }
  }

  // ---------- GitHub ----------

  /** @type {string | null} */
  let token = null;
  let rateReset = 0; // when GitHub's hourly allowance refills
  /** @type {Map<string, { etag: string, body: any }>} */
  const etags = new Map(); // url -> { etag, body }
  /** @type {Map<number, { done: boolean, attempt?: number, jobs: RawJob[] }>} */
  const jobCache = new Map(); // runId -> { done, jobs }
  // What the current GitHub pass asked for, so the two caches can drop everything else afterwards.
  /** @type {Set<string>} */
  let askedUrls = new Set();
  /** @type {Set<number>} */
  let listedRuns = new Set();

  /** fetch, given up on after ghTimeoutMs (a request that hangs would stall every later poll). */
  /**
   * @param {string} url
   * @param {RequestInit} [init]
   * @returns {Promise<Response>}
   */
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

  /** The headers every GitHub call carries, plus what this one needs. */
  /**
   * @param {Record<string, string>} [extra]
   * @returns {Record<string, string>}
   */
  const ghHeaders = (extra = {}) => ({
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...headers,
    ...extra,
  });

  /**
   * A GitHub API GET, with ETag caching and rate-limit accounting.
   * @param {string} path
   * @returns {Promise<any>}
   */
  async function gh(path) {
    if (!token) token = (await ghToken()).trim();
    const url = `https://api.github.com${path}`;
    askedUrls.add(url);
    const cached = etags.get(url);
    const res = await withFetchDeadline(url, {
      headers: ghHeaders(cached ? { "If-None-Match": cached.etag } : {}),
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
      throw new RateLimited(/** @type {number} */ (state.github.pausedUntil));
    }
    if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}`);
    const body = await res.json();
    const etag = res.headers.get("etag");
    if (etag) etags.set(url, { etag, body });
    return body;
  }

  /** A write to GitHub (POST and friends). Resolves when GitHub accepts it. */
  /**
   * @param {string} method
   * @param {string} path
   * @returns {Promise<void>}
   */
  async function request(method, path) {
    if (!token) token = (await ghToken()).trim();
    const res = await withFetchDeadline(`https://api.github.com${path}`, {
      method,
      headers: ghHeaders(),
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

  /** Every job of the repo's recent runs, with its labels; filtered by target label later. */
  /**
   * @param {Repo} repo
   * @returns {Promise<RawJob[]>}
   */
  async function repoJobs({ owner, name }) {
    const { workflow_runs: runs } = /** @type {{ workflow_runs: WorkflowRun[] }} */ (
      await gh(`/repos/${owner}/${name}/actions/runs?per_page=${cfg.runsPerRepo}`)
    );
    // Pull requests by head branch: GitHub often leaves a run's own pull_requests list empty.
    // Most recently updated wins when a branch has had more than one.
    /** @type {Map<string, number>} */
    const prByBranch = new Map();
    /** @type {Map<string, number>} */
    const prBySha = new Map(); // a commit names its pull request exactly; a branch can have had several
    try {
      const pulls = /** @type {Pull[]} */ (
        await gh(`/repos/${owner}/${name}/pulls?state=all&sort=updated&direction=desc&per_page=50`)
      );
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
      const { jobs } = /** @type {{ jobs: GHJob[] }} */ (
        await gh(`/repos/${owner}/${name}/actions/runs/${r.id}/jobs?per_page=100`)
      );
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
    return perRun
      .flat()
      .sort(
        (a, b) =>
          (b.createdAt ? Date.parse(b.createdAt) : -Infinity) - (a.createdAt ? Date.parse(a.createdAt) : -Infinity),
      );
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
      const m = buildModel(
        /** @type {import("./model.js").Data} */ (/** @type {unknown} */ (state)),
        now(),
        6 * 3600_000,
        getHistory?.() ?? [],
      );
      for (const T of m.targets)
        for (const q of T.queue) if (!firstEta.has(q.job.id)) firstEta.set(q.job.id, q.startsAt);
    }
    /** @type {Map<string, number>} */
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
    /** @type {HistoryRecord[]} */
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

  /** @param {number} until @returns {string} */
  const pausedMessage = (until) =>
    `GitHub's hourly request limit is nearly used up. Pitwall will try again at ${new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;

  /** @returns {Promise<void>} */
  async function pollGitHub() {
    // GitLab targets' repos never go to GitHub's API. The union in state.repos stays whole for
    // display; a repo is polled here unless GitLab targets are all that serve it.
    const gitlab = new Set(state.targets.filter((t) => t.source === "gitlab").map((t) => t.id));
    /** @type {Set<string>} */
    const gitlabRepos = new Set(
      state.repos.filter((r) => r.targetIds.every((id) => gitlab.has(id))).map((r) => `${r.owner}/${r.name}`),
    );
    // A group's projects need not be in the union at all: theirs are GitLab's jobs too,
    // unless another target serves the same repo from GitHub, which keeps its own list.
    const unionRepos = new Set(state.repos.map((r) => `${r.owner}/${r.name}`));
    /** @param {string} key @returns {boolean} */
    const keepGitLab = (key) => gitlabRepos.has(key) || (!unionRepos.has(key) && glJobs.has(key));
    /**
     * Keep GitLab's own jobs: its API is separate from GitHub's, so they stay under their
     * project even when GitHub has nothing to poll, is paused, or a repo fails.
     * @param {Record<string, Job[]>} jobs
     * @returns {Record<string, Job[]>}
     */
    const withGitLab = (jobs) => {
      for (const key of Object.keys(jobs)) if (keepGitLab(key) && !glJobs.has(key)) delete jobs[key];
      for (const [key, list] of glJobs) if (keepGitLab(key)) jobs[key] = list;
      return jobs;
    };
    const repos = state.repos.filter((r) => r.targetIds.some((id) => !gitlab.has(id)));
    if (!repos.length) {
      // No GitHub-served targets: drop their old jobs but keep GitLab's.
      state.jobs = withGitLab({});
      trackEstimates();
      recordFinished();
      return;
    }
    if (state.github.pausedUntil && now() < state.github.pausedUntil) {
      // Still rate limited: GitHub keeps its last list, and GitLab (another API) keeps updating.
      // A new object, as every other change to the list: what is sent to the page goes by it.
      state.jobs = withGitLab({ ...state.jobs });
      return;
    }
    state.github.pausedUntil = null;

    // Each repo stands alone: one that fails keeps its last good jobs and is named in a warning.
    /** @type {{ name: string, error: string }[]} */
    const failed = [];
    /** @type {RateLimited | null} */
    let limited = null;
    askedUrls = new Set();
    listedRuns = new Set();
    const results = await limit(repos, 3, async (r) => {
      const key = `${r.owner}/${r.name}`;
      if (limited) return [key, state.jobs[key] ?? []];
      try {
        /** @type {Map<string, string>} */
        const labelToTarget = new Map(
          state.targets
            .filter((t) => r.targetIds.includes(t.id))
            .map((t) => /** @type {[string, string]} */ ([t.label, t.id])),
        );
        const jobs = /** @type {Job[]} */ (
          (await repoJobs(r))
            .map((j) => {
              const label = j.labels.find((l) => labelToTarget.has(l));
              return label ? { ...j, label, targetId: /** @type {string} */ (labelToTarget.get(label)) } : null;
            })
            .filter(Boolean)
        );
        return [key, jobs];
      } catch (e) {
        if (e instanceof RateLimited) limited = e;
        else
          failed.push({
            name: r.name,
            error: String(/** @type {{ message?: unknown } | null | undefined} */ (e)?.message ?? e),
          });
        return [key, state.jobs[key] ?? []];
      }
    });
    state.jobs = withGitLab(Object.fromEntries(results));
    // A clean pass saw everything still in use: forget runs GitHub no longer lists and URLs no longer asked for.
    if (!limited && !failed.length) {
      for (const id of jobCache.keys()) if (!listedRuns.has(id)) jobCache.delete(id);
      for (const url of etags.keys()) if (!askedUrls.has(url)) etags.delete(url);
    }
    const base = { ...state.github, checkedAt: now() };
    if (limited)
      state.github = {
        ...base,
        ok: false,
        error: pausedMessage(/** @type {RateLimited} */ (limited).until),
        warning: null,
      };
    else if (failed.length === repos.length)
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

  /** @type {Record<string, ReturnType<typeof setTimeout> | undefined>} */
  const timers = {};
  let stopped = false;
  /**
   * @param {string} key
   * @param {() => number} ms
   * @param {() => Promise<void>} fn
   * @returns {() => Promise<void>}
   */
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
    const strained = state.targets.some(
      (t) => t.vitals && /** @type {number} */ (t.vitals.load) / /** @type {number} */ (t.vitals.cpus) > 2,
    );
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
