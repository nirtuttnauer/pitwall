import assert from "node:assert/strict";
import { test } from "node:test";
import { healthSample, healthSince } from "../src/health.js";
import { bucketHealth, healthSummary, stepFor } from "../src/machine.js";
import { MIN } from "./helpers.js";

const T = Date.UTC(2026, 0, 10, 12);

const vitals = (over = {}) => ({
  load: 2,
  cpus: 4,
  memTotal: 8e9,
  memAvailable: 4e9,
  tempMilliC: 60000,
  throttled: "0x0",
  k3sRestarts: 0,
  cpuStat: [1000, 10000],
  diskIo: [5e9, 9e9],
  net: [1e9, 2e8],
  disk: [100e9, 40e9],
  swap: [2e9, 5e8],
  freqKHz: 1800000,
  ...over,
});

test("a health sample turns the host's counters into rates since the last sample", () => {
  const prev = { t: T - MIN, vitals: vitals() };
  const now = vitals({
    cpuStat: [1000 + 1800, 10000 + 2400],
    diskIo: [5e9 + 6e6, 9e9 + 6e7],
    net: [1e9 + 6e8, 2e8 + 6e6],
  });
  const target = {
    id: "t1",
    vitals: now,
    pods: [
      { phase: "Running", usage: { cpuM: 900, mem: 1e9 } },
      { phase: "Running", usage: null },
      { phase: "Pending", usage: null },
    ],
  };
  const s = healthSample(target, T, prev);
  assert.equal(s.cpu, 0.75, "1800 of 2400 jiffies busy");
  assert.equal(s.freq, 1800);
  assert.equal(s.disk, 0.4);
  assert.equal(s.swap, 0.25);
  assert.deepEqual([s.rd, s.wr, s.rx, s.tx], [1e5, 1e6, 1e7, 1e5], "bytes a second over the minute");
  assert.deepEqual([s.runners, s.runnerCpu, s.runnerMem], [2, 900, 1e9]);
  // No previous reading: no rates, and nothing undefined is kept.
  const first = healthSample(target, T);
  for (const k of ["cpu", "rx", "tx", "rd", "wr"]) assert.equal(k in first, false, k);
  // A reboot resets the counters: no negative rates.
  const rebooted = healthSample({ id: "t1", vitals: vitals({ net: [5, 5], cpuStat: [1, 10] }) }, T, prev);
  assert.equal("rx" in rebooted, false);
  assert.equal("cpu" in rebooted, false);
  // An older snapshot script sends none of the new readings.
  const old = healthSample({ id: "t1", vitals: { load: 1, cpus: 4, memTotal: 8e9, memAvailable: 4e9 } }, T, prev);
  assert.deepEqual(Object.keys(old).sort(), ["load", "mem", "t", "target"]);
});

test("the machine page asks only for samples after the ones it has", () => {
  const all = [1, 2, 3].map((i) => ({ t: T + i * MIN, target: "t1" }));
  assert.equal(healthSince(all, T + 2 * MIN).length, 1);
  assert.equal(healthSince(all, undefined).length, 3);
  assert.equal(healthSince(all, Number.NaN).length, 3);
});

test("samples fold into even buckets with averages, peaks, flags and gaps", () => {
  const samples = [
    { t: T, target: "t1", cpu: 0.2, temp: 50, restarts: 1 },
    { t: T + MIN, target: "t1", cpu: 0.6, temp: 70, under: true, restarts: 1 },
    { t: T + 2 * MIN, target: "t1", cpu: 0.4, restarts: 2 },
    // nothing for 2 minutes
    { t: T + 5 * MIN, target: "t1", cpu: 1, soft: true, throttled: true, restarts: 2 },
  ];
  const rows = bucketHealth(samples, T, T + 6 * MIN, 2 * MIN);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].n, 2);
  assert.equal(rows[0].cpu, 0.4);
  assert.equal(rows[0].cpuMax, 0.6);
  assert.equal(rows[0].temp, 60);
  assert.equal(rows[0].under, 1);
  assert.equal(rows[0].restarted, false);
  assert.equal(rows[1].n, 1);
  assert.equal(rows[1].restarted, true, "the counter moved");
  assert.equal(rows[1].temp, null, "no reading, no value");
  assert.equal(rows[2].throttled, 1);
  const sum = healthSummary(samples);
  assert.equal(sum.restarts, 1);
  assert.equal(sum.under, 1);
  assert.equal(sum.soft, 1);
  assert.deepEqual(sum.hottest, { v: 70, t: T + MIN });
  assert.equal(sum.busiest.v, 1);
});

test("each range gets about 240 points or fewer", () => {
  for (const range of [3600e3, 6 * 3600e3, 864e5, 7 * 864e5, 30 * 864e5]) {
    const step = stepFor(range);
    assert.ok(range / step <= 260, `${range}: ${range / step}`);
    assert.ok(step % MIN === 0);
  }
  assert.equal(stepFor(3600e3), MIN);
});
