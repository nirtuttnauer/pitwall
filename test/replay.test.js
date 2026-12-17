import assert from "node:assert/strict";
import { test } from "node:test";
import { demoHistory } from "../src/demo.js";
import {
  advance,
  BOXED_MS,
  buildReplay,
  dayStart,
  firstMoment,
  frameAt,
  parseReplayHash,
  replayDay,
  replayDays,
  replayHash,
  resultKind,
} from "../src/replay.js";
import { MIN } from "./helpers.js";

const DAY0 = new Date(2026, 11, 10).getTime(); // local midnight
const at = (h, m = 0) => DAY0 + (h * 60 + m) * MIN;
let id = 1;
const rec = (created, started, completed, over = {}) => ({
  id: id++,
  repo: "acme/app",
  name: "build",
  branch: "main",
  sha: "abc",
  target: "t1",
  result: "success",
  failed: null,
  created,
  started,
  completed,
  ...over,
});
const T1 = [{ id: "t1", name: "garage", slots: 2 }];

test("jobs go into the first free bay, and a third overlapping job opens an extra lane", () => {
  const h = [
    rec(at(9), at(9, 1), at(9, 30)),
    rec(at(9, 5), at(9, 6), at(9, 20)),
    rec(at(9, 10), at(9, 21), at(9, 40)), // takes bay 2 once it frees at 9:20
    rec(at(9, 12), at(9, 12), at(9, 15)), // history had a third runner then
  ];
  const rp = buildReplay(h, DAY0, DAY0 + 864e5, T1);
  const lanes = rp.targets[0].lanes.map((l) => l.map((j) => j.id));
  assert.deepEqual(lanes, [[h[0].id], [h[1].id, h[2].id], [h[3].id]]);
  assert.equal(rp.targets[0].slots, 2);
});

test("the wall at a moment: who is in which bay, who waits, and the score so far", () => {
  const h = [
    rec(at(9), at(9, 1), at(9, 30)),
    rec(at(9, 5), at(9, 6), at(9, 20), { result: "failure", failed: "Run tests" }),
    rec(at(9, 10), at(9, 31), at(9, 50)),
    rec(at(9, 11), null, at(9, 25), { result: "cancelled" }), // cancelled while waiting
  ];
  const rp = buildReplay(h, DAY0, DAY0 + 864e5, T1);
  const f = frameAt(rp, at(9, 15));
  assert.equal(f.running, 2);
  assert.equal(f.waiting, 2);
  assert.deepEqual(
    f.targets[0].waiting.map((j) => j.id),
    [h[2].id, h[3].id],
  );
  assert.equal(f.finished, 0);
  const bay = f.targets[0].bays[0];
  assert.equal(bay.state, "running");
  assert.equal(Math.round(bay.progress * 100), 48); // 14 of 29 minutes

  // Just after the failure, its bay still shows it, with the result; later it is free.
  const g = frameAt(rp, at(9, 21));
  assert.equal(g.targets[0].bays[1].state, "boxed");
  assert.equal(g.targets[0].bays[1].job.kind, "failure");
  assert.equal(g.failed, 1);
  assert.equal(frameAt(rp, at(9, 20) + BOXED_MS + 1).targets[0].bays[1].state, "free");
  assert.equal(frameAt(rp, at(9, 26)).cancelled, 1);
  assert.equal(frameAt(rp, at(9, 26)).waiting, 1);
});

test("queue depth, its peak, busy bays and failure marks", () => {
  const h = [
    rec(at(10), at(10), at(10, 30)),
    rec(at(10), at(10), at(10, 30)),
    rec(at(10, 1), at(10, 30), at(10, 40), { result: "failure" }),
    rec(at(10, 2), at(10, 30), at(10, 40)),
  ];
  const rp = buildReplay(h, at(10), at(11), T1, 60);
  assert.deepEqual(rp.peak, { queue: 2, at: at(10, 2) });
  assert.equal(rp.depth[15], 2);
  assert.equal(rp.depth[45], 0);
  assert.equal(rp.busy[15], 2);
  assert.deepEqual(
    rp.failures.map((j) => j.id),
    [h[2].id],
  );
});

test("a day is trimmed to the hours with jobs, and today stops at now", () => {
  const h = [rec(at(9, 40), at(9, 41), at(10)), rec(at(16, 10), at(16, 11), at(16, 50))];
  const rp = replayDay(h, DAY0, at(23), T1);
  assert.equal(rp.from, at(9));
  assert.equal(rp.to, at(18));
  const today = replayDay(h, at(12), at(12, 15), T1);
  assert.equal(today.to, at(11)); // half an hour past the last job seen by noon, to the hour
  assert.equal(replayDay([], DAY0, at(12), T1).to, at(12));
});

test("days with something to replay, newest first", () => {
  const h = [
    rec(at(9), at(9), at(9, 5)),
    rec(at(9) - 864e5, at(9) - 864e5, at(9, 5) - 864e5, { result: "failure" }),
    rec(at(10), at(10), at(10, 5)),
  ];
  assert.deepEqual(replayDays(h, at(12)), [
    { day: DAY0, jobs: 2, failed: 0 },
    { day: dayStart(DAY0 - 1), jobs: 1, failed: 1 },
  ]);
});

test("playback skips long quiet stretches but not short ones", () => {
  const h = [rec(at(9), at(9), at(9, 10)), rec(at(13), at(13), at(13, 10)), rec(at(13, 15), at(13, 15), at(13, 20))];
  const rp = buildReplay(h, at(8), at(14), T1);
  assert.equal(firstMoment(rp), at(8, 59));
  assert.equal(advance(rp, at(9, 5), MIN), at(9, 6)); // busy: one step
  assert.equal(advance(rp, at(9, 11), MIN), at(12, 59)); // quiet for hours: jump
  assert.equal(advance(rp, at(13, 11), MIN), at(13, 12)); // quiet for minutes: keep going
  assert.equal(advance(rp, at(13, 30), MIN), at(14)); // nothing left: the end
});

test("links: a moment survives the round trip, and bad ones are refused", () => {
  const t = at(14, 32);
  assert.equal(replayHash(t), "#replay=2026-12-10T14:32");
  assert.deepEqual(parseReplayHash(replayHash(t)), { day: DAY0, t });
  assert.deepEqual(parseReplayHash("#replay=2026-12-10"), { day: DAY0, t: null });
  assert.equal(parseReplayHash("#replay=2026-02-31T10:00"), null);
  assert.equal(parseReplayHash("#something"), null);
  assert.equal(parseReplayHash(""), null);
});

test("results map to the kinds the screens draw", () => {
  assert.equal(resultKind("success"), "success");
  assert.equal(resultKind("timed_out"), "failure");
  assert.equal(resultKind("cancelled"), "cancelled");
  assert.equal(resultKind(null), "cancelled");
});

test("the demo has a day worth replaying: bays fill and a queue forms", () => {
  const now = new Date(2026, 11, 11, 9).getTime();
  const h = demoHistory(now);
  const busiest = replayDays(h, now)
    .map((d) => replayDay(h, d.day, now, [{ id: "demo", name: "garage", slots: 9 }]))
    .sort((a, b) => b.peak.queue - a.peak.queue)[0];
  assert.ok(busiest.peak.queue >= 5, `queue peaked at ${busiest.peak.queue}`);
  // Soon after the rush arrives (runners take half a minute to pick a job up), every bay is
  // taken and jobs are still waiting.
  const full = [];
  for (let t = busiest.peak.at; t < busiest.peak.at + 10 * 60_000; t += 15_000) full.push(frameAt(busiest, t));
  assert.ok(
    full.some((f) => f.running >= 9 && f.waiting >= 3),
    full.map((f) => `${f.running}/${f.waiting}`).join(" "),
  );
  assert.ok(h.every((r) => r.completed <= now));
  assert.equal(new Set(h.map((r) => r.id)).size, h.length);
});
