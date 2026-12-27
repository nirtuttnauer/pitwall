import assert from "node:assert/strict";
import { test } from "node:test";
import { sameState, stateAnswers, stateReader } from "../src/state-feed.js";

/** A server and a page joined through JSON, as over HTTP. */
function pair(state) {
  const s = { state, now: 1000, asked: [], hashed: 0 };
  const answers = stateAnswers((text) => {
    s.hashed++;
    return `${text.length}/+${text}`; // needs escaping in a query
  });
  s.read = stateReader(async (query) => {
    const text = JSON.stringify(answers(s.state, s.now++, new URLSearchParams(query).get("jobs")));
    s.asked.push(JSON.parse(text));
    return JSON.parse(text);
  });
  return s;
}
const start = () => ({ targets: [{ id: "t", checkedAt: 1 }], jobs: { "acme/app": [{ id: 1, status: "queued" }] } });

test("the job list is sent once, then only when it changed", async () => {
  const s = pair(start());
  const first = await s.read();
  const second = await s.read();
  assert.deepEqual(second.jobs, s.state.jobs);
  assert.ok("jobs" in s.asked[0] && !("jobs" in s.asked[1]));
  assert.equal(s.hashed, 1);
  assert.ok(sameState(first, second));
  assert.equal(second.now, 1001, "the clock still moves");

  s.state = { ...s.state, jobs: { "acme/app": [{ id: 1, status: "in_progress" }] } };
  const third = await s.read();
  assert.ok(!sameState(second, third));
  assert.deepEqual(third.jobs, s.state.jobs);

  // The same list polled again is a new object, but not news.
  s.state = structuredClone(s.state);
  assert.ok(sameState(third, await s.read()));
  assert.ok(!("jobs" in s.asked.at(-1)));
});

test("a change elsewhere arrives without the job list, and the list is kept", async () => {
  const s = pair(start());
  const first = await s.read();
  s.state.targets[0].checkedAt = 2; // the poller changes targets in place
  const second = await s.read();
  assert.ok(!sameState(first, second));
  assert.equal(second.targets[0].checkedAt, 2);
  assert.equal(second.jobs, first.jobs);
});

test("an answer that is always whole (the demo, an older server) still works", async () => {
  let n = 0;
  const read = stateReader(async (query) => {
    assert.equal(query, "");
    return { now: n, targets: [], jobs: { a: [n++] } };
  });
  const first = await read();
  const second = await read();
  assert.deepEqual(second.jobs, { a: [1] });
  assert.ok(!sameState(first, second));
  assert.ok(!sameState(null, first));
});
