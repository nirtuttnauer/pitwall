import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildModel, kind, nodeSlots, stepInfo } from "../src/model.js";
import { applySnapshot } from "../src/poller.js";
import { iso, MIN, T0 } from "./helpers.js";

const NOW = T0 + 60 * MIN;
const HOUR6 = 6 * 60 * MIN;

const node = (name, over = {}) => ({
  name,
  cpuM: 4000,
  mem: 8e9,
  ready: true,
  control: false,
  arch: "arm64",
  schedulable: true,
  usage: null,
  ...over,
});
const target = (over = {}) => ({
  id: "t1",
  name: "Pi",
  label: "pi-k3s",
  hosts: ["my-pi"],
  slotsPerNode: null,
  ok: true,
  error: null,
  checkedAt: NOW,
  host: "my-pi",
  nodes: [node("n1", { control: true })],
  pods: [],
  vitals: null,
  runnerCpuM: 1200,
  repos: [],
  ...over,
});
let nextId = 1;
const job = (over = {}) => ({
  id: nextId++,
  name: "build",
  branch: "main",
  event: "push",
  title: "t",
  targetId: "t1",
  runner: null,
  url: "u",
  steps: [],
  status: "completed",
  conclusion: "success",
  createdAt: iso(0),
  startedAt: iso(MIN),
  completedAt: iso(11 * MIN),
  ...over,
});
const running = (over = {}) => job({ status: "in_progress", conclusion: null, completedAt: null, ...over });
const queued = (over = {}) => job({ status: "queued", conclusion: null, startedAt: null, completedAt: null, ...over });
const state = (targets, jobs = []) => ({
  targets,
  github: { checkedAt: NOW },
  repos: [{ owner: "acme", name: "app", url: "https://github.com/acme/app", targetIds: ["t1"] }],
  jobs: { "acme/app": jobs },
});

test("job kinds", () => {
  assert.equal(kind({ status: "in_progress" }), "running");
  assert.equal(kind({ status: "queued" }), "queued");
  assert.equal(kind({ status: "completed", conclusion: "success" }), "success");
  assert.equal(kind({ status: "completed", conclusion: "timed_out" }), "failure");
  assert.equal(kind({ status: "completed", conclusion: "skipped" }), "skipped");
  assert.equal(kind({ status: "completed", conclusion: "cancelled" }), "cancelled");
});

test("step progress and the failed step", () => {
  const s = stepInfo({
    steps: [
      { name: "a", status: "completed", conclusion: "success" },
      { name: "b", status: "completed", conclusion: "failure" },
      { name: "c", status: "in_progress" },
    ],
  });
  assert.deepEqual([s.total, s.done, s.currentIndex, s.current, s.failed], [3, 2, 2, "c", "b"]);
  assert.equal(stepInfo({ steps: [] }), null);
});

test("bays per node come from its CPU and the runner's request", () => {
  const bays = (t) => buildModel(state([t]), NOW, HOUR6).targets[0].nodes.map((n) => n.slots);
  assert.deepEqual(bays(target()), [3], "4 cores / 1.2");
  assert.deepEqual(bays(target({ runnerCpuM: 1600 })), [2]);
  assert.deepEqual(bays(target({ slotsPerNode: 5 })), [5], "override wins");
  assert.deepEqual(bays(target({ runnerCpuM: NaN })), [1], "unknown request");
  assert.deepEqual(
    bays(
      target({
        nodes: [
          node("n1"),
          node("n2", { cpuM: 8000 }),
          node("n3", { ready: false }),
          node("n4", { schedulable: false }),
        ],
      }),
    ),
    [3, 6, 0, 0],
  );
});

test("pods fill bays on their own node; unplaced pods wait", () => {
  const j = running({ runner: "r-1" });
  const t = target({
    nodes: [node("n1"), node("n2")],
    pods: [
      { name: "r-1", repo: "app", phase: "Running", node: "n2", startedAt: iso(0) },
      { name: "r-9", repo: "app", phase: "Pending", node: null, startedAt: iso(0) },
    ],
  });
  const m = buildModel(state([t], [j]), NOW, HOUR6);
  const [n1, n2] = m.targets[0].nodes;
  assert.equal(n1.busy, 0);
  assert.equal(n2.busy, 1);
  assert.equal(n2.bays[0].job.id, j.id);
  assert.equal(m.targets[0].waiting.length, 1);
  assert.equal(m.runningCount, 1);
  assert.equal(m.totalSlots, 6);
});

test("a running job with no visible pod still takes a bay", () => {
  const m = buildModel(state([target()], [running()]), NOW, HOUR6);
  assert.equal(m.targets[0].nodes[0].busy, 1);
});

test("plain runners: one bay each, a job in the runner GitHub names, offline runners offer none", () => {
  const runner = (name, over = {}) =>
    node(name, { cpuM: NaN, mem: NaN, arch: "Linux", runner: true, slotsFixed: 1, ...over });
  const t = target({
    source: "github",
    hosts: [],
    host: null,
    slotsPerNode: 4, // only for a target whose runners GitHub doesn't list
    runnerCpuM: NaN,
    nodes: [runner("box-1"), runner("box-2"), runner("box-3", { ready: false })],
  });
  const m = buildModel(state([t], [running({ runner: "box-2" })]), NOW, HOUR6);
  const nodes = m.targets[0].nodes;
  assert.deepEqual(
    nodes.map((n) => [n.name, n.slots, n.busy]),
    [
      ["box-1", 1, 0],
      ["box-2", 1, 1],
      ["box-3", 0, 0],
    ],
  );
  assert.equal(m.targets[0].slots, 2);
});

test("queue is oldest first and each job takes the next bay to free up", () => {
  // Typical build takes 10 minutes (from history). One bay; a build started 4 minutes ago.
  const history = [job(), job()];
  const active = running({ runner: "r-1", startedAt: new Date(NOW - 4 * MIN).toISOString() });
  const q1 = queued({ createdAt: new Date(NOW - 3 * MIN).toISOString() });
  const q2 = queued({ createdAt: new Date(NOW - 1 * MIN).toISOString() });
  const t = target({
    slotsPerNode: 1,
    pods: [{ name: "r-1", repo: "app", phase: "Running", node: "n1", startedAt: iso(0) }],
  });
  const m = buildModel(state([t], [q2, active, q1, ...history]), NOW, HOUR6);
  const q = m.targets[0].queue;
  assert.deepEqual(
    q.map((x) => x.job.id),
    [q1.id, q2.id],
  );
  assert.equal(q[0].startsAt, NOW + 6 * MIN, "when the running build should finish");
  assert.equal(q[1].startsAt, NOW + 16 * MIN, "after the first queued build");
  assert.equal(m.queueCount, 2);
});

test("a free bay means the next job starts now", () => {
  const m = buildModel(state([target()], [queued()]), NOW, HOUR6);
  assert.equal(m.targets[0].queue[0].startsAt, NOW);
});

test("timeline never uses more lanes than bays, and skips jobs outside the window", () => {
  const overlapping = [0, 1, 2, 3].map((i) =>
    job({ startedAt: iso((20 + i) * MIN), completedAt: iso((40 + i) * MIN) }),
  );
  const old = job({ createdAt: iso(-20 * 60 * MIN), startedAt: iso(-20 * 60 * MIN), completedAt: iso(-19 * 60 * MIN) });
  const m = buildModel(state([target({ slotsPerNode: 2 })], [...overlapping, old]), NOW, HOUR6);
  const lanes = m.targets[0].lanes;
  assert.equal(lanes.length, 2);
  assert.equal(lanes.flat().length, 4);
});

test("metrics cover the window: pass rate, waits, runs, busy share", () => {
  const jobs = [
    job(), // waits 1m, runs 10m
    job({ conclusion: "failure" }),
    job({ conclusion: "cancelled" }), // not counted in pass rate
    job({ createdAt: iso(-30 * 60 * MIN), startedAt: iso(-30 * 60 * MIN), completedAt: iso(-29 * 60 * MIN) }), // too old
  ];
  const m = buildModel(state([target({ slotsPerNode: 2 })], jobs), NOW, HOUR6).metrics;
  assert.equal(m.jobs, 3);
  assert.equal(m.failed, 1);
  assert.equal(m.passRate, 0.5);
  assert.equal(m.waitP50, MIN);
  assert.equal(m.runP50, 10 * MIN);
  assert.ok(Math.abs(m.busy - (30 * MIN) / (HOUR6 * 2)) < 1e-9);
});

test("an unreachable target offers no bays", () => {
  const down = target({ id: "t2", name: "Shed", ok: false, error: "No route to host", nodes: [] });
  const m = buildModel(state([target(), down]), NOW, HOUR6);
  assert.equal(m.totalSlots, 3);
  assert.equal(m.multi, true);
});

test("repos with activity come first; ones without jobs fold away", () => {
  const data = state([target()], [job()]);
  data.repos.push({ owner: "acme", name: "quiet", url: "u", targetIds: ["t1"] });
  data.jobs["acme/quiet"] = [];
  const m = buildModel(data, NOW, HOUR6);
  assert.deepEqual(
    m.activeRepos.map((r) => r.name),
    ["app"],
  );
  assert.deepEqual(
    m.quietRepos.map((r) => r.name),
    ["quiet"],
  );
  assert.equal(m.activeRepos[0].passRate, 1);
});

test("a run is outdated once a newer run of the same workflow exists for the same pull request", () => {
  const line = { pr: 7, branch: "fix/a", workflow: "CI", event: "pull_request" };
  const old1 = queued({ runId: 10, ...line }),
    old2 = running({ runId: 10, ...line });
  const done = job({ runId: 11, ...line }); // finished: nothing left to cancel
  const newest = queued({ runId: 12, ...line });
  const otherWorkflow = queued({ runId: 9, ...line, workflow: "Deploy" }); // the only run of its workflow
  const pushRun = queued({ runId: 8, ...line, event: "push" }); // a different trigger is a different line of work
  const otherPr = queued({ runId: 5, pr: 8, branch: "fix/b", workflow: "CI", event: "pull_request" });
  const m = buildModel(
    state(
      [target()],
      [old1, old2, done, newest, otherWorkflow, pushRun, otherPr, job({ runId: 1 }), job({ runId: 2 })],
    ),
    NOW,
    HOUR6,
  );
  assert.deepEqual(
    m.stale.runs.map((r) => r.runId),
    [10],
  );
  assert.equal(m.stale.jobs, 2);
  assert.equal(m.stale.runs[0].queued.length, 1);
  assert.equal(m.stale.freesMs, 10 * MIN, "one queued job of a typical 10 minutes");
});

test("start estimates carry a range from how quick and slow the jobs have been", () => {
  // History: this job has taken 8, 10 and 20 minutes. One bay, busy with a job started now.
  const record = (id, minutes) => ({
    id,
    repo: "acme/app",
    name: "build",
    result: "success",
    created: T0,
    started: T0,
    completed: T0 + minutes * MIN,
  });
  const active = running({ runner: "r-1", startedAt: new Date(NOW).toISOString() });
  const q1 = queued({ createdAt: new Date(NOW - 2 * MIN).toISOString() });
  const q2 = queued({ createdAt: new Date(NOW - 1 * MIN).toISOString() });
  const t = target({
    slotsPerNode: 1,
    pods: [{ name: "r-1", repo: "app", phase: "Running", node: "n1", startedAt: iso(0) }],
  });
  const m = buildModel(state([t], [active, q1, q2]), NOW, HOUR6, [record(901, 8), record(902, 10), record(903, 20)]);
  const [a, b] = m.targets[0].queue;
  assert.equal(a.startsAt, NOW + 10 * MIN, "the typical run, from stored history");
  assert.ok(a.startsLow < a.startsAt && a.startsAt < a.startsHigh, "quick and slow runs bracket it");
  assert.ok(b.startsHigh - b.startsLow > a.startsHigh - a.startsLow, "uncertainty adds up down the queue");
  assert.equal(a.lane, 0);
});

test("a runner pod with no job for minutes is stuck, holds lane time and counts as busy", () => {
  const pod = (name, mins) => ({
    name,
    namespace: "arc-app",
    repo: "app",
    phase: "Running",
    node: "n1",
    startedAt: iso(60 * MIN - mins * MIN),
  });
  const m = buildModel(
    state([target({ pods: [pod("r-old", 27), pod("r-new", 1)] })], [queued(), queued()]),
    NOW,
    HOUR6,
  );
  const [T] = m.targets;
  const bays = T.nodes[0].bays.filter((b) => !b.idle);
  assert.deepEqual(
    bays.map((b) => [b.pod.name, b.starting, b.stuck]),
    [
      ["r-old", true, true],
      ["r-new", true, false],
    ],
  );
  assert.deepEqual(T.stuck, { runners: 1, since: NOW - 27 * MIN, queued: 2 });
  assert.ok(
    T.queue.every((q) => q.stalled),
    "start estimates are stalled while runners are stuck",
  );
  // Both pods show on the timeline and count toward bay time: 28 minutes of 3 bays over 6 hours.
  assert.equal(T.lanes.flat().filter((s) => s.starting).length, 2);
  assert.ok(Math.abs(m.metrics.busy - (28 * MIN) / (HOUR6 * T.slots)) < 1e-9);
});

test("old data never calls a runner stuck", () => {
  const pods = [{ name: "r-1", repo: "app", phase: "Running", node: "n1", startedAt: iso(0) }];
  const m = buildModel(state([target({ ok: false, pods })], [queued()]), NOW, HOUR6);
  assert.equal(m.targets[0].stuck, null);
});

test("metrics say why the medians are empty: cancelled before a runner, waiting", () => {
  const m = buildModel(
    state(
      [target()],
      [
        job({ conclusion: "cancelled", startedAt: null }),
        job({ conclusion: "cancelled", startedAt: null }),
        job({ conclusion: "cancelled" }),
        queued(),
      ],
    ),
    NOW,
    HOUR6,
  );
  const x = m.metrics;
  assert.deepEqual([x.jobs, x.finished, x.cancelled, x.neverStarted, x.started, x.waiting], [4, 0, 3, 2, 1, 1]);
  assert.ok(Number.isNaN(x.passRate));
});

test("repos know how long their oldest waiting job has waited", () => {
  const m = buildModel(
    state([target()], [queued({ createdAt: iso(5 * MIN) }), queued({ createdAt: iso(20 * MIN) })]),
    NOW,
    HOUR6,
  );
  assert.equal(m.activeRepos[0].oldestQueuedAt, T0 + 5 * MIN);
});

test("the author filter mutes others' jobs in the bays and timeline, and leaves them out of the lists", () => {
  const agent = { kind: "agent", name: "Claude", login: "dev" };
  const bot = { kind: "bot", name: "Renovate", login: "renovate" };
  const jobs = [
    running({ runner: "r-1", author: agent, startedAt: iso(50 * MIN) }),
    running({ runner: "r-2", startedAt: iso(55 * MIN) }), // a person, or untagged
    job({ author: agent, conclusion: "failure" }),
    job({ author: bot }),
    job(),
    queued({ author: bot, createdAt: iso(40 * MIN) }),
    queued({ author: agent, createdAt: iso(45 * MIN) }),
  ];
  const t = target({
    slotsPerNode: 2,
    pods: [
      { name: "r-1", repo: "app", phase: "Running", node: "n1", startedAt: iso(50 * MIN) },
      { name: "r-2", repo: "app", phase: "Running", node: "n1", startedAt: iso(55 * MIN) },
    ],
  });
  const all = buildModel(state([t], jobs), NOW, HOUR6);
  const m = buildModel(state([t], jobs), NOW, HOUR6, [], { authors: "agent" });

  assert.equal(all.authorFilter, "all");
  assert.equal(m.authorFilter, "agent");
  assert.deepEqual([all.authors.human, all.authors.bot, all.authors.agent], [2, 2, 3]);
  assert.deepEqual(
    all.authorsNamed.map((n) => [n.kind, n.name, n.jobs]),
    [
      ["agent", "Claude", 3],
      ["bot", "Renovate", 2],
    ],
  );

  // Bays: both still taken (a muted bay is never an empty one), the person's job muted.
  const bays = m.targets[0].nodes[0].bays;
  assert.deepEqual(
    bays.map((b) => [b.idle, b.muted]),
    [
      [false, false],
      [false, true],
    ],
  );
  assert.ok(all.targets[0].nodes[0].bays.every((b) => !b.muted));

  // Timeline: every job keeps its lane; others' are muted.
  const spans = m.targets[0].lanes.flat();
  assert.equal(spans.length, all.targets[0].lanes.flat().length);
  assert.deepEqual(
    spans.filter((s) => !s.muted).map((s) => s.job.author?.kind),
    ["agent", "agent"],
  );

  // Queue: only the agent's job is listed, but it still waits behind the bot's in the estimates.
  assert.equal(all.targets[0].queue.length, 2);
  assert.equal(m.targets[0].queue.length, 1);
  assert.equal(m.queueCount, 1);
  const agentInAll = all.targets[0].queue.find((q) => q.job.author.kind === "agent");
  assert.equal(m.targets[0].queue[0].startsAt, agentInAll.startsAt);

  // Numbers and repos count only the agent's jobs.
  assert.equal(m.metrics.jobs, 3);
  assert.equal(m.metrics.failed, 1);
  assert.equal(m.runningCount, 1);
  assert.equal(m.activeRepos[0].jobs.length, 3);
  assert.deepEqual(m.quietRepos, []);
  assert.ok(m.metrics.busy < all.metrics.busy);

  // A filter nobody matches: an empty wall, not a broken one.
  const none = buildModel(state([t], [job()]), NOW, HOUR6, [], { authors: "bot" });
  assert.equal(none.activeRepos.length, 0);
  assert.equal(none.metrics.jobs, 0);
});

test("author counts cover every job; only bots and agents get a name", () => {
  const claude = { kind: "agent", name: "Claude", login: "claude" };
  const renovate = { kind: "bot", name: "Renovate", login: "renovate" };
  const copilot = { kind: "agent", name: "Copilot", login: "copilot" };
  const jobs = [
    running({ author: claude }),
    job({ author: claude }),
    job({ author: renovate }),
    job(), // a person, or untagged
    queued(), // waiting still counts: every job on the wall
    job({ author: copilot }),
  ];
  const m = buildModel(state([target()], jobs), NOW, HOUR6);
  assert.deepEqual(m.authors, { human: 2, bot: 1, agent: 3 });
  assert.deepEqual(
    m.authorsNamed.map((n) => [n.kind, n.name, n.jobs]),
    [
      ["agent", "Claude", 2],
      ["bot", "Renovate", 1],
      ["agent", "Copilot", 1],
    ],
  );
});

// The bay math is shared with the Rust core (crates/core/src/model.rs reads the same file).
test("bays per node match the shared fixture", () => {
  for (const c of JSON.parse(readFileSync(new URL("./fixtures/bays.json", import.meta.url), "utf8"))) {
    const got = nodeSlots(
      { slotsPerNode: c.slotsPerNode, runnerCpuM: c.runnerCpuM },
      { cpuM: c.cpuM, ready: c.ready, schedulable: c.schedulable },
    );
    assert.equal(got, c.want, JSON.stringify(c));
  }
});

test("the model summary matches the shared fixture", () => {
  const c = JSON.parse(readFileSync(new URL("./fixtures/model-summary.json", import.meta.url), "utf8"));
  const t = {
    id: "t1",
    name: "Pi",
    label: "pi-k3s",
    source: "ssh",
    hosts: ["pi"],
    repos: [],
    nodes: [],
    pods: [],
    ok: false,
  };
  applySnapshot(t, "pi", c.snapshot, {
    shapes: new Map(),
    usageByRunner: new Map(),
    cache: {},
    now: () => c.now,
  });
  const data = {
    targets: [t, c.downTarget],
    repos: t.repos.map((r) => ({ ...r, targetIds: ["t1"] })),
    jobs: c.jobs,
    github: { ok: true, checkedAt: c.now },
  };
  const m = buildModel(data, c.now, c.windowMs, c.history);
  assert.deepEqual(
    {
      totalSlots: m.totalSlots,
      runningCount: m.runningCount,
      queueCount: m.queueCount,
      busy: m.metrics.busy,
      targetSlots: m.targets.map((T) => T.slots),
      targetAskedAt: m.targets.map((T) => T.askedAt ?? null),
      authors: { human: m.authors.human, bot: m.authors.bot, agent: m.authors.agent },
      authorsNamed: m.authorsNamed.map((n) => [n.kind, n.name, n.jobs]),
      targetHosts: m.targets.map((T) => T.hosts ?? []),
      targetRepos: m.targets.map((T) => T.repos.map((r) => [r.owner, r.name, r.url])),
      targetPods: m.targets.map((T) => T.pods.map((p) => [p.name, p.phase, p.node ?? null])),
      podWhere: m.targets.map((T) => T.pods.map((p) => [p.repo, p.namespace])),
      podStarted: m.targets.map((T) => T.pods.map((p) => (p.startedAt ? Date.parse(p.startedAt) : null))),
      podUsage: m.targets.map((T) => T.pods.map((p) => (p.usage ? [p.usage.cpuM, p.usage.mem] : null))),
      targetCpu: m.targets.map((T) => [Number.isFinite(T.runnerCpuM) ? T.runnerCpuM : null, T.slotsPerNode ?? null]),
      targetVitals: m.targets.map((T) => (T.vitals ? [T.vitals.hostname ?? null, T.vitals.load, T.vitals.cpus] : null)),
      targetRequests: m.targets.map((T) =>
        (T.runnerRequests ?? []).map((q) => [q.repo, q.cpuM ?? null, q.mem ?? null]),
      ),
      targetState: m.targets.map((T) => [T.checkedAt ?? null, T.error ?? null, T.host ?? null]),
      targetRunning: m.targets.map((T) => T.runningCount),
      targetQueue: m.targets.map((T) => T.queue.length),
      targetWaiting: m.targets.map((T) => T.waiting.length),
      waitingContents: m.targets.flatMap((T) =>
        T.waiting.map((b) => [b.pod?.name ?? null, b.repo ?? null, b.since ?? null]),
      ),
      bays: m.targets.flatMap((T) =>
        T.nodes.flatMap((n) =>
          n.bays
            .filter((b) => b.job || b.pod)
            .map((b) => ({
              job: b.job?.id ?? null,
              name: b.job?.name ?? null,
              pod: b.pod?.name ?? null,
              since: b.since ?? null,
              repo: b.repo ?? null,
              ghost: b.ghost ? [b.ghost.id, b.ghost.ms] : null,
            })),
        ),
      ),
      staleJobs: m.stale.jobs,
      stuck: m.targets.map((T) => T.stuck),
      spans: m.targets.flatMap((T) => T.spans.map((s) => [s.start, s.end, s.job.id])),
      spansMuted: m.targets.flatMap((T) => T.spans.map((s) => !!s.muted)),
      spanNames: m.targets.flatMap((T) => T.spans.map((s) => s.job.name)),
      holding: m.targets.flatMap((T) => T.holding.map((s) => [s.start, s.end, s.pod.name, s.repo])),
      holdingFlags: m.targets.flatMap((T) => T.holding.map((s) => [!!s.starting, !!s.stuck])),
      laneCounts: m.targets.map((T) => T.lanes.map((l) => l.length)),
      bayExpected: m.targets.flatMap((T) =>
        T.nodes.flatMap((n) =>
          n.bays.filter((b) => b.job || b.pod).map((b) => (Number.isFinite(b.expected) ? b.expected : null)),
        ),
      ),
      laneItems: m.targets.map((T) => T.lanes.map((l) => l.map((s) => [s.start, s.end]))),
      activeRepos: m.activeRepos.length,
      quietRepos: m.quietRepos.map((r) => r.name),
      nodes: m.targets.map((T) => T.nodes.map((n) => [n.name, n.slots, n.busy, !!n.ready])),
      nodeArch: m.targets.map((T) => T.nodes.map((n) => n.arch ?? null)),
      nodeFlags: m.targets.map((T) => T.nodes.map((n) => [!!n.control, !!n.schedulable])),
      bayOrder: m.targets.map((T) =>
        T.nodes.map((n) => n.bays.map((b) => (b.job ? `job:${b.job.id}` : b.pod ? `pod:${b.pod.name}` : "free"))),
      ),
      nodeUsage: m.targets.map((T) =>
        T.nodes.map((n) => (n.usage ? [Math.round(n.usage.cpuM), Math.round(n.usage.mem)] : null)),
      ),
      nodeVitals: m.targets.map((T) =>
        T.nodes.map((n) => (n.vitals ? [n.vitals.hostname ?? null, n.vitals.load, n.vitals.cpus] : null)),
      ),
      metrics: {
        jobs: m.metrics.jobs,
        failed: m.metrics.failed,
        finished: m.metrics.finished,
        passRate: m.metrics.passRate,
        waitP50: m.metrics.waitP50,
        waitP90: m.metrics.waitP90,
        runP50: m.metrics.runP50,
        cancelled: m.metrics.cancelled,
        neverStarted: m.metrics.neverStarted,
        started: m.metrics.started,
        waiting: m.metrics.waiting,
      },
      queueJob: m.targets.flatMap((T) => T.queue.map((q) => q.job.id)),
      queueInfo: m.targets.flatMap((T) => T.queue.map((q) => [q.job.name, q.job.status])),
      queueRun: m.targets.flatMap((T) => T.queue.map((q) => q.runMs)),
      queueSince: m.targets.flatMap((T) => T.queue.map((q) => q.since ?? null)),
      queue: m.targets.flatMap((T) =>
        T.queue.map((q) => ({ startsAt: q.startsAt, startsLow: q.startsLow, startsHigh: q.startsHigh })),
      ),
      repos: m.activeRepos.map((r) => ({
        name: r.name,
        jobs: r.jobs.length,
        running: r.running,
        queued: r.queued,
        passRate: r.passRate,
        runP50: r.runP50,
        waitP50: r.waitP50,
      })),
      repoInfo: m.activeRepos.map((r) => [r.owner, r.url]),
      lastJob: m.activeRepos.map((r) => r.last?.id ?? null),
      lastInfo: m.activeRepos.map((r) => (r.last ? [r.last.name, r.last.kind] : null)),
      lastAt: m.activeRepos.map((r) => (Number.isFinite(r.lastAt) ? r.lastAt : null)),
    },
    c.expect,
  );
});
