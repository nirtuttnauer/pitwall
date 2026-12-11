import assert from "node:assert/strict";
import { test } from "node:test";
import { demoHistory, demoState } from "../src/demo.js";
import { displaySummary, displayText, HOT_C } from "../src/display.js";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const demo = () => demoState(NOW);
const MIN = 60e3;

test("the demo's summary: bays, queue, running jobs and the host", () => {
  const s = displaySummary(demo(), NOW, demoHistory(NOW));
  assert.equal(s.v, 1);
  assert.equal(s.lamp, "green");
  assert.deepEqual(s.bays, { busy: 3, total: 9, stuck: 0 });
  assert.equal(s.queue.count, 3);
  assert.equal(s.queue.oldestS, 300);
  assert.equal(s.running.length, 3);
  assert.deepEqual(
    s.running.map((r) => [r.repo, r.elapsedS]),
    [
      ["webshop", 540],
      ["api", 240],
      ["webshop", 120],
    ],
  );
  assert.ok(s.running.every((r) => Number.isInteger(r.leftS)));
  assert.deepEqual(
    s.queued.map((q) => q.repo),
    ["api", "webshop", "docs"],
  );
  assert.deepEqual(s.hosts, [
    { name: "garage-pi", ok: true, tempC: 58, load: 85, memPct: 51, diskPct: 53, throttled: false },
  ]);
  assert.match(s.sig, /^[0-9a-f]{8}$/);
});

test("every number is a whole number, for a microcontroller's parser", () => {
  const walk = (x) =>
    typeof x === "number"
      ? assert.ok(Number.isInteger(x), String(x))
      : x && typeof x === "object" && Object.values(x).forEach(walk);
  walk(displaySummary(demo(), NOW, demoHistory(NOW)));
});

test("max caps the lists; the counts stay whole", () => {
  const s = displaySummary(demo(), NOW, [], { max: 1 });
  assert.equal(s.running.length, 1);
  assert.equal(s.queued.length, 1);
  assert.equal(s.queue.count, 3);
  assert.equal(s.bays.busy, 3);
});

test("sig stays put as the clocks tick, and moves when a job finishes", () => {
  const state = demo();
  const a = displaySummary(state, NOW).sig;
  assert.equal(displaySummary(state, NOW + 20e3).sig, a, "only the elapsed times changed");
  const finished = structuredClone(state);
  const job = Object.values(finished.jobs)
    .flat()
    .find((j) => j.status === "in_progress");
  Object.assign(job, { status: "completed", conclusion: "success", completedAt: new Date(NOW).toISOString() });
  assert.notEqual(displaySummary(finished, NOW).sig, a);
});

test("lamp: red when main's latest run failed, naming the repo", () => {
  const state = demo();
  const onMain = state.jobs["acme/api"].filter((j) => j.branch === "main" && j.status === "completed");
  const latest = onMain.reduce((a, b) => (Date.parse(b.createdAt) > Date.parse(a.createdAt) ? b : a));
  latest.conclusion = "failure";
  const s = displaySummary(state, NOW);
  assert.equal(s.lamp, "red");
  assert.deepEqual(s.broken, ["api"]);
  assert.equal(s.why, "api main failing");
});

test("lamp: a failure on a feature branch doesn't turn it red", () => {
  const state = demo();
  for (const j of Object.values(state.jobs).flat())
    if (j.status === "completed") j.conclusion = j.branch === "main" ? "success" : "failure";
  const s = displaySummary(state, NOW);
  assert.deepEqual(s.broken, []);
  assert.notEqual(s.lamp, "red");
});

test("lamp: red when a target is down, and the host shows as down", () => {
  const state = demo();
  Object.assign(state.targets[0], { ok: false, error: "ssh: connect timed out" });
  const s = displaySummary(state, NOW);
  assert.equal(s.lamp, "red");
  assert.equal(s.why, "garage is down");
  assert.deepEqual(s.hosts, [{ name: "garage", ok: false, error: "ssh: connect timed out" }], "no stale readings");
});

test("lamp: red when GitHub can't be reached", () => {
  const state = demo();
  state.github.ok = false;
  assert.equal(displaySummary(state, NOW).lamp, "red");
});

test("lamp: amber for a long queue, a hot host, or a stuck runner", () => {
  const long = demo();
  const q = Object.values(long.jobs)
    .flat()
    .find((j) => j.status === "queued");
  q.createdAt = new Date(NOW - 25 * MIN).toISOString();
  assert.deepEqual([displaySummary(long, NOW).lamp, displaySummary(long, NOW).why], ["amber", "Queue waiting 25m"]);

  const hot = demo();
  hot.targets[0].vitals.tempMilliC = (HOT_C + 3) * 1000;
  assert.deepEqual([displaySummary(hot, NOW).lamp, displaySummary(hot, NOW).why], ["amber", "garage-pi hot"]);

  const stuck = demo();
  stuck.targets[0].pods.push({
    name: "pi-k3s-runner-zzzzz",
    repo: "api",
    phase: "Running",
    node: "attic-nuc",
    startedAt: new Date(NOW - 12 * MIN).toISOString(),
  });
  const s = displaySummary(stuck, NOW);
  assert.equal(s.lamp, "amber");
  assert.equal(s.bays.stuck, 1);
  assert.equal(s.why, "1 runner stuck");
});

test("lamp: off until the first GitHub check, with nothing configured", () => {
  const s = displaySummary({ targets: [], repos: [], jobs: {}, github: { ok: true, checkedAt: null }, now: NOW }, NOW);
  assert.equal(s.lamp, "off");
  assert.deepEqual(s.bays, { busy: 0, total: 0, stuck: 0 });
  assert.deepEqual([s.running, s.queued, s.hosts, s.last], [[], [], [], null]);
});

test("text: plain ASCII lines no wider than asked, clocks kept on the right", () => {
  const s = displaySummary(demo(), NOW, demoHistory(NOW));
  s.running[0].job = "Browser tests 🧪 (Chromium)";
  for (const width of [16, 20, 40]) {
    const lines = displayText(s, width).trimEnd().split("\n");
    assert.ok(
      lines.every((l) => l.length <= width && /^[\x20-\x7e]*$/.test(l)),
      `${width}: ${lines}`,
    );
    assert.equal(lines[0], "GREEN 3/9 Q3".slice(0, width));
    assert.match(lines[2], / 9:00$/);
  }
  assert.equal(displayText(s, 20).split("\n")[2], "> webshop Brow~ 9:00");
});
