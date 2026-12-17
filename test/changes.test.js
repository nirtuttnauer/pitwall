import assert from "node:assert/strict";
import { test } from "node:test";
// The interface's own logic is TypeScript; Node runs it directly by dropping the types.
import {
  changeKey,
  changeName,
  followedChange,
  followedStatus,
  groupChanges,
  rollup,
  startsIn,
} from "../src/ui/changes.ts";
import { MIN } from "./helpers.js";

const T = Date.parse("2026-01-10T12:00:00Z");
let id = 1;
const job = (over = {}) => ({
  id: id++,
  repo: "app",
  repoFull: "acme/app",
  branch: "feature",
  pr: 7,
  runId: 100,
  title: "Add the thing",
  name: "test",
  kind: "success",
  createdAt: new Date(T).toISOString(),
  ...over,
});

test("a run's state: anything still moving wins, then failure, then success", () => {
  const kinds = (...ks) => rollup(ks.map((kind) => job({ kind })));
  assert.equal(kinds("success", "failure", "running", "queued"), "running");
  assert.equal(kinds("success", "failure", "queued"), "queued");
  assert.equal(kinds("success", "failure", "cancelled"), "failure");
  assert.equal(kinds("success", "cancelled", "skipped"), "success");
  assert.equal(kinds("cancelled", "skipped"), "cancelled");
  assert.equal(kinds(), "cancelled");
});

test("a change is a pull request, or a branch pushed to without one", () => {
  assert.equal(changeKey(job()), "acme/app#7");
  assert.equal(changeKey(job({ pr: null })), "acme/app#branch:feature");
  assert.notEqual(changeKey(job()), changeKey(job({ repoFull: "acme/web" })), "the same number in another repo");
  const [pr, branch] = groupChanges([job(), job({ pr: null, branch: "main", runId: 1 })]);
  assert.equal(changeName(pr), "#7");
  assert.equal(changeName(branch), "main");
});

test("jobs group into changes and runs, newest first", () => {
  const at = (min) => new Date(T + min * MIN).toISOString();
  const changes = groupChanges([
    job({ runId: 1, createdAt: at(0), kind: "failure" }),
    job({ runId: 2, createdAt: at(10), name: "lint" }),
    job({ runId: 2, createdAt: at(10), name: "test", kind: "running" }),
    job({ pr: 9, runId: 3, createdAt: at(5), branch: "other" }),
    job({ pr: null, branch: "main", runId: 4, createdAt: at(20) }),
  ]);
  assert.deepEqual(
    changes.map((c) => c.key),
    ["acme/app#branch:main", "acme/app#7", "acme/app#9"],
    "ordered by each change's latest run",
  );
  const pr7 = changes[1];
  assert.deepEqual(
    pr7.runs.map((r) => [r.id, r.kind, r.jobs.length]),
    [
      [2, "running", 2],
      [1, "failure", 1],
    ],
  );
  assert.equal(pr7.runs[0].title, "Add the thing");
  assert.equal("byRun" in pr7, false, "the working index is not handed out");
});

test("when a waiting job should start, in words", () => {
  const q = (at, low = at, high = at) => ({ startsAt: T + at, startsLow: T + low, startsHigh: T + high });
  assert.equal(startsIn(q(10_000), T, false), "next up");
  assert.equal(startsIn(q(10_000), T, true), "when a bay frees up", "every bay busy: now means whenever one ends");
  assert.equal(startsIn(q(8 * MIN, 7 * MIN, 10 * MIN), T, true), "in ~8m", "a narrow range is one figure");
  assert.equal(startsIn(q(55 * MIN, 40 * MIN, 77 * MIN), T, true), "in 40m–1h 17m");
  assert.equal(startsIn(q(55 * MIN, 40 * MIN, 77 * MIN), T, true, true), "40m–1h 17m", "the short form");
  assert.equal(startsIn(q(8 * MIN, 7 * MIN, 10 * MIN), T, true, true), "~8m");
  assert.equal(startsIn(q(20 * MIN, -5 * MIN, 30 * MIN), T, true), "in 1m–30m", "the low end is never in the past");
  assert.equal(startsIn({ ...q(8 * MIN), stalled: true }, T, true), "stalled", "stuck runners: no estimate");
});

test("the followed pull request: found by key, and described by where it stands", () => {
  const model = (jobs, queue = [], runningCount = 0) => ({
    activeRepos: [{ jobs }],
    targets: [{ queue, runningCount, slots: 2 }],
  });
  const waiting = job({ runId: 50, kind: "queued" });
  const ahead = job({ pr: 3, runId: 40, kind: "queued", branch: "first" });
  const item = (j, min) => ({ job: j, startsAt: T + min * MIN, startsLow: T + min * MIN, startsHigh: T + min * MIN });

  assert.equal(followedChange(model([waiting]), null), null);
  assert.equal(followedChange(model([waiting]), "acme/app#404"), null, "its jobs are no longer listed");

  const m = model([waiting, ahead], [item(ahead, 2), item(waiting, 9), item(waiting, 12)], 2);
  const c = followedChange(m, "acme/app#7");
  assert.equal(c.runs[0].id, 50);
  assert.equal(followedStatus(m, c, T), "2 of 2 · in ~9m", "its place among the pushes and its first job's start");
  assert.equal(followedStatus(model([waiting]), c, T), "waiting", "queued on GitHub but not yet in any target's queue");

  const state = (kind) => {
    const done = model([job({ runId: 60, kind })]);
    return followedStatus(done, followedChange(done, "acme/app#7"), T);
  };
  assert.deepEqual(["running", "failure", "success", "cancelled"].map(state), [
    "running",
    "failed",
    "passed",
    "cancelled",
  ]);
});
