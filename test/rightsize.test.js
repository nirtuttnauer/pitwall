import assert from "node:assert/strict";
import { test } from "node:test";
import { demoHistory, demoState } from "../src/demo.js";
import { baysFor, cpuQuantity, memQuantity, rightSize, valuesYaml } from "../src/rightsize.js";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const MIN = 60e3;
const GI = 2 ** 30;
const MI = 2 ** 20;

const node = (name, cpuM, mem, over = {}) => ({ name, cpuM, mem, ready: true, schedulable: true, ...over });
const target = (over = {}) => ({
  id: "t1",
  name: "Pi",
  slotsPerNode: null,
  runnerCpuM: 2000,
  nodes: [node("n1", 8000, 16 * GI)],
  repos: [{ owner: "acme", name: "app" }],
  runnerRequests: [{ repo: "acme/app", cpuM: 2000, mem: 4 * GI }],
  ...over,
});
/** n finished jobs of a repo, each with the given CPU and memory peaks (cycled). */
const jobs = (repo, n, cpu, mem, on = "t1") =>
  Array.from({ length: n }, (_, i) => ({
    id: `${repo}-${i}`,
    repo,
    name: "build",
    target: on,
    result: "success",
    created: NOW - (i + 1) * 60 * MIN,
    started: NOW - (i + 1) * 60 * MIN,
    completed: NOW - (i + 1) * 60 * MIN + 10 * MIN,
    cpuAvg: Math.round(cpu[i % cpu.length] * 0.7),
    cpuPeak: cpu[i % cpu.length],
    memPeak: mem[i % mem.length],
  }));

test("quantities and the values snippet", () => {
  assert.equal(cpuQuantity(800), "800m");
  assert.equal(cpuQuantity(2000), "2");
  assert.equal(memQuantity(1536 * MI), "1536Mi");
  assert.equal(memQuantity(2 * GI), "2Gi");
  const y = valuesYaml({ cpuM: 900, mem: 1280 * MI });
  assert.match(y, /^template:\n {2}spec:\n {4}containers:\n {6}- name: runner\n/);
  assert.match(y, /requests:\n {12}cpu: 900m\n {12}memory: 1280Mi$/);
});

test("an oversized request: smaller suggestion, more bays", () => {
  const history = jobs("acme/app", 20, [500, 600, 700, 800], [700 * MI, 900 * MI]);
  const [t] = rightSize([target()], history, NOW).targets;
  const [r] = t.repos;
  assert.equal(r.verdict, "over");
  assert.equal(r.runs, 20);
  assert.equal(r.used.cpuP95, 800);
  assert.equal(r.used.memMax, 900 * MI);
  // 800m × 1.2 = 960, up to the next 100m; memory: max(900Mi × 1.25, 900Mi × 1.1) = 1125Mi, up to 1152Mi.
  assert.deepEqual(r.suggest, { cpuM: 1000, mem: 1152 * MI });
  assert.match(r.yaml, /cpu: 1\n/);
  assert.equal(t.baysNow, 3); // floor(8000 × 0.95 / 2000)
  assert.equal(t.baysAfter, 7); // floor(7600 / 1000)
});

test("a request below what jobs use is flagged, and the honest bay count drops", () => {
  const history = jobs("acme/app", 10, [2500, 2600, 2700], [3 * GI]);
  const [t] = rightSize([target()], history, NOW).targets;
  assert.equal(t.repos[0].verdict, "under");
  assert.equal(t.repos[0].suggest.cpuM, 3300); // 2700 × 1.2 = 3240 → 3300
  assert.equal(t.baysAfter, 2);
});

test("memory alone can make a request too small, and caps the bays", () => {
  // CPU is generous, but jobs peak at 5Gi against a 4Gi request.
  const history = jobs("acme/app", 10, [600], [5 * GI]);
  const [t] = rightSize([target()], history, NOW).targets;
  const [r] = t.repos;
  assert.equal(r.verdict, "under");
  assert.equal(r.suggest.mem, 6400 * MI); // max(5Gi × 1.25, 5Gi × 1.1) = 6400Mi, a multiple of 128Mi
  // CPU alone would allow floor(7600 / 800) = 9; memory allows floor(16Gi × 0.95 / 6400Mi) = 2.
  assert.equal(t.baysAfter, 2);
});

test("a pod without requests, and a repo that fits", () => {
  const targets = [
    target({
      runnerCpuM: 1000,
      repos: [
        { owner: "acme", name: "app" },
        { owner: "acme", name: "web" },
      ],
      runnerRequests: [
        { repo: "acme/app", cpuM: null, mem: null },
        { repo: "acme/web", cpuM: 1000, mem: 2 * GI },
      ],
    }),
  ];
  const history = [...jobs("acme/app", 6, [400], [500 * MI]), ...jobs("acme/web", 6, [700, 800], [GI, 1.2 * GI])];
  const [t] = rightSize(targets, history, NOW).targets;
  assert.deepEqual(
    t.repos.map((r) => [r.repo, r.verdict]),
    [
      ["acme/app", "no-request"],
      ["acme/web", "fits"],
    ],
  );
});

test("too few measured runs: no suggestion; old jobs and other targets don't count", () => {
  const history = [
    ...jobs("acme/app", 3, [500], [GI]),
    // Outside the 14 days, or run on another target, or never sampled.
    ...jobs("acme/app", 5, [500], [GI]).map((r) => ({ ...r, completed: NOW - 20 * 864e5 })),
    ...jobs("acme/app", 5, [500], [GI], "t2"),
    ...jobs("acme/app", 5, [500], [GI]).map((r) => ({ ...r, cpuPeak: undefined, memPeak: undefined })),
  ];
  const [t] = rightSize([target()], history, NOW).targets;
  assert.equal(t.repos[0].verdict, "few-runs");
  assert.equal(t.repos[0].runs, 3);
  assert.equal(t.repos[0].suggest, null);
  assert.ok(Number.isNaN(t.baysAfter));
});

test("an older poller's state: the largest CPU request stands in, marked as assumed", () => {
  const old = target({ runnerRequests: undefined });
  const [t] = rightSize([old], jobs("acme/app", 8, [600], [GI]), NOW).targets;
  assert.deepEqual(t.repos[0].request, { cpuM: 2000, mem: NaN, assumed: true });
  assert.equal(t.repos[0].verdict, "over");
});

test("bays: set by hand don't move; unready nodes don't count; one bay at least", () => {
  assert.ok(Number.isNaN(baysFor(target({ slotsPerNode: 4 }), 1000)));
  const t = target({ nodes: [node("a", 4000, 8 * GI), node("b", 4000, 8 * GI, { ready: false }), node("c", 500, GI)] });
  assert.equal(baysFor(t, 1000), 3 + 1);
  assert.ok(Number.isNaN(baysFor(t, NaN)));
});

test("the demo: every repo gets a verdict from its own history", () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const out = rightSize(demoState(now).targets, demoHistory(now), now);
  const [t] = out.targets;
  assert.equal(t.baysNow, 9);
  assert.deepEqual(
    t.repos.map((r) => r.repo),
    ["acme/api", "acme/docs", "acme/webshop"],
  );
  for (const r of t.repos) {
    if (r.verdict === "few-runs") assert.equal(r.suggest, null, r.repo);
    else assert.ok(r.suggest && r.suggest.cpuM > 0, r.repo);
  }
});
