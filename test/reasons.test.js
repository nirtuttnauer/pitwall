import assert from "node:assert/strict";
import { test } from "node:test";
import { during, healthLines, healthSample, KEEP_MS, parseHealth, pruneHealth } from "../src/health.js";
import { failureReasons, fixFirst } from "../src/reasons.js";
import { replay } from "../src/whatif.js";
import { MIN } from "./helpers.js";

const T = Date.parse("2026-01-10T12:00:00Z");
let id = 1;
const rec = (over = {}) => ({
  id: id++,
  repo: "acme/app",
  name: "test",
  branch: "main",
  sha: "a",
  target: "t1",
  result: "failure",
  failed: "Run tests",
  created: T,
  started: T + MIN,
  completed: T + 11 * MIN,
  ...over,
});

test("a health sample keeps load per core, memory in use, temperature and power flags", () => {
  const target = {
    id: "t1",
    vitals: {
      load: 8,
      cpus: 4,
      memTotal: 8e9,
      memAvailable: 2e9,
      tempMilliC: 51234,
      throttled: "0x50005",
      k3sRestarts: 4,
    },
  };
  assert.deepEqual(healthSample(target, T), {
    t: T,
    target: "t1",
    load: 2,
    mem: 0.75,
    temp: 51.2,
    under: true,
    capped: false,
    throttled: true,
    soft: false,
    restarts: 4,
  });
  const plain = healthSample(
    {
      id: "t1",
      vitals: {
        load: 1,
        cpus: 4,
        memTotal: 8e9,
        memAvailable: 4e9,
        tempMilliC: null,
        throttled: null,
        k3sRestarts: null,
      },
    },
    T,
  );
  assert.equal("under" in plain, false, "not a Raspberry Pi: no power flags");
  assert.equal("temp" in plain, false, "no sensor: no temperature, not 0°");
  assert.equal(healthSample({ id: "t1", vitals: null }, T), null);
  const lines = healthLines([
    { t: T, target: "t1", load: 1 },
    { t: T - KEEP_MS - 1, target: "t1", load: 1 },
  ]);
  assert.equal(pruneHealth(parseHealth(`${lines.join("\n")}\nnot json\n`), T).length, 1, "old and damaged lines go");
});

test("what the host went through while a job ran", () => {
  const samples = [0, 1, 2, 3].map((i) => ({
    t: T + i * MIN,
    target: "t1",
    load: i === 2 ? 4.5 : 1,
    restarts: i < 3 ? 4 : 5,
    under: i === 1,
  }));
  assert.deepEqual(during(samples, "t1", T, T + 2 * MIN), { samples: 4, maxLoad: 4.5, restarted: true, under: true });
  assert.equal(during(samples, "other", T, T + 2 * MIN).samples, 0);
});

test("failures are explained as starved, flaky or broken, or left alone", () => {
  const starved = rec({ sha: "s1", started: T, completed: T + 10 * MIN });
  const samples = [{ t: T + 5 * MIN, target: "t1", load: 3.4, restarts: 1 }];
  const flakyFail = rec({ name: "ui", sha: "f1", started: T + 60 * MIN, completed: T + 70 * MIN });
  const flakyPass = rec({
    name: "ui",
    sha: "f1",
    result: "success",
    failed: null,
    started: T + 80 * MIN,
    completed: T + 90 * MIN,
  });
  const brokenBefore = rec({
    name: "lint",
    sha: "b1",
    failed: "Run lint",
    started: T + 100 * MIN,
    completed: T + 101 * MIN,
  });
  const brokenNow = rec({
    name: "lint",
    sha: "b2",
    failed: "Run lint",
    started: T + 110 * MIN,
    completed: T + 111 * MIN,
  });
  const otherStep = rec({
    name: "lint",
    sha: "b3",
    failed: "Checkout",
    started: T + 120 * MIN,
    completed: T + 121 * MIN,
  });
  const reasons = failureReasons([starved, flakyFail, flakyPass, brokenBefore, brokenNow, otherStep], samples);
  assert.equal(reasons.get(starved.id), "starved");
  assert.equal(reasons.get(flakyFail.id), "flaky");
  assert.equal(reasons.get(brokenNow.id), "broken");
  assert.equal(reasons.has(brokenBefore.id), false, "the first failure has nothing before it to compare with");
  assert.equal(reasons.has(otherStep.id), false, "a different step is a different failure");
});

test("fix first ranks failures by the bay time they burned", () => {
  const long = [
    rec({ name: "e2e", failed: "Page checks", started: T, completed: T + 40 * MIN }),
    rec({ name: "e2e", failed: "Page checks", started: T, completed: T + 30 * MIN }),
  ];
  const short = [1, 2, 3].map(() => rec({ name: "lint", failed: "Run lint", started: T, completed: T + 2 * MIN }));
  const old = rec({ name: "old", started: T - 40 * 864e5, completed: T - 40 * 864e5 + 90 * MIN });
  const list = fixFirst(
    [...short, ...long, old, rec({ result: "success" })],
    new Map([[long[0].id, "flaky"]]),
    T + 60 * MIN,
  );
  assert.deepEqual(
    list.map((g) => [g.name, g.step, g.count, g.lostMs / MIN]),
    [
      ["e2e", "Page checks", 2, 70],
      ["lint", "Run lint", 3, 6],
    ],
  );
  assert.equal(list[0].reason, "flaky");
  assert.equal(list[1].reason, null);
});

test("replaying history through more bays shortens the waits", () => {
  // Four 10-minute jobs arrive together.
  const jobs = [1, 2, 3, 4].map((i) => ({ id: i, created: T, started: T, completed: T + 10 * MIN, memPeak: 3e9 }));
  const one = replay(jobs, 1, T + 60 * MIN),
    two = replay(jobs, 2, T + 60 * MIN, { nodeMem: 5e9 }),
    four = replay(jobs, 4, T + 60 * MIN, { nodeMem: 8e9 });
  assert.equal(one.jobs, 4);
  assert.equal(one.waitP90, 30 * MIN, "the last of four waits for three");
  assert.equal(two.waitP90, 10 * MIN);
  assert.equal(four.waitP90, 0);
  assert.equal(two.memOver, 0.5, "two 3 GB jobs together pass 5 GB, on every second start");
  assert.equal(four.memOver, 0.5, "three and four together pass 8 GB");
  assert.ok(Number.isNaN(one.memOver), "no node size given");
});
