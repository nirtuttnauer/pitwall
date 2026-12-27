import assert from "node:assert/strict";
import { test } from "node:test";
import {
  during,
  EVERY_MS,
  healthLines,
  healthSample,
  healthSince,
  healthSpans,
  KEEP_MS,
  parseHealth,
  pruneHealth,
} from "../src/health.js";

const NOW = Date.parse("2026-06-01T00:00:00Z");
const target = (vitals, pods) => ({ id: "pi", vitals, ...(pods ? { pods } : {}) });
const vitals = {
  cpus: 4,
  load: 2,
  memTotal: 8e9,
  memAvailable: 2e9,
  tempMilliC: 45500,
  k3sRestarts: 3,
  freqKHz: 1_800_000,
  disk: [100, 55],
  swap: [10, 2],
};

test("healthSample turns vitals into one sample, with fractions and no missing keys", () => {
  assert.deepEqual(healthSample(target(vitals), NOW), {
    t: NOW,
    target: "pi",
    load: 0.5,
    mem: 0.75,
    temp: 45.5,
    restarts: 3,
    freq: 1800,
    disk: 0.55,
    swap: 0.2,
  });
  assert.equal(healthSample({ id: "pi" }, NOW), null, "a target that hasn't answered yet");
});

test("healthSample leaves out what wasn't read, rather than writing zeros", () => {
  const s = healthSample(target({ cpus: 4, load: 1 }), NOW);
  assert.deepEqual(Object.keys(s).sort(), ["load", "t", "target"]);
});

test("healthSample reads the Pi's throttle flags as booleans", () => {
  const flags = (hex) => healthSample(target({ ...vitals, throttled: hex }), NOW);
  assert.deepEqual(
    [flags("0").under, flags("0").capped, flags("0").throttled, flags("0").soft],
    [false, false, false, false],
  );
  const all = flags("f");
  assert.deepEqual([all.under, all.capped, all.throttled, all.soft], [true, true, true, true]);
  assert.equal(flags("1").under, true);
  assert.equal(flags("1").throttled, false);
  assert.equal("under" in healthSample(target(vitals), NOW), false, "no flags reading, no flags");
});

test("healthSample computes rates and CPU from the previous sample's counters", () => {
  const prev = {
    t: NOW - 60_000,
    vitals: { net: [100, 200], diskIo: [1000, 2000], cpuStat: [100, 200] },
  };
  const s = healthSample(target({ ...vitals, net: [400, 800], diskIo: [4000, 6000], cpuStat: [130, 260] }), NOW, prev);
  assert.equal(s.rx, 5);
  assert.equal(s.tx, 10);
  assert.equal(s.rd, 50);
  assert.equal(s.wr, 67);
  assert.equal(s.cpu, 0.5);
  // No previous sample: no rates, only what one sample can say.
  const first = healthSample(target({ ...vitals, net: [400, 800] }), NOW);
  assert.equal("rx" in first, false);
  // A counter that went backwards means the host rebooted: no rate.
  const reset = healthSample(target({ ...vitals, net: [50, 900] }), NOW, prev);
  assert.equal("rx" in reset, false);
  assert.equal("tx" in reset, true);
});

test("healthSample counts the runner pods and what they use", () => {
  const pods = [
    { phase: "Running", usage: { cpuM: 100, mem: 1000 } },
    { phase: "Running", usage: { cpuM: 50, mem: 500 } },
    { phase: "Running" }, // starting: counted, nothing used yet
    { phase: "Pending", usage: { cpuM: 999, mem: 999 } },
  ];
  const s = healthSample(target(vitals, pods), NOW);
  assert.equal(s.runners, 3);
  assert.equal(s.runnerCpu, 150);
  assert.equal(s.runnerMem, 1500);
  assert.equal("runners" in healthSample(target(vitals), NOW), false, "a target with no pods says nothing");
});

test("healthSince sends only what came after, or everything", () => {
  const samples = [{ t: NOW - 2000 }, { t: NOW - 500 }, { t: NOW }];
  assert.deepEqual(healthSince(samples, NOW - 1000), samples.slice(1));
  for (const since of [undefined, null, 0, -1, Number.NaN]) assert.equal(healthSince(samples, since), samples);
});

test("parseHealth keeps whole samples, and healthLines round-trips them", () => {
  const good = { t: NOW, target: "pi", load: 1 };
  const text = [JSON.stringify(good), "", "not json", JSON.stringify({ t: "x" }), JSON.stringify({ t: NOW })].join(
    "\n",
  );
  assert.deepEqual(parseHealth(text), [good]);
  assert.deepEqual(parseHealth(null), []);
  assert.deepEqual(parseHealth(healthLines([good]).join("\n")), [good]);
});

test("pruneHealth keeps the last 30 days", () => {
  const samples = [{ t: NOW - KEEP_MS }, { t: NOW - KEEP_MS - 1 }, { t: NOW }];
  assert.deepEqual(pruneHealth(samples, NOW), [samples[0], samples[2]]);
});

test("during says what one host went through in a span", () => {
  const samples = [
    { t: NOW - 10 * EVERY_MS, target: "pi", load: 1, restarts: 3 },
    { t: NOW - 5 * EVERY_MS, target: "pi", load: 4, restarts: 3, under: true },
    { t: NOW - 6 * EVERY_MS, target: "nuc", load: 9 },
    { t: NOW - 1 * EVERY_MS, target: "pi", load: 2, restarts: 1 }, // the counter reset: a reboot
    { t: NOW + 5 * EVERY_MS, target: "pi", load: 8 }, // after the span
  ];
  assert.deepEqual(during(samples, "pi", NOW - 10 * EVERY_MS, NOW - 1 * EVERY_MS), {
    samples: 3,
    maxLoad: 4,
    restarted: true,
    under: true,
  });
  assert.deepEqual(during([], "pi", NOW - 10 * EVERY_MS, NOW), {
    samples: 0,
    maxLoad: 0,
    restarted: false,
    under: false,
  });
});

test("healthSpans finds the same samples as a pass over all of them, in any order", () => {
  // Two targets interleaved, with gaps, missing readings and a reboot, then shuffled as a merged bundle can be.
  const samples = Array.from({ length: 400 }, (_, i) => ({
    t: NOW + (i + (i % 7 === 0 ? 3 : 0)) * EVERY_MS,
    target: i % 3 ? "pi" : "nuc",
    ...(i % 5 ? { load: (i * 37) % 11 } : {}),
    ...(i % 4 ? { restarts: i < 250 ? 2 : 0 } : {}),
    under: i % 41 === 0,
  }));
  const mixed = samples.map((_, i) => samples[(i * 149) % samples.length]);
  const spans = healthSpans(mixed);
  for (const target of ["pi", "nuc", "gone"])
    for (let a = -5; a < 410; a += 13)
      for (const len of [0, 1, 20, 500]) {
        const from = NOW + a * EVERY_MS;
        const to = from + len * EVERY_MS;
        const inside = samples.filter((s) => s.target === target && s.t >= from - EVERY_MS && s.t <= to + EVERY_MS);
        const counts = new Set(inside.map((s) => s.restarts).filter(Number.isFinite));
        assert.deepEqual(spans(target, from, to), {
          samples: inside.length,
          maxLoad: Math.max(0, ...inside.map((s) => s.load ?? 0)),
          restarted: counts.size > 1,
          under: inside.some((s) => s.under),
        });
      }
});
