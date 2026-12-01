// Demo data: a fictional two-node cluster and a month of history, so Pitwall can be tried
// (and screenshotted) without a cluster or a GitHub login. Deterministic for a given time.
//   Browser: npm run demo        App: PITWALL_DEMO=1 (or PITWALL_DEMO=insights)

const MIN = 60_000,
  HOUR = 3600_000,
  DAY = 864e5;
const iso = (ms) => new Date(ms).toISOString();

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const REPOS = ["acme/webshop", "acme/api", "acme/docs"];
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
const BRANCHES = ["main", "main", "checkout-redesign", "fix/cart-rounding", "deps/weekly", "search-filters"];
const TITLES = [
  "Speed up the product grid",
  "Fix rounding in cart totals",
  "Weekly dependency updates",
  "Add filters to search",
  "Retry flaky payment webhook",
  "Tidy the pricing page",
];

/** Split a job's time across its steps, heaviest in the middle-late steps. */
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

function job(id, repo, def, { created, waitMs, runMs, status, conclusion, runner, branch, title, sha, failAt, upTo }) {
  const started = status === "queued" ? null : created + waitMs;
  const completed = status === "completed" ? started + runMs : null;
  return {
    id,
    runId: 9000 + Math.floor(id / 3),
    name: def.name,
    workflow: "CI",
    title,
    branch,
    sha,
    attempt: 1,
    event: branch === "main" ? "push" : "pull_request",
    actor: "dev",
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
        : stepTimes(def, runMs, status === "completed" ? (failAt >= 0 ? failAt + 1 : def.steps.length) : upTo, failAt),
  };
}

export function demoState(now) {
  const r = rng(42);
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
  // Three running (two on the Pi, one on the second node) and three queued.
  const run = (repo, n, ago, upTo, runner, b) =>
    jobs[repo].push(
      job(id++, repo, JOBS[repo][n], {
        created: now - ago - 2 * MIN,
        waitMs: 2 * MIN,
        runMs: JOBS[repo][n].mins * MIN,
        status: "in_progress",
        upTo,
        runner,
        branch: BRANCHES[b],
        title: TITLES[b],
        sha: `c${id}`,
      }),
    );
  run("acme/webshop", 1, 9 * MIN, 5, "pi-k3s-runner-7xk2p", 2);
  run("acme/api", 0, 4 * MIN, 4, "pi-k3s-runner-m4qzt", 0);
  run("acme/webshop", 0, 2 * MIN, 3, "pi-k3s-runner-c9d8h", 3);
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
  queue("acme/api", 1, 5 * MIN, 0);
  queue("acme/webshop", 1, 3 * MIN, 3);
  queue("acme/docs", 0, 1 * MIN, 4);
  for (const k of REPOS) jobs[k].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const repos = REPOS.map((full) => ({
    owner: "acme",
    name: full.split("/")[1],
    url: `https://github.com/${full}`,
    targetIds: ["demo"],
  }));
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

export function demoHistory(now) {
  const r = rng(7);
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
      const rec = (result, at) => ({
        id: id++,
        repo,
        name: def.name,
        branch: BRANCHES[Math.floor(r() * BRANCHES.length)],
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
