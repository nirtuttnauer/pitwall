import assert from "node:assert/strict";
import { test } from "node:test";
import { groupChanges } from "../src/changes.js";
import { demoHistory, demoState } from "../src/demo.js";
import { displaySummary, displayText, HOT_C, LAYOUTS } from "../src/display.js";
import { buildModel } from "../src/model.js";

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

test("layouts: fleet is the default and the only document without extras", () => {
  const plain = displaySummary(demo(), NOW, demoHistory(NOW));
  assert.deepEqual(LAYOUTS, ["fleet", "wall", "prs"]);
  assert.equal(plain.layout, "fleet");
  assert.equal("targets" in plain, false);
  assert.equal("prs" in plain, false);
  assert.deepEqual(plain, displaySummary(demo(), NOW, demoHistory(NOW), { layout: "fleet" }));
});

test("wall layout: one line per target, every number whole", () => {
  const s = displaySummary(demo(), NOW, demoHistory(NOW), { layout: "wall" });
  assert.equal(s.layout, "wall");
  assert.equal("prs" in s, false);
  assert.deepEqual(s.targets, [
    { name: "garage", ok: true, error: null, busy: 3, total: 9, queued: 3, stuck: 0, oldestWaitS: 300 },
  ]);
  for (const t of s.targets)
    for (const v of Object.values(t)) if (typeof v === "number") assert.ok(Number.isInteger(v), String(v));
});

test("wall layout: a down target says so", () => {
  const state = demo();
  Object.assign(state.targets[0], { ok: false, error: "ssh: connect timed out" });
  const [target] = displaySummary(state, NOW, [], { layout: "wall" }).targets;
  assert.equal(target.ok, false);
  assert.equal(target.error, "ssh: connect timed out");
  assert.equal(displaySummary(demo(), NOW, [], { layout: "wall" }).targets[0].error, null);
});

test("wall layout lists more by default (12), and max still caps it", () => {
  const state = demo();
  // A few more running jobs, so there are more than the fleet's default 4 to list.
  for (const jobs of Object.values(state.jobs))
    for (const j of jobs.filter((j) => j.status === "in_progress"))
      jobs.push({ ...j, id: j.id + 10_000, runner: `extra-${j.id}` });
  assert.equal(displaySummary(state, NOW).running.length, 4, "the fleet keeps max 4");
  assert.equal(displaySummary(state, NOW, [], { layout: "wall" }).running.length, 6);
  assert.equal(displaySummary(state, NOW, [], { layout: "wall", max: 2 }).running.length, 2);
});

test("prs layout: the demo's changes, newest first, capped at 6", () => {
  const s = displaySummary(demo(), NOW, demoHistory(NOW), { layout: "prs" });
  assert.equal(s.layout, "prs");
  assert.equal("targets" in s, false);
  const model = buildModel(demo(), NOW, 3600e3, demoHistory(NOW));
  const all = groupChanges(model.activeRepos.flatMap((r) => r.jobs));
  assert.ok(all.length > 6, "the demo has more changes than the cap");
  assert.equal(s.prs.length, 6);
  assert.deepEqual(
    s.prs.map((p) => [p.key, p.title, p.kind, p.jobs, p.running, p.queued, p.failed, p.at]),
    all.slice(0, 6).map((c) => {
      const run = c.runs[0];
      return [
        c.key,
        run.title,
        run.kind,
        run.jobs.length,
        run.jobs.filter((j) => j.kind === "running").length,
        run.jobs.filter((j) => j.kind === "queued").length,
        run.jobs.filter((j) => j.kind === "failure").length,
        run.at,
      ];
    }),
  );
  for (const p of s.prs)
    for (const v of Object.values(p)) if (typeof v === "number") assert.ok(Number.isInteger(v), String(v));
});

test("an unknown layout is refused, naming the ones that exist", () => {
  assert.throws(
    () => displaySummary(demo(), NOW, [], { layout: "hologram" }),
    /Unknown layout "hologram": use fleet, wall or prs/,
  );
});

test("text: every layout keeps the common lines and adds its own", () => {
  const base = displaySummary(demo(), NOW, demoHistory(NOW));
  const wall = displaySummary(demo(), NOW, demoHistory(NOW), { layout: "wall" });
  const prs = displaySummary(demo(), NOW, demoHistory(NOW), { layout: "prs" });
  const common = (s) => displayText(s, 40).split("\n").slice(0, 2);
  assert.deepEqual(common(wall), common(base));
  assert.deepEqual(common(prs), common(base));
  assert.match(displayText(wall, 40), /^= garage 3\/9 Q3$/m);
  assert.match(displayText(prs, 40), /^# /m);
});
