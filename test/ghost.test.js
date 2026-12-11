import assert from "node:assert/strict";
import { test } from "node:test";
import { bestRun, ghostGap, ghostSteps, stepLayout, stepMs } from "../src/ghost.js";
import { buildModel } from "../src/model.js";
import { iso, MIN, T0 } from "./helpers.js";

const NOW = T0 + 60 * MIN;
const S = 1000;

let nextId = 100;
const rec = (over = {}) => {
  const steps = over.steps ?? [
    ["Set up job", 5 * S],
    ["Build", 60 * S],
    ["Test", 120 * S],
  ];
  const ms = steps.reduce((a, [, x]) => a + x, 0);
  return {
    id: nextId++,
    repo: "acme/app",
    name: "build",
    branch: "main",
    result: "success",
    started: T0,
    completed: T0 + ms,
    ...over,
    steps,
  };
};
const live = { id: 1, repo: "app", repoFull: "acme/app", name: "build", branch: "feature" };
const done = (name, ms) => ({ name, status: "completed", conclusion: "success", ms });
const now = (name, sinceMs) => ({ name, status: "in_progress", at: new Date(NOW - sinceMs).toISOString() });
const pending = (name) => ({ name, status: "pending" });

test("the ghost is the fastest passing run, from the job's own branch first", () => {
  const slowMain = rec({ steps: [["Build", 90 * S]] });
  const fastMain = rec({ steps: [["Build", 50 * S]] });
  const fastFeature = rec({ branch: "feature", steps: [["Build", 70 * S]] });
  const failed = rec({ branch: "feature", result: "failure", steps: [["Build", 10 * S]] });
  const other = rec({ name: "lint", branch: "feature", steps: [["Build", 5 * S]] });
  const g = bestRun([slowMain, fastMain, fastFeature, failed, other], live);
  assert.equal(g.id, fastFeature.id, "own branch wins over a quicker run elsewhere");
  assert.equal(g.sameBranch, true);
  assert.equal(g.ms, 70 * S);

  const onMain = bestRun([slowMain, fastMain], live);
  assert.equal(onMain.id, fastMain.id, "then main");
  assert.equal(onMain.sameBranch, false);

  const anywhere = bestRun([rec({ branch: "x", steps: [["Build", 80 * S]] })], live);
  assert.equal(anywhere.branch, "x", "then any branch");

  assert.equal(bestRun([failed, other], live), null, "nothing passing to race");
  assert.equal(bestRun([rec({ id: 1 })], live), null, "never races itself");
  assert.equal(bestRun([rec({ steps: [] })], live), null, "a run without step times can't be a ghost");
});

test("ghost steps line up with live steps by name, and give up when the workflow changed", () => {
  const ghost = rec({
    steps: [
      ["Set up job", 5 * S],
      ["Run", 10 * S],
      ["Build", 60 * S],
      ["Run", 20 * S],
    ],
  });
  const steps = [pending("Set up job"), pending("Run"), pending("Build"), pending("Run"), pending("New step")];
  assert.deepEqual(ghostSteps(steps, ghost), [5 * S, 10 * S, 60 * S, 20 * S, null], "repeated names match in order");
  const changed = [pending("a"), pending("b"), pending("c"), pending("Build")];
  assert.equal(ghostSteps(changed, ghost), null, "one match in four is a different workflow");
  assert.equal(ghostSteps(steps, null), null);
});

test("how long a step has taken", () => {
  assert.equal(stepMs(done("a", 7 * S), NOW), 7 * S);
  assert.equal(stepMs({ name: "a", status: "in_progress", at: iso(59 * MIN) }, T0 + 60 * MIN), MIN);
  assert.equal(stepMs({ name: "a", status: "in_progress" }, NOW), null, "no start time");
  assert.equal(stepMs(pending("a"), NOW), null);
});

test("the step bar lays steps along one time axis and puts the ghost's ticks on it", () => {
  const ghost = rec();
  const steps = [done("Set up job", 5 * S), done("Build", 90 * S), now("Test", 30 * S)];
  const L = stepLayout(steps, NOW, 100 * S, ghost);
  assert.deepEqual(
    L.segments.map((s) => [s.start, s.len]),
    [
      [0, 5 * S],
      [5 * S, 90 * S],
      [95 * S, 30 * S],
    ],
  );
  assert.deepEqual(
    L.ticks.map((t) => t.at),
    [5 * S, 65 * S, 185 * S],
    "where the ghost finished each step",
  );
  assert.equal(L.total, 185 * S, "the ghost's finish line is past this bar's end, so the axis stretches to it");
  assert.deepEqual(
    L.segments.map((s) => s.ghost),
    [5 * S, 60 * S, 120 * S],
  );
});

test("steps still to come share the time left the way the ghost spent it", () => {
  const ghost = rec({
    steps: [
      ["a", 10 * S],
      ["b", 30 * S],
      ["c", 10 * S],
    ],
  });
  const steps = [done("a", 10 * S), pending("b"), pending("c")];
  const L = stepLayout(steps, NOW, 80 * S, ghost);
  assert.deepEqual(
    L.segments.map((s) => s.len),
    [10 * S, 60 * S, 20 * S],
  );
  const plain = stepLayout(steps, NOW, 80 * S, null);
  assert.deepEqual(
    plain.segments.map((s) => s.len),
    [10 * S, 40 * S, 40 * S],
    "without a ghost, evenly",
  );
  assert.equal(plain.ticks.length, 0);
});

test("the gap to the ghost: finished steps count, the running one only once it is over", () => {
  const ghost = rec();
  const behind = ghostGap([done("Set up job", 5 * S), done("Build", 90 * S), now("Test", 30 * S)], NOW, ghost);
  assert.equal(behind.ms, 30 * S, "Build lost 30s; Test is still within the ghost's time");
  assert.deepEqual([behind.worst.name, behind.worst.ms], ["Build", 30 * S]);

  const overdue = ghostGap([done("Set up job", 5 * S), done("Build", 60 * S), now("Test", 150 * S)], NOW, ghost);
  assert.equal(overdue.ms, 30 * S, "Test has run 30s past the ghost's time for it");
  assert.equal(overdue.worst.name, "Test");

  const ahead = ghostGap([done("Set up job", 4 * S), done("Build", 45 * S), now("Test", 10 * S)], NOW, ghost);
  assert.equal(ahead.ms, -16 * S);
  assert.equal(ahead.worst, null);

  assert.equal(
    ghostGap([now("Set up job", 1 * S), pending("Build"), pending("Test")], NOW, ghost),
    null,
    "nothing to compare yet",
  );
  assert.equal(ghostGap([done("Build", 1 * S)], NOW, null), null);
});

test("bays carry the ghost of the job they run", () => {
  const target = {
    id: "t1",
    name: "Pi",
    label: "pi-k3s",
    hosts: ["my-pi"],
    slotsPerNode: 1,
    ok: true,
    checkedAt: NOW,
    nodes: [{ name: "n1", cpuM: 4000, mem: 8e9, ready: true, schedulable: true }],
    pods: [{ name: "r-1", repo: "app", phase: "Running", node: "n1", startedAt: iso(0) }],
    vitals: null,
    runnerCpuM: 1200,
    repos: [],
  };
  const j = {
    id: 7,
    name: "build",
    branch: "main",
    targetId: "t1",
    runner: "r-1",
    status: "in_progress",
    conclusion: null,
    createdAt: iso(0),
    startedAt: iso(MIN),
    steps: [done("Build", 50 * S), now("Test", 10 * S)],
  };
  const data = {
    targets: [target],
    github: { checkedAt: NOW },
    repos: [{ owner: "acme", name: "app", url: "u", targetIds: ["t1"] }],
    jobs: { "acme/app": [j] },
  };
  const best = rec();
  const m = buildModel(data, NOW, 6 * 60 * MIN, [rec({ steps: [["Build", 300 * S]] }), best]);
  const bay = m.targets[0].nodes[0].bays[0];
  assert.equal(bay.ghost.id, best.id);
  assert.equal(buildModel(data, NOW, 6 * 60 * MIN, []).targets[0].nodes[0].bays[0].ghost, null);
});
