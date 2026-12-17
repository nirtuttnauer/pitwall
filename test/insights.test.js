import assert from "node:assert/strict";
import { test } from "node:test";
import { KEEP_MS, parseLines, prune, toLines } from "../src/history.js";
import { buildInsights } from "../src/insights.js";
import { historyRecord } from "../src/poller.js";
import { MIN } from "./helpers.js";

const DAY = 864e5;
const NOW = new Date(2026, 0, 30, 15, 0, 0).getTime(); // local 3pm, day 30 of a 30-day window
let id = 1;
/** A job that finished `daysAgo` days ago at local noon. */
const rec = (daysAgo, over = {}) => {
  const completed = new Date(2026, 0, 30 - daysAgo, 12, 0, 0).getTime();
  return {
    id: id++,
    repo: "acme/app",
    name: "build",
    branch: "main",
    sha: `sha${id}`,
    target: "t1",
    result: "success",
    failed: null,
    created: completed - 12 * MIN,
    started: completed - 10 * MIN,
    completed,
    steps: [
      ["compile", 6 * MIN],
      ["test", 3 * MIN],
    ],
    ...over,
  };
};

test("daily buckets: one per calendar day, newest last", () => {
  const ins = buildInsights([rec(0), rec(0, { result: "failure" }), rec(1), rec(29), rec(40)], NOW);
  assert.equal(ins.daily.length, 30);
  assert.deepEqual([ins.daily[29].jobs, ins.daily[28].jobs, ins.daily[0].jobs], [2, 1, 1]);
  assert.equal(ins.daily[29].passRate, 0.5);
  assert.equal(ins.daily[29].waitP50, 2 * MIN);
  assert.equal(ins.daily[29].runP50, 10 * MIN);
  assert.ok(Number.isNaN(ins.daily[10].passRate), "empty day has no rate");
  assert.equal(ins.total.jobs, 4, "the 40-day-old job is outside the window");
});

test("recent half against the half before", () => {
  const slowNow = [0, 1, 2]
    .map((d) => rec(d, { started: undefined }))
    .map((r) => ({ ...r, started: r.completed - 20 * MIN, created: r.completed - 30 * MIN }));
  const fastBefore = [20, 21, 22].map((d) => rec(d));
  const ins = buildInsights([...slowNow, ...fastBefore], NOW);
  assert.equal(ins.recent.runP50, 20 * MIN);
  assert.equal(ins.before.runP50, 10 * MIN);
  assert.equal(ins.recent.waitP50, 10 * MIN);
  assert.equal(ins.before.waitP50, 2 * MIN);
});

test("flaky: same job, same commit, failed and passed", () => {
  const history = [
    rec(1, { sha: "aaa", result: "failure", failed: "test" }),
    rec(1, { sha: "aaa", result: "success" }), // flaky
    rec(2, { sha: "bbb", result: "failure", failed: "test" }),
    rec(2, { sha: "bbb", result: "failure", failed: "test" }), // just broken
    rec(3, { sha: "ccc" }), // fine
    rec(1, { sha: "aaa", name: "lint", result: "failure" }), // other job, never passed
    rec(4, { sha: "ddd", result: "cancelled" }),
    rec(4, { sha: "ddd" }), // cancelled doesn't count
  ];
  const ins = buildInsights(history, NOW);
  assert.equal(ins.flaky.length, 1);
  assert.deepEqual(
    [ins.flaky[0].name, ins.flaky[0].flakyCommits, ins.flaky[0].commits, ins.flaky[0].step],
    ["build", 1, 4, "test"],
  );
});

test("slowest steps use passing jobs, with the earlier typical time for trend", () => {
  const history = [
    rec(0, {
      steps: [
        ["compile", 9 * MIN],
        ["test", 3 * MIN],
      ],
    }),
    rec(1, {
      steps: [
        ["compile", 9 * MIN],
        ["test", 3 * MIN],
      ],
    }),
    rec(20, {
      steps: [
        ["compile", 5 * MIN],
        ["test", 3 * MIN],
      ],
    }),
    rec(0, { result: "failure", steps: [["compile", 1 * MIN]] }), // ignored
  ];
  const [slowest, next] = buildInsights(history, NOW).steps;
  assert.deepEqual([slowest.step, slowest.p50, slowest.before, slowest.runs], ["compile", 9 * MIN, 5 * MIN, 3]);
  assert.equal(next.step, "test");
});

test("hours of the day and runner usage", () => {
  const a = rec(0, { cpuAvg: 900, cpuPeak: 1500, memPeak: 7e8 });
  const b = rec(1, { cpuAvg: 1100, cpuPeak: 1600, memPeak: 9e8 });
  const ins = buildInsights([a, b, rec(2)], NOW);
  const h = ins.hours[new Date(a.created).getHours()];
  assert.equal(h.jobs, 3);
  assert.equal(h.waitP50, 2 * MIN);
  assert.equal(
    ins.hours.reduce((s, x) => s + x.jobs, 0),
    3,
  );
  assert.deepEqual(ins.usage, [
    { repo: "acme/app", name: "build", runs: 2, cpuAvg: 1100, cpuPeak: 1600, memPeak: 9e8 },
  ]);
});

test("no history at all", () => {
  const ins = buildInsights([], NOW);
  assert.equal(ins.total.jobs, 0);
  assert.equal(ins.daysOfData, 0);
  assert.deepEqual([ins.flaky, ins.steps, ins.usage], [[], [], []]);
});

test("history records: shape, step durations, sampled usage", () => {
  const job = {
    id: 5,
    name: "build",
    branch: "main",
    sha: "abc",
    targetId: "t1",
    attempt: 2,
    conclusion: "failure",
    createdAt: "2026-01-10T12:00:00Z",
    startedAt: "2026-01-10T12:01:00Z",
    completedAt: "2026-01-10T12:06:00Z",
    steps: [
      { name: "compile", conclusion: "success", ms: 240000 },
      { name: "test", conclusion: "failure", ms: 60000 },
      { name: "skipped", conclusion: "skipped", ms: 0 },
    ],
  };
  const r = historyRecord("acme/app", job, { n: 4, cpuSum: 4000, cpuPeak: 1500.4, memPeak: 7e8 });
  assert.deepEqual(r, {
    id: 5,
    repo: "acme/app",
    name: "build",
    branch: "main",
    sha: "abc",
    target: "t1",
    attempt: 2,
    result: "failure",
    failed: "test",
    created: Date.parse("2026-01-10T12:00:00Z"),
    started: Date.parse("2026-01-10T12:01:00Z"),
    completed: Date.parse("2026-01-10T12:06:00Z"),
    steps: [
      ["compile", 240000],
      ["test", 60000],
    ],
    cpuAvg: 1000,
    cpuPeak: 1500,
    memPeak: 7e8,
  });
  assert.ok(!("cpuAvg" in historyRecord("acme/app", job, null)));
});

test("history records keep who ran the job, and leave it out when unknown", () => {
  const job = {
    id: 9,
    name: "build",
    branch: "claude/fix",
    conclusion: "success",
    steps: [],
    createdAt: "2026-01-10T12:00:00Z",
    startedAt: "2026-01-10T12:01:00Z",
    completedAt: "2026-01-10T12:02:00Z",
    author: { kind: "agent", name: "Claude", login: "dev", extra: "dropped" },
  };
  assert.deepEqual(historyRecord("acme/app", job, null).author, { kind: "agent", name: "Claude", login: "dev" });
  assert.ok(!("author" in historyRecord("acme/app", { ...job, author: undefined }, null)));
});

test("history file: round trip, damaged lines skipped, old and duplicate records pruned", () => {
  const a = rec(0),
    b = rec(1);
  const text = [...toLines([a, b]), "{broken", "", '"just a string"', JSON.stringify({ repo: "x" })].join("\n");
  assert.deepEqual(parseLines(text), [a, b]);
  const old = { ...rec(0), completed: NOW - KEEP_MS - DAY };
  const dup = { ...a, result: "failure" };
  assert.deepEqual(prune([a, b, old, dup], NOW), [dup, b]);
});

test("a re-run is recorded with a wait of zero, not a negative one", async () => {
  const { historyRecord } = await import("../src/poller.js");
  const r = historyRecord("acme/app", {
    id: 1,
    name: "test",
    branch: "main",
    conclusion: "success",
    steps: [],
    createdAt: "2026-01-10T12:10:00Z",
    startedAt: "2026-01-10T12:05:00Z",
    completedAt: "2026-01-10T12:08:00Z",
  });
  assert.equal(r.started - r.created, 0);
  const normal = historyRecord("acme/app", {
    id: 2,
    name: "test",
    branch: "main",
    conclusion: "success",
    steps: [],
    createdAt: "2026-01-10T12:00:00Z",
    startedAt: "2026-01-10T12:05:00Z",
    completedAt: "2026-01-10T12:08:00Z",
  });
  assert.equal(normal.started - normal.created, 5 * 60_000);
});
