// @ts-check
// Demo data: a fictional two-node cluster and a month of history, so Pitwall can be tried
// (and screenshotted) without a cluster or a GitHub login. Deterministic for a given time.
//   Browser: npm run demo        App: PITWALL_DEMO=1 (or PITWALL_DEMO=insights)

import { authorOf } from "./authors.js";

const MIN = 60_000,
  HOUR = 3600_000,
  DAY = 864e5;
/** @param {number} ms @returns {string} */
const iso = (ms) => new Date(ms).toISOString();

/** @param {number} seed @returns {() => number} */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const REPOS = ["acme/webshop", "acme/api", "acme/docs"];
/**
 * One kind of job the demo cluster runs.
 * @typedef {Object} JobDef
 * @property {string} name
 * @property {number} mins
 * @property {string[]} steps
 */

/** @type {Record<string, JobDef[]>} */
const JOBS = {
  "acme/webshop": [
    {
      name: "Unit tests",
      mins: 6,
      steps: ["Set up job", "actions/checkout", "Install dependencies", "Run unit tests"],
    },
    {
      name: "Browser tests (Chromium)",
      mins: 14,
      steps: [
        "Set up job",
        "actions/checkout",
        "Install dependencies",
        "Install Chromium",
        "Build the site",
        "Run browser tests",
        "Upload report",
      ],
    },
  ],
  "acme/api": [
    {
      name: "Build and test",
      mins: 9,
      steps: ["Set up job", "actions/checkout", "actions/setup-go", "Build", "Run tests", "Integration tests"],
    },
    {
      name: "Container image",
      mins: 11,
      steps: ["Set up job", "actions/checkout", "Set up Buildx", "Build image", "Scan image"],
    },
  ],
  "acme/docs": [
    {
      name: "Build site",
      mins: 3,
      steps: ["Set up job", "actions/checkout", "Install dependencies", "Build site", "Check links"],
    },
  ],
};
const BRANCHES = [
  "main",
  "main",
  "checkout-redesign",
  "claude/fix-cart-rounding",
  "renovate/weekly",
  "copilot/search-filters",
];
/** Who pushes each branch: people, an agent under a person's account, a bot, an agent's own app. */
/** @type {Record<string, { login: string, type: string }>} */
const ACTORS = {
  "claude/fix-cart-rounding": { login: "dev", type: "User" },
  "renovate/weekly": { login: "renovate[bot]", type: "Bot" },
  "copilot/search-filters": { login: "copilot-swe-agent[bot]", type: "Bot" },
};
const TITLES = [
  "Speed up the product grid",
  "Fix rounding in cart totals",
  "Weekly dependency updates",
  "Add filters to search",
  "Retry flaky payment webhook",
  "Tidy the pricing page",
];

/** Split a job's time across its steps, heaviest in the middle-late steps. */
/**
 * @param {JobDef} def
 * @param {number} totalMs
 * @param {number} [upTo]
 * @param {number} [failAt]
 * @returns {{ name: string, status: string, conclusion: string | null, ms: number | null, at?: string }[]}
 */
function stepTimes(def, totalMs, upTo = def.steps.length, failAt = -1) {
  const weights = def.steps.map((_, i) => (i < 2 ? 0.03 : i === def.steps.length - 2 ? 0.5 : 0.2));
  const sum = weights.reduce((a, b) => a + b, 0);
  return def.steps.map((name, i) => ({
    name,
    status: i < upTo ? "completed" : i === upTo ? "in_progress" : "pending",
    conclusion: i < upTo ? (i === failAt ? "failure" : "success") : null,
    ms: i < upTo ? Math.round((totalMs * weights[i]) / sum) : null,
  }));
}

/**
 * One demo job, in the poller's shape.
 * @param {number} id
 * @param {string} repo
 * @param {JobDef} def
 * @param {{ created: number, waitMs: number, runMs: number, status: string, conclusion?: string | null, runner?: string | null, branch: string, title: string, sha: string, failAt?: number, upTo?: number }} opts
 */
function job(id, repo, def, { created, waitMs, runMs, status, conclusion, runner, branch, title, sha, failAt, upTo }) {
  const started = status === "queued" ? null : created + waitMs;
  const completed = status === "completed" && started !== null ? started + runMs : null;
  return {
    id,
    // Waiting pushes are their own runs: a run has one author, and the queue tags each push with it.
    runId: status === "queued" ? 9000 + id : 9000 + Math.floor(id / 3),
    name: def.name,
    workflow: "CI",
    title,
    branch,
    sha,
    attempt: 1,
    event: branch === "main" ? "push" : "pull_request",
    actor: (ACTORS[branch] ?? { login: "dev" }).login,
    author: authorOf({ ...(ACTORS[branch] ?? { login: "dev", type: "User" }), branch }),
    labels: ["pi-k3s"],
    label: "pi-k3s",
    targetId: "demo",
    status,
    conclusion: conclusion ?? null,
    createdAt: iso(created),
    startedAt: started && iso(started),
    completedAt: completed && iso(completed),
    runner: runner ?? null,
    url: `https://github.com/${repo}/actions`,
    steps:
      status === "queued"
        ? []
        : stepTimes(
            def,
            runMs,
            status === "completed" ? ((failAt ?? -1) >= 0 ? (failAt ?? 0) + 1 : def.steps.length) : upTo,
            failAt,
          ),
  };
}

/** @param {number} now */
export function demoState(now) {
  const r = rng(42);
  /** @type {Record<string, any[]>} */
  const jobs = Object.fromEntries(REPOS.map((k) => [k, []]));
  let id = 5000;
  // Finished jobs over the last 6 hours.
  for (let t = now - 6 * HOUR; t < now - 25 * MIN; t += (8 + r() * 14) * MIN) {
    const repo = REPOS[Math.floor(r() * 2.4)];
    const def = JOBS[repo][Math.floor(r() * JOBS[repo].length)];
    const fail = r() < 0.2;
    const i = Math.floor(r() * BRANCHES.length);
    jobs[repo].push(
      job(id++, repo, def, {
        created: t,
        waitMs: (0.5 + r() * 4) * MIN,
        runMs: def.mins * MIN * (0.85 + r() * 0.4),
        status: "completed",
        conclusion: fail ? "failure" : "success",
        failAt: fail ? def.steps.length - 2 : -1,
        branch: BRANCHES[i],
        title: TITLES[i],
        sha: `c${id}`,
      }),
    );
  }
  // Three running (two on the Pi, one on the second node) and three queued. Each runs at its own
  // pace (steps slower or quicker than usual) so the ghost of its best run has something to show.
  /**
   * @param {string} repo
   * @param {number} n
   * @param {number} ago
   * @param {number} upTo
   * @param {string} runner
   * @param {number} b
   * @param {Record<string, number>} [pace]
   */
  const run = (repo, n, ago, upTo, runner, b, pace = {}) => {
    const j = job(id++, repo, JOBS[repo][n], {
      created: now - ago - 2 * MIN,
      waitMs: 2 * MIN,
      runMs: JOBS[repo][n].mins * MIN,
      status: "in_progress",
      upTo,
      runner,
      branch: BRANCHES[b],
      title: TITLES[b],
      sha: `c${id}`,
    });
    let at = now - ago;
    for (const [k, s] of j.steps.entries()) {
      if (s.status === "completed") s.ms = Math.round((s.ms ?? 0) * (pace[k] ?? pace.all ?? 1));
      if (s.status !== "pending") s.at = iso(at);
      at += s.ms ?? 0;
    }
    jobs[repo].push(j);
  };
  run("acme/webshop", 1, 9 * MIN, 5, "pi-k3s-runner-7xk2p", 2, { all: 0.8, 3: 1.4 });
  run("acme/api", 0, 4 * MIN, 4, "pi-k3s-runner-m4qzt", 0, { 3: 1.5 });
  run("acme/webshop", 0, 2 * MIN, 3, "pi-k3s-runner-c9d8h", 3, { all: 0.42 });
  /**
   * @param {string} repo
   * @param {number} n
   * @param {number} ago
   * @param {number} b
   */
  const queue = (repo, n, ago, b) =>
    jobs[repo].push(
      job(id++, repo, JOBS[repo][n], {
        created: now - ago,
        waitMs: 0,
        runMs: 0,
        status: "queued",
        branch: BRANCHES[b],
        title: TITLES[b],
        sha: `c${id}`,
      }),
    );
  queue("acme/api", 1, 5 * MIN, 5);
  queue("acme/webshop", 1, 3 * MIN, 3);
  queue("acme/docs", 0, 1 * MIN, 4);
  for (const k of REPOS) jobs[k].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const repos = REPOS.map((full) => ({
    owner: "acme",
    name: full.split("/").at(-1),
    url: `https://github.com/${full}`,
    targetIds: ["demo"],
  }));
  /**
   * @param {string} name
   * @param {string} repo
   * @param {string} node
   * @param {number} ago
   * @param {number} cpuM
   * @param {number} mem
   */
  const pod = (name, repo, node, ago, cpuM, mem) => ({
    name,
    repo,
    phase: "Running",
    node,
    startedAt: iso(now - ago),
    usage: { cpuM, mem },
  });
  return {
    targets: [
      {
        id: "demo",
        name: "garage",
        label: "pi-k3s",
        hosts: ["garage-pi.local", "garage-pi"],
        slotsPerNode: null,
        ok: true,
        error: null,
        checkedAt: now - 4000,
        host: "garage-pi.local",
        runnerCpuM: 1200,
        runnerRequests: REPOS.map((repo) => ({ repo, cpuM: 1200, mem: 2 * 2 ** 30 })),
        repos,
        nodes: [
          {
            name: "garage-pi",
            cpuM: 4000,
            mem: 8 * 2 ** 30,
            ready: true,
            control: true,
            arch: "arm64",
            schedulable: true,
            usage: { cpuM: 2900, mem: 4.1 * 2 ** 30 },
          },
          {
            name: "attic-nuc",
            cpuM: 8000,
            mem: 16 * 2 ** 30,
            ready: true,
            control: false,
            arch: "amd64",
            schedulable: true,
            usage: { cpuM: 1300, mem: 3.2 * 2 ** 30 },
          },
        ],
        pods: [
          pod("pi-k3s-runner-7xk2p", "webshop", "garage-pi", 9 * MIN, 1180, 1.4 * 2 ** 30),
          pod("pi-k3s-runner-m4qzt", "api", "garage-pi", 4 * MIN, 960, 0.8 * 2 ** 30),
          pod("pi-k3s-runner-c9d8h", "webshop", "attic-nuc", 2 * MIN, 1090, 0.6 * 2 ** 30),
        ],
        vitals: {
          hostname: "garage-pi",
          load: 3.4,
          cpus: 4,
          tempMilliC: 58000,
          memTotal: 8 * 2 ** 30,
          memAvailable: 3.9 * 2 ** 30,
          uptime: 900000,
          throttled: "0x0",
          k3sRestarts: 1,
          freqKHz: 2400000,
          disk: [116e9, 61e9],
          swap: [2 * 2 ** 30, 0.3 * 2 ** 30],
        },
      },
    ],
    github: { ok: true, error: null, warning: null, checkedAt: now - 6000, rateRemaining: 4720, pausedUntil: null },
    repos,
    jobs,
    now,
    demo: true,
  };
}

/** @param {number} now */
export function demoHistory(now) {
  const r = rng(7);
  /** @type {any[]} */
  const out = [];
  let id = 100;
  for (let d = 29; d >= 0; d--) {
    const dayStart = new Date(now - d * DAY).setHours(0, 0, 0, 0);
    const n = 5 + Math.floor(r() * 9);
    for (let k = 0; k < n; k++) {
      const repo = REPOS[Math.floor(r() * 2.6)];
      const defs = JOBS[repo];
      const def = defs[Math.floor(r() * defs.length)];
      const hour = 9 + Math.floor(r() * 10) + (r() < 0.15 ? 4 : 0);
      const created = dayStart + hour * HOUR + r() * HOUR;
      if (created > now - 30 * MIN) continue;
      // Waits are worst mid-afternoon; browser tests got slower in the recent half.
      const waitMs = (1 + r() * 3 + (hour >= 14 && hour <= 16 ? 6 * r() : 0)) * MIN;
      const slower = def.name.startsWith("Browser") && d < 15 ? 1.3 : 1;
      const runMs = def.mins * MIN * (0.85 + r() * 0.3) * slower;
      const flaky = def.name.startsWith("Browser") && r() < 0.18;
      const fail = flaky || r() < (d < 15 ? 0.1 : 0.16);
      const sha = `h${id}`;
      /**
       * @param {string} result
       * @param {number} at
       * @param {string} [branch]
       */
      const rec = (result, at, branch = BRANCHES[Math.floor(r() * BRANCHES.length)]) => ({
        id: id++,
        repo,
        name: def.name,
        branch,
        author: authorOf({ ...(ACTORS[branch] ?? { login: "dev", type: "User" }), branch }),
        sha,
        target: "demo",
        attempt: 1,
        result,
        failed: result === "failure" ? def.steps[def.steps.length - 2] : null,
        created: at,
        started: at + waitMs,
        completed: at + waitMs + runMs,
        steps: stepTimes(def, runMs).map((s) => [s.name, s.ms]),
        cpuAvg: Math.round(700 + def.mins * 35 + r() * 200),
        cpuPeak: Math.round(1300 + r() * 300),
        memPeak: Math.round((0.5 + def.mins / 12 + r() * 0.3) * 2 ** 30),
      });
      out.push(rec(fail ? "failure" : "success", created));
      if (flaky) out.push(rec("success", created + 40 * MIN)); // re-run on the same commit passes
    }
  }
  return [...out, ...demoPushes(now)];
}

/**
 * Busier traffic on top of the jobs above, so a replayed day looks like a real one: each push
 * starts all of its repo's jobs at once, the weekly dependency bot opens a burst of pull
 * requests mid-morning, and the jobs go through the garage's nine bays in arrival order, so
 * the queue really grows and drains.
 */
/** @param {number} now */
function demoPushes(now) {
  const r = rng(23);
  /** @type {any[]} */
  const out = [];
  let id = 100_000;
  for (let d = 29; d >= 0; d--) {
    const dayStart = new Date(now - d * DAY).setHours(0, 0, 0, 0);
    const weekend = [0, 6].includes(new Date(dayStart).getDay());
    /** @type {{ at: number, repo: string, b: number }[]} */
    const pushes = [];
    const n = weekend ? 2 + Math.floor(r() * 4) : 9 + Math.floor(r() * 8);
    for (let k = 0; k < n; k++) {
      // Most pushes come in working hours, with a rush after lunch.
      const hour = r() < 0.35 ? 13 + r() * 3 : 8.5 + r() * 10;
      pushes.push({
        at: dayStart + hour * HOUR,
        repo: REPOS[Math.floor(r() * 2.6)],
        b: Math.floor(r() * BRANCHES.length),
      });
    }
    if (!weekend && r() < 0.7) {
      const at = dayStart + (10 + r()) * HOUR;
      for (let k = 0; k < 8; k++) pushes.push({ at: at + k * 8000, repo: REPOS[k % 3], b: 4 });
    }
    const jobs = pushes.flatMap((p) => {
      const sha = `p${id++}`;
      return JOBS[p.repo].map((def) => ({ ...p, def, sha }));
    });
    jobs.sort((a, b) => a.at - b.at);
    const bays = Array.from({ length: 9 }, () => 0);
    for (const j of jobs) {
      const bay = bays.indexOf(Math.min(...bays));
      const started = Math.max(j.at, bays[bay]) + (20 + r() * 25) * 1000; // a runner picks it up
      // Like the jobs above: browser tests got slower in the recent half, so Insights tells one story.
      const slower = j.def.name.startsWith("Browser") && d < 15 ? 1.3 : 1;
      const runMs = j.def.mins * MIN * (0.8 + r() * 0.4) * slower;
      bays[bay] = started + runMs;
      if (started + runMs > now - MIN) continue;
      const flaky = j.def.name.startsWith("Browser") && r() < 0.15;
      const result = flaky || r() < 0.08 ? "failure" : r() < 0.03 ? "cancelled" : "success";
      out.push({
        id: id++,
        repo: j.repo,
        name: j.def.name,
        branch: BRANCHES[j.b],
        author: authorOf({ ...(ACTORS[BRANCHES[j.b]] ?? { login: "dev", type: "User" }), branch: BRANCHES[j.b] }),
        sha: j.sha,
        target: "demo",
        attempt: 1,
        result,
        failed: result === "failure" ? j.def.steps[j.def.steps.length - 2] : null,
        created: Math.round(j.at),
        started: Math.round(started),
        completed: Math.round(started + runMs),
        steps: stepTimes(j.def, runMs).map((s) => [s.name, s.ms]),
        cpuAvg: Math.round(700 + j.def.mins * 35 + r() * 200),
        cpuPeak: Math.round(1300 + r() * 300),
        memPeak: Math.round((0.5 + j.def.mins / 12 + r() * 0.3) * 2 ** 30),
      });
    }
  }
  return out;
}

/**
 * A week of the garage Pi's health, one sample a minute (see health.js): busy working hours,
 * quiet nights, a hot afternoon that throttled it, a brown-out, and a k3s restart.
 */
/** @param {number} now @param {number} [days] */
export function demoHealth(now, days = 7) {
  const r = rng(11);
  /** @type {any[]} */
  const out = [];
  const end = Math.floor(now / MIN) * MIN;
  let restarts = 0,
    busy = 0;
  for (let t = end - days * DAY; t <= end; t += MIN) {
    const d = new Date(t);
    const hour = d.getHours() + d.getMinutes() / 60;
    const ago = (end - t) / DAY;
    // Jobs come in bursts during the working day; each burst keeps the bays busy for a while.
    const day = hour >= 8.5 && hour <= 19.5 && d.getDay() % 6 !== 0;
    if (busy > 0) busy--;
    else if (r() < (day ? 0.035 : 0.004)) busy = 6 + Math.floor(r() * 18);
    // The last half hour matches the live demo: three runner pods busy.
    const runners = ago < 30 / 1440 ? 3 : busy ? 1 + Math.floor(r() * (day ? 3 : 1.5)) : 0;
    const hot = ago > 2.2 && ago < 2.32; // one long afternoon of back-to-back builds
    const cpu = Math.min(1, 0.04 + r() * 0.04 + runners * (0.2 + r() * 0.08) + (hot ? 0.35 : 0));
    const temp = 41 + cpu * 33 + (day ? 2 : 0) + r() * 1.5 + (hot ? 6 : 0);
    const soft = temp >= 80;
    const under = (ago > 4.6 && ago < 4.603) || (runners >= 3 && ago > 0.05 && r() < 0.02);
    if (Math.abs(ago - 4.6) < 0.5 / 1440) restarts++;
    const sample = {
      t,
      target: "demo",
      load: Math.round((cpu * 1.15 + runners * 0.08 + r() * 0.1) * 100) / 100,
      mem: Math.round((0.32 + runners * 0.11 + r() * 0.03) * 100) / 100,
      temp: Math.round(temp * 10) / 10,
      under,
      capped: soft,
      throttled: soft && temp > 81.5,
      soft,
      restarts: restarts + 1,
      cpu: Math.round(cpu * 100) / 100,
      freq: soft ? (temp > 81.5 ? 1500 : 1800) : cpu > 0.15 ? 2400 : 1500,
      disk: Math.round((0.48 + (days - ago) * 0.006 - (ago < 1.4 ? 0.04 : 0)) * 1000) / 1000,
      swap: Math.round((0.05 + (runners >= 3 ? 0.1 : 0) + r() * 0.02) * 100) / 100,
      rx: Math.round(runners ? (2e6 + r() * 9e6) * runners : 4e3 + r() * 2e4),
      tx: Math.round(runners ? (2e5 + r() * 1.2e6) * runners : 2e3 + r() * 8e3),
      rd: Math.round(runners ? (1e6 + r() * 6e6) * runners : r() * 5e4),
      wr: Math.round(runners ? (3e6 + r() * 1.4e7) * runners : 2e4 + r() * 6e4),
      runners,
      runnerCpu: Math.round(runners * (700 + r() * 500)),
      runnerMem: Math.round(runners * (0.6 + r() * 0.5) * 2 ** 30),
    };
    out.push(sample);
  }
  return out;
}

export const demoConfig = () => ({
  targets: [
    {
      id: "demo",
      name: "garage",
      hosts: ["garage-pi.local", "garage-pi"],
      label: "pi-k3s",
      slotsPerNode: null,
      enabled: true,
    },
  ],
});
export const demoLog = () =>
  [
    "##[group]Run npm run test:browser",
    "[command]/usr/bin/npm run test:browser",
    "##[endgroup]",
    "  ✓ adds an item to the cart (1.2s)",
    "  ✓ applies a discount code (0.9s)",
    "  ✗ shows the rounded total at checkout (5.0s)",
    '    Timed out waiting for selector "[data-test=total]"',
    "##[error]1 of 14 browser tests failed.",
    "##[error]Process completed with exit code 1.",
  ].join("\n");
