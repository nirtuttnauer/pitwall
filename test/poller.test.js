import assert from "node:assert/strict";
import { test } from "node:test";
import { bytes, cpuM, createPoller } from "../src/poller.js";
import { apiJob, apiRun, fakeGitHub, jobsPath, pullsPath, runsPath, snapshot, T0 } from "./helpers.js";

const target = (over = {}) => ({
  id: "t1",
  name: "Pi",
  hosts: ["my-pi"],
  label: "pi-k3s",
  slotsPerNode: null,
  enabled: true,
  ...over,
});

function setup({ routes, config = { targets: [target()] }, snap = snapshot(), clock = { t: T0 } } = {}) {
  const gh = fakeGitHub(routes);
  let cfg = config;
  const poller = createPoller({
    piSnapshot: async (hosts) => {
      if (typeof snap === "function") return snap(hosts);
      return { host: hosts[0], stdout: snap };
    },
    ghToken: async () => "test-token\n",
    getConfig: () => cfg,
    fetch: gh.fetch,
    now: () => clock.t,
  });
  return { poller, gh, clock, setConfig: (c) => (cfg = c) };
}

test("Kubernetes quantities", () => {
  assert.equal(cpuM("1200m"), 1200);
  assert.equal(cpuM("4"), 4000);
  assert.equal(Math.round(cpuM("2647110418n")), 2647);
  assert.equal(bytes("1Gi"), 2 ** 30);
  assert.equal(bytes("8007276Ki"), 8007276 * 1024);
  assert.ok(Number.isNaN(cpuM(undefined)));
});

test("reads the cluster: nodes, runner request, repos, pods", async () => {
  const { poller } = setup({
    routes: { [runsPath("acme/app")]: { workflow_runs: [] } },
    snap: snapshot({
      pods: [
        { name: "r-1", repo: "acme/app", node: "n1" },
        { name: "r-2", repo: "acme/app", node: null, phase: "Pending" },
      ],
    }),
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.equal(t.host, "my-pi");
  assert.equal(t.runnerCpuM, 1200);
  assert.deepEqual(t.runnerRequests, [{ repo: "acme/app", cpuM: 1200, mem: null }]);
  assert.deepEqual(
    t.nodes.map((n) => [n.name, n.cpuM, n.ready, n.control]),
    [["n1", 4000, true, true]],
  );
  assert.equal(Math.round(t.nodes[0].usage.cpuM), 2000);
  assert.deepEqual(
    t.pods.map((p) => [p.name, p.node]),
    [
      ["r-1", "n1"],
      ["r-2", null],
    ],
  );
  assert.deepEqual(
    poller.state.repos.map((r) => [r.name, r.targetIds]),
    [["app", ["t1"]]],
  );
});

test("org-level and malformed scale sets are skipped, not turned into a repo named undefined", async () => {
  const snap = JSON.parse(snapshot({ repos: ["acme/app"] }));
  snap.ars.items.push(
    {
      metadata: { namespace: "arc-acme" },
      spec: { githubConfigUrl: "https://github.com/acme", template: { spec: {} } },
    },
    { metadata: { namespace: "arc-broken" }, spec: { githubConfigUrl: "not a url", template: { spec: {} } } },
  );
  const { poller } = setup({
    routes: { [runsPath("acme/app")]: { workflow_runs: [] } },
    snap: JSON.stringify(snap),
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.deepEqual(
    t.repos.map((r) => `${r.owner}/${r.name}`),
    ["acme/app"],
  );
  assert.deepEqual(
    t.runnerRequests.map((r) => r.repo),
    ["acme/app"],
  );
  assert.deepEqual(
    poller.state.repos.map((r) => r.name),
    ["app"],
  );
});

test("keeps only jobs with the target's label, tagged with the target", async () => {
  const { poller } = setup({
    routes: {
      [runsPath("acme/app")]: { workflow_runs: [apiRun(1)] },
      [jobsPath("acme/app", 1)]: {
        jobs: [apiJob(11), apiJob(12, { labels: ["macos-26"] }), apiJob(13, { labels: ["self-hosted", "pi-k3s"] })],
      },
    },
  });
  await poller.pollOnce();
  const jobs = poller.state.jobs["acme/app"];
  assert.deepEqual(jobs.map((j) => j.id).sort(), [11, 13]);
  assert.ok(jobs.every((j) => j.targetId === "t1" && j.label === "pi-k3s"));
  assert.equal(poller.state.github.ok, true);
});

test("tags each job with who is behind its run: a person, a bot or an AI agent", async () => {
  const run = (id, over) => ({ ...apiRun(id), ...over });
  const { poller } = setup({
    routes: {
      [runsPath("acme/app")]: {
        workflow_runs: [
          run(1, { actor: { login: "dev", type: "User" } }),
          run(2, { actor: { login: "dependabot[bot]", type: "Bot" }, head_branch: "dependabot/npm/vite" }),
          run(3, { actor: { login: "copilot-swe-agent[bot]", type: "Bot" }, head_branch: "copilot/fix-1" }),
          run(4, { actor: { login: "dev", type: "User" }, head_branch: "claude/tidy-x1" }),
          run(5, {
            actor: { login: "dev", type: "User" },
            head_branch: "fix-x",
            head_commit: { message: "Fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>" },
          }),
          // The same trailer on main is a person merging the agent's pull request.
          run(6, {
            actor: { login: "dev", type: "User" },
            head_branch: "main",
            head_commit: { message: "Fix (#5)\n\nCo-Authored-By: Claude <noreply@anthropic.com>" },
          }),
        ],
      },
      [jobsPath("acme/app", 1)]: { jobs: [apiJob(11)] },
      [jobsPath("acme/app", 2)]: { jobs: [apiJob(21)] },
      [jobsPath("acme/app", 3)]: { jobs: [apiJob(31)] },
      [jobsPath("acme/app", 4)]: { jobs: [apiJob(41)] },
      [jobsPath("acme/app", 5)]: { jobs: [apiJob(51)] },
      [jobsPath("acme/app", 6)]: { jobs: [apiJob(61)] },
    },
  });
  await poller.pollOnce();
  const by = Object.fromEntries(poller.state.jobs["acme/app"].map((j) => [j.id, [j.author.kind, j.author.name]]));
  assert.deepEqual(by, {
    11: ["human", "dev"],
    21: ["bot", "Dependabot"],
    31: ["agent", "Copilot"],
    41: ["agent", "Claude"],
    51: ["agent", "Claude"],
    61: ["human", "dev"],
  });
});

test("tidies step names and drops cleanup steps", async () => {
  const steps = [
    { name: "Set up job", status: "completed", conclusion: "success" },
    {
      name: "Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      status: "completed",
      conclusion: "success",
    },
    { name: "Post Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1", status: "pending", conclusion: null },
    { name: "Complete job", status: "pending", conclusion: null },
  ];
  const { poller } = setup({
    routes: {
      [runsPath("acme/app")]: { workflow_runs: [apiRun(1)] },
      [jobsPath("acme/app", 1)]: { jobs: [apiJob(11, { steps })] },
    },
  });
  await poller.pollOnce();
  assert.deepEqual(
    poller.state.jobs["acme/app"][0].steps.map((s) => s.name),
    ["Set up job", "actions/checkout"],
  );
});

test("second poll reuses ETags and never refetches a finished run's jobs", async () => {
  const { poller, gh } = setup({
    routes: {
      [runsPath("acme/app")]: { workflow_runs: [apiRun(1, "completed"), apiRun(2, "in_progress")] },
      [jobsPath("acme/app", 1)]: { jobs: [apiJob(11)] },
      [jobsPath("acme/app", 2)]: { jobs: [apiJob(21, { status: "in_progress" })] },
      [pullsPath("acme/app")]: [],
    },
  });
  await poller.pollOnce();
  const first = gh.calls.length;
  await poller.pollOnce();
  const second = gh.calls.slice(first);
  assert.deepEqual(
    second.map((c) => c.path).sort(),
    [jobsPath("acme/app", 2), runsPath("acme/app"), pullsPath("acme/app")].sort(),
  );
  assert.ok(
    second.every((c) => c.headers["If-None-Match"]),
    "conditional requests",
  );
  assert.equal(poller.state.jobs["acme/app"].length, 2, "served from cache on 304");
});

test("one failing repo keeps its last jobs and is named in a warning", async () => {
  let broken = false;
  const { poller } = setup({
    snap: snapshot({ repos: ["acme/app", "acme/web"] }),
    routes: {
      [runsPath("acme/app")]: { workflow_runs: [apiRun(1)] },
      [jobsPath("acme/app", 1)]: { jobs: [apiJob(11)] },
      [runsPath("acme/web")]: (res) =>
        broken
          ? res(500, {}, { "x-ratelimit-remaining": "4000" })
          : res(200, { workflow_runs: [apiRun(5)] }, { "x-ratelimit-remaining": "4000" }),
      [jobsPath("acme/web", 5)]: { jobs: [apiJob(51)] },
    },
  });
  await poller.pollOnce();
  assert.equal(poller.state.jobs["acme/web"].length, 1);
  broken = true;
  await poller.pollOnce();
  assert.equal(poller.state.github.ok, true);
  assert.match(poller.state.github.warning, /web/);
  assert.equal(poller.state.jobs["acme/web"].length, 1, "last good jobs kept");
  assert.equal(poller.state.jobs["acme/app"].length, 1);
});

test("every repo failing is an error, not a warning", async () => {
  const { poller } = setup({ routes: { [runsPath("acme/app")]: (res) => res(500, {}, {}) } });
  await poller.pollOnce();
  assert.equal(poller.state.github.ok, false);
  assert.match(poller.state.github.error, /GitHub 500/);
});

test("a rate limit pauses polling until it resets", async () => {
  const reset = T0 + 20 * 60_000;
  let limited = true;
  const { poller, gh, clock } = setup({
    routes: {
      [runsPath("acme/app")]: (res) =>
        limited
          ? res(
              403,
              { message: "API rate limit exceeded" },
              { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset / 1000) },
            )
          : res(200, { workflow_runs: [] }, { "x-ratelimit-remaining": "4999" }),
    },
  });
  await poller.pollOnce();
  assert.equal(poller.state.github.ok, false);
  assert.equal(poller.state.github.pausedUntil, reset);
  assert.match(poller.state.github.error, /try again at/);

  const before = gh.calls.length;
  clock.t = T0 + 5 * 60_000;
  await poller.pollOnce();
  assert.equal(gh.calls.length, before, "no requests while paused");

  limited = false;
  clock.t = reset + 1000;
  await poller.pollOnce();
  assert.equal(poller.state.github.ok, true);
  assert.equal(poller.state.github.pausedUntil, null);
});

test("an unreachable target reports its SSH error and keeps the others working", async () => {
  const { poller } = setup({
    config: { targets: [target(), target({ id: "t2", name: "Shed", hosts: ["shed"] })] },
    snap: (hosts) => {
      if (hosts[0] === "shed") throw new Error("shed: ssh: connect to host shed port 22: No route to host");
      return { host: hosts[0], stdout: snapshot() };
    },
    routes: { [runsPath("acme/app")]: { workflow_runs: [] } },
  });
  await poller.pollOnce();
  const [pi, shed] = poller.state.targets;
  assert.equal(pi.ok, true);
  assert.equal(shed.ok, false);
  assert.match(shed.error, /No route to host/);
});

test("disabled targets are skipped; removing every target clears jobs", async () => {
  const { poller, setConfig } = setup({
    routes: {
      [runsPath("acme/app")]: { workflow_runs: [apiRun(1)] },
      [jobsPath("acme/app", 1)]: { jobs: [apiJob(11)] },
    },
  });
  await poller.pollOnce();
  assert.equal(poller.state.jobs["acme/app"].length, 1);
  setConfig({ targets: [target({ enabled: false })] });
  await poller.pollOnce();
  assert.deepEqual(poller.state.targets, []);
  assert.deepEqual(poller.state.jobs, {});
});

test("a re-run reopens a finished run instead of serving it from cache", async () => {
  const routes = {
    [runsPath("acme/app")]: { workflow_runs: [{ ...apiRun(1), run_attempt: 1 }] },
    [jobsPath("acme/app", 1)]: { jobs: [apiJob(11, { conclusion: "failure" })] },
  };
  const { poller } = setup({ routes });
  await poller.pollOnce();
  assert.equal(poller.state.jobs["acme/app"][0].conclusion, "failure");
  // Re-run: same run id, next attempt, a new job id that passes.
  routes[runsPath("acme/app")] = { workflow_runs: [{ ...apiRun(1), run_attempt: 2 }] };
  routes[jobsPath("acme/app", 1)] = { jobs: [apiJob(12)] };
  await poller.pollOnce();
  assert.deepEqual(
    poller.state.jobs["acme/app"].map((j) => [j.id, j.conclusion]),
    [[12, "success"]],
  );
});

test("request sends an authenticated write and reports GitHub's message on failure", async () => {
  const { poller, gh } = setup({
    routes: {
      "/repos/acme/app/actions/jobs/11/rerun": (res, init) =>
        init.method === "POST" ? res(201, {}, {}) : res(405, {}, {}),
      "/repos/acme/app/actions/runs/1/cancel": (res) => ({
        ...res(409, null, {}),
        json: async () => ({ message: "Cannot cancel a workflow run that is completed." }),
      }),
    },
  });
  await poller.request("POST", "/repos/acme/app/actions/jobs/11/rerun");
  assert.equal(gh.calls.at(-1).headers.Authorization, "Bearer test-token");
  await assert.rejects(poller.request("POST", "/repos/acme/app/actions/runs/1/cancel"), /Cannot cancel/);
});

test("each finished job reaches history once, with its runner's sampled usage", async () => {
  const batches = [];
  let snap = snapshot({
    pods: [{ name: "r-1", repo: "acme/app", node: "n1" }],
    podMetrics: [{ name: "r-1", cpu: "990m", memory: "600Mi" }],
  });
  const routes = {
    [runsPath("acme/app")]: {
      workflow_runs: [{ ...apiRun(1, "in_progress"), head_sha: "abc123", run_attempt: 1 }, apiRun(2)],
    },
    [jobsPath("acme/app", 1)]: { jobs: [apiJob(11, { status: "in_progress", runner: "r-1" })] },
    [jobsPath("acme/app", 2)]: { jobs: [apiJob(21), apiJob(22, { conclusion: "skipped" })] },
  };
  const gh = fakeGitHub(routes);
  const poller = createPoller({
    piSnapshot: async (hosts) => ({ host: hosts[0], stdout: snap }),
    ghToken: async () => "t",
    getConfig: () => ({ targets: [target()] }),
    fetch: gh.fetch,
    now: () => T0,
    recorded: [],
    onHistory: (r) => batches.push(r),
  });
  await poller.pollOnce();
  assert.equal(poller.state.targets[0].pods[0].usage.cpuM, 1000, "runner + sidecar");
  assert.deepEqual(
    poller.state.targets[0].pods[0].usage.cpuSeries,
    [1000],
    "one reading per poll, for the bay card's graph",
  );
  assert.deepEqual(
    batches.flat().map((r) => r.id),
    [21],
    "old finished job recorded; skipped and running ones not",
  );

  snap = snapshot({
    pods: [{ name: "r-1", repo: "acme/app", node: "n1" }],
    podMetrics: [{ name: "r-1", cpu: "1490m", memory: "700Mi" }],
  });
  await poller.pollOnce(); // second sample while still running

  const steps = [
    {
      name: "Run tests",
      status: "completed",
      conclusion: "success",
      started_at: "2026-01-10T12:01:00Z",
      completed_at: "2026-01-10T12:04:00Z",
    },
  ];
  routes[runsPath("acme/app")] = { workflow_runs: [{ ...apiRun(1), head_sha: "abc123", run_attempt: 1 }, apiRun(2)] };
  routes[jobsPath("acme/app", 1)] = { jobs: [apiJob(11, { runner: "r-1", steps })] };
  snap = snapshot();
  await poller.pollOnce();
  await poller.pollOnce();
  const all = batches.flat();
  assert.deepEqual(
    all.map((r) => r.id),
    [21, 11],
    "recorded exactly once",
  );
  const r = all[1];
  assert.deepEqual([r.sha, r.result, r.cpuAvg, r.cpuPeak, r.memPeak], ["abc123", "success", 1250, 1500, 716 * 2 ** 20]);
  assert.deepEqual(r.steps, [["Run tests", 180000]]);
});

test("jobs already in history are not recorded again after a restart", async () => {
  const batches = [];
  const gh = fakeGitHub({
    [runsPath("acme/app")]: { workflow_runs: [apiRun(2)] },
    [jobsPath("acme/app", 2)]: { jobs: [apiJob(21), apiJob(23)] },
  });
  const poller = createPoller({
    piSnapshot: async (hosts) => ({ host: hosts[0], stdout: snapshot() }),
    ghToken: async () => "t",
    getConfig: () => ({ targets: [target()] }),
    fetch: gh.fetch,
    now: () => T0,
    recorded: [21],
    onHistory: (r) => batches.push(r),
  });
  await poller.pollOnce();
  assert.deepEqual(
    batches.flat().map((r) => r.id),
    [23],
  );
});

test("a job cancelled while queued never started, whatever GitHub's started_at says", async () => {
  const cancelledInQueue = { ...apiJob(31, { conclusion: "cancelled" }), runner_name: "", steps: [] };
  const ran = apiJob(32, {
    conclusion: "cancelled",
    runner: "r-1",
    steps: [{ name: "Set up job", status: "completed", conclusion: "success" }],
  });
  const { poller } = setup({
    routes: {
      [runsPath("acme/app")]: { workflow_runs: [apiRun(3)] },
      [jobsPath("acme/app", 3)]: { jobs: [cancelledInQueue, ran] },
    },
  });
  await poller.pollOnce();
  const byId = Object.fromEntries(poller.state.jobs["acme/app"].map((j) => [j.id, j]));
  assert.equal(byId[31].startedAt, null);
  assert.ok(byId[32].startedAt, "a job cancelled mid-run did start");
});

test("a run's pull request comes from its own list, else its commit's, else the branch's pull request", async () => {
  const run = (id, extra) => ({ ...apiRun(id), ...extra });
  const { poller } = setup({
    routes: {
      [runsPath("acme/app")]: {
        workflow_runs: [
          run(1, { head_branch: "fix/a", pull_requests: [{ number: 7 }] }),
          run(2, { head_branch: "fix/b" }),
          run(3, { head_branch: "main" }),
          run(4, { head_branch: "fix/b", head_sha: "abc" }),
        ],
      },
      [jobsPath("acme/app", 1)]: { jobs: [apiJob(11)] },
      [jobsPath("acme/app", 2)]: { jobs: [apiJob(21)] },
      [jobsPath("acme/app", 3)]: { jobs: [apiJob(31)] },
      [jobsPath("acme/app", 4)]: { jobs: [apiJob(41)] },
      [pullsPath("acme/app")]: [
        { number: 9, head: { ref: "fix/b", repo: { full_name: "acme/app" } } },
        { number: 4, head: { ref: "fix/b", sha: "abc", repo: { full_name: "acme/app" } } }, // older: the newest wins, unless the commit matches
        { number: 5, head: { ref: "main", repo: { full_name: "someone/fork" } } }, // a fork's branch of the same name is not ours
      ],
    },
  });
  await poller.pollOnce();
  const pr = Object.fromEntries(poller.state.jobs["acme/app"].map((j) => [j.id, j.pr]));
  assert.deepEqual(pr, { 11: 7, 21: 9, 31: null, 41: 4 });
});

test("between full snapshots the scale sets and nodes are reused", async () => {
  const asked = [];
  let clock = T0;
  const full = snapshot({ pods: [{ name: "r-1", repo: "acme/app", node: "n1" }] });
  const light = JSON.stringify({ ...JSON.parse(snapshot({ pods: [] })), ars: null, nodes: null });
  const poller = createPoller({
    piSnapshot: async (hosts, { full: wantFull }) => {
      asked.push(wantFull);
      return { host: hosts[0], stdout: wantFull ? full : light };
    },
    ghToken: async () => "t",
    getConfig: () => ({
      targets: [{ id: "a", name: "A", hosts: ["h"], label: "pi-k3s", slotsPerNode: null, enabled: true }],
    }),
    fetch: fakeGitHub({}).fetch,
    now: () => clock,
  });
  await poller.pollOnce();
  clock += 60_000;
  await poller.pollOnce();
  const t = poller.state.targets[0];
  assert.deepEqual(asked, [true, false]);
  assert.equal(t.ok, true);
  assert.equal(t.nodes.length, 1, "nodes come from the last full snapshot");
  assert.equal(t.repos.length, 1, "so do the repos");
  assert.equal(t.pods.length, 0, "pods are fresh");
  clock += 5 * 60_000;
  await poller.pollOnce();
  assert.equal(asked.at(-1), true, "a full snapshot again after five minutes");
});

test("a clean pass forgets runs GitHub no longer lists", async () => {
  const routes = {
    [runsPath("acme/app")]: { workflow_runs: [apiRun(1), apiRun(2)] },
    [jobsPath("acme/app", 1)]: { jobs: [apiJob(11)] },
    [jobsPath("acme/app", 2)]: { jobs: [apiJob(21)] },
    [pullsPath("acme/app")]: [],
  };
  const { poller, gh } = setup({ routes });
  await poller.pollOnce();
  routes[runsPath("acme/app")] = { workflow_runs: [apiRun(2)] }; // run 1 has aged out of the list
  await poller.pollOnce();
  routes[runsPath("acme/app")] = { workflow_runs: [apiRun(1), apiRun(2)] }; // and comes back
  const before = gh.calls.length;
  await poller.pollOnce();
  assert.ok(
    gh.calls.slice(before).some((c) => c.path === jobsPath("acme/app", 1)),
    "its jobs are fetched again, not served from a cache that kept growing",
  );
});

test("a health sample a minute, with rates from the previous one", async () => {
  const clock = { t: T0 };
  let busy = 0;
  const samples = [];
  const poller = createPoller({
    piSnapshot: async (hosts) => {
      const snap = JSON.parse(snapshot());
      busy += 600;
      snap.vitals = {
        load: 1,
        cpus: 4,
        memTotal: 8e9,
        memAvailable: 6e9,
        cpuStat: [busy, busy * 4],
        net: [busy * 1e4, 0],
      };
      return { host: hosts[0], stdout: JSON.stringify(snap) };
    },
    ghToken: async () => "t",
    getConfig: () => ({ targets: [target()] }),
    fetch: fakeGitHub({ [runsPath("acme/app")]: { workflow_runs: [] } }).fetch,
    now: () => clock.t,
    onHealth: (s) => samples.push(...s),
  });
  await poller.pollOnce();
  clock.t += 15_000;
  await poller.pollOnce(); // too soon for another sample
  clock.t += 45_000;
  await poller.pollOnce();
  assert.equal(samples.length, 2);
  assert.equal("cpu" in samples[0], false, "the first sample has nothing to compare with");
  assert.equal(samples[1].cpu, 0.25);
  assert.equal(samples[1].rx, Math.round((1200 * 1e4) / 60));
  // After a long gap (the laptop slept) the rates start over rather than average the gap.
  clock.t += 10 * 60_000;
  await poller.pollOnce();
  assert.equal("cpu" in samples[2], false);
});

test("a snapshot that never answers is given up on, and its late answer is ignored", async () => {
  let answer;
  const clock = { t: T0 };
  const gh = fakeGitHub({ [runsPath("acme/app")]: { workflow_runs: [] } });
  let calls = 0;
  const late = snapshot({ pods: [{ name: "late", repo: "acme/app", node: "n1" }] });
  const poller = createPoller({
    piSnapshot: async (hosts) => {
      calls++;
      if (calls === 1) return { host: hosts[0], stdout: snapshot() };
      return new Promise((resolve) => {
        answer = () => resolve({ host: hosts[0], stdout: late });
      });
    },
    ghToken: async () => "t",
    getConfig: () => ({ targets: [target()] }),
    fetch: gh.fetch,
    now: () => clock.t,
    piTimeoutMs: 30,
  });
  await poller.pollOnce();
  assert.equal(poller.state.targets[0].ok, true);
  assert.equal(poller.state.targets[0].lastOkAt, T0);
  clock.t += 60_000;
  await poller.pollOnce(); // hangs until the deadline
  const t = poller.state.targets[0]; // each poll refreshes the target's entry
  assert.equal(t.ok, false);
  assert.match(t.error, /my-pi: no answer within 0s/);
  assert.equal(t.askedAt, null);
  assert.equal(t.lastOkAt, T0, "still remembers when it last answered");
  answer();
  await new Promise((r) => setImmediate(r)); // flush the late answer's microtasks
  assert.equal(t.ok, false, "the late answer doesn't overwrite the timeout");
  assert.deepEqual(t.pods, []);
});

test("the deadline also counts wall-clock time, which keeps going while a laptop sleeps", async () => {
  const { withDeadline } = await import("../src/poller.js");
  let t = 0;
  const started = Date.now();
  const p = withDeadline(new Promise(() => {}), 60_000, () => t, "slept");
  t = 61_000; // the clock jumped, as after a sleep; the timer alone would wait another minute
  await assert.rejects(p, /slept/);
  assert.ok(Date.now() - started < 3000);
});

test("a GitHub request that hangs is given up on", async () => {
  const clock = { t: T0 };
  const poller = createPoller({
    piSnapshot: async (hosts) => ({ host: hosts[0], stdout: snapshot() }),
    ghToken: async () => "t",
    getConfig: () => ({ targets: [target()] }),
    fetch: () => new Promise(() => {}),
    now: () => clock.t,
    ghTimeoutMs: 20,
  });
  await poller.pollOnce();
  assert.equal(poller.state.github.ok, false);
  assert.match(poller.state.github.error, /GitHub didn't answer/);
});

test("each scale set's runner request: pod-level, else the sum of its containers", async () => {
  const snap = JSON.parse(snapshot({ repos: ["acme/app", "acme/web"] }));
  snap.ars.items[0].spec.template.spec.resources.requests.memory = "2Gi";
  snap.ars.items[1].spec.template.spec = {
    containers: [
      { name: "runner", resources: { requests: { cpu: "500m", memory: "1Gi" } } },
      { name: "dind", resources: { requests: { cpu: "250m" } } },
    ],
  };
  const { poller } = setup({
    routes: { [runsPath("acme/app")]: { workflow_runs: [] }, [runsPath("acme/web")]: { workflow_runs: [] } },
    snap: JSON.stringify(snap),
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.deepEqual(t.runnerRequests, [
    { repo: "acme/app", cpuM: 1200, mem: 2 ** 31 },
    { repo: "acme/web", cpuM: 750, mem: 2 ** 30 },
  ]);
  assert.equal(t.runnerCpuM, 1200);
});

test("plain runners: read from GitHub's runner list, one bay each, no SSH", async () => {
  const runnersPath = (full) => `/repos/${full}/actions/runners?per_page=100`;
  const runner = (id, name, status, labels = ["self-hosted", "mini"]) => ({
    id,
    name,
    os: "macOS",
    status,
    busy: false,
    labels: labels.map((l) => ({ name: l })),
  });
  const { poller, gh } = setup({
    config: {
      targets: [target({ source: "github", hosts: [], repos: ["acme/app", "acme/api"], label: "mini" })],
    },
    snap: () => {
      throw new Error("no SSH for a GitHub target");
    },
    routes: {
      [runnersPath("acme/app")]: {
        runners: [runner(2, "mini-2", "offline"), runner(1, "mini-1", "online"), runner(3, "other", "online", ["x"])],
      },
      // The same runner can serve two repos only at org level, but a repo it is listed under twice counts once.
      [runnersPath("acme/api")]: { runners: [runner(1, "mini-1", "online")] },
      [runsPath("acme/app")]: { workflow_runs: [apiRun(10, "in_progress")] },
      [jobsPath("acme/app", 10)]: {
        jobs: [apiJob(100, { labels: ["mini"], status: "in_progress", runner: "mini-1" })],
      },
      [runsPath("acme/api")]: { workflow_runs: [] },
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.equal(t.source, "github");
  assert.deepEqual(
    t.repos.map((r) => `${r.owner}/${r.name}`),
    ["acme/app", "acme/api"],
  );
  assert.deepEqual(
    t.nodes.map((n) => [n.name, n.ready, n.slotsFixed, n.arch]),
    [
      ["mini-1", true, 1, "macOS"],
      ["mini-2", false, 1, "macOS"],
    ],
  );
  assert.deepEqual(t.pods, []);
  assert.equal(poller.state.jobs["acme/app"][0].targetId, "t1");
  assert.ok(!gh.calls.some((c) => c.path.includes("/orgs/")));
});

test("plain runners GitHub won't list (no admin rights, or org runners): one node of the set bays", async () => {
  const { poller } = setup({
    config: { targets: [target({ source: "github", hosts: [], repos: ["acme/app"], label: "mini", slotsPerNode: 3 })] },
    routes: { [runsPath("acme/app")]: { workflow_runs: [] } }, // the runners list answers 404
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.deepEqual(
    t.nodes.map((n) => [n.name, n.ready, n.slotsFixed]),
    [["Pi", true, undefined]],
  );
});
test("plain runners: says what listing each repo found, instead of dropping refusals", async () => {
  const runnersPath = (full) => `/repos/${full}/actions/runners?per_page=100`;
  const runner = (id, name, labels) => ({
    id,
    name,
    os: "Linux",
    status: "online",
    labels: labels.map((l) => ({ name: l })),
  });
  const refuse = (status) => (res) => res(status, { message: "nope" }, { "x-ratelimit-remaining": "4000" });
  const { poller } = setup({
    config: {
      targets: [
        target({
          source: "github",
          hosts: [],
          repos: ["acme/app", "acme/locked", "acme/gone", "acme/other"],
          label: "mini",
        }),
      ],
    },
    routes: {
      [runnersPath("acme/app")]: { runners: [runner(1, "mini-1", ["self-hosted", "mini"])] },
      [runnersPath("acme/locked")]: refuse(403),
      // acme/gone has no route: GitHub answers 404
      [runnersPath("acme/other")]: { runners: [runner(2, "box", ["self-hosted", "linux"])] },
      [runsPath("acme/app")]: { workflow_runs: [] },
      [runsPath("acme/locked")]: { workflow_runs: [] },
      [runsPath("acme/other")]: { workflow_runs: [] },
    },
  });
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.equal(t.ok, true);
  assert.deepEqual(
    t.access.map((a) => [a.repo, a.status, a.runners]),
    [
      ["acme/app", "ok", 1],
      ["acme/locked", "no-admin", 0],
      ["acme/gone", "not-found", 0],
      ["acme/other", "no-matching-runners", 0],
    ],
  );
  assert.deepEqual(t.access[3].labels, ["linux", "self-hosted"]);
  // The runners that were found still show.
  assert.deepEqual(
    t.nodes.map((n) => n.name),
    ["mini-1"],
  );
});

test("plain runners: a rate limit keeps the last runners and what each repo found", async () => {
  const runnersPath = (full) => `/repos/${full}/actions/runners?per_page=100`;
  const clock = { t: T0 };
  let limited = false;
  const { poller } = setup({
    clock,
    config: { targets: [target({ source: "github", hosts: [], repos: ["acme/app"], label: "mini" })] },
    routes: {
      [runnersPath("acme/app")]: (res) =>
        limited
          ? res(
              403,
              { message: "rate limit" },
              { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String((T0 + 3600_000) / 1000) },
            )
          : res(200, { runners: [{ id: 1, name: "mini-1", status: "online", labels: [{ name: "mini" }] }] }, {}),
      [runsPath("acme/app")]: { workflow_runs: [] },
    },
  });
  await poller.pollOnce();
  limited = true;
  clock.t += 60_000;
  await poller.pollOnce();
  const [t] = poller.state.targets;
  assert.deepEqual(
    t.nodes.map((n) => n.name),
    ["mini-1"],
  );
  assert.deepEqual(
    t.access.map((a) => [a.repo, a.status]),
    [["acme/app", "ok"]],
  );
});
