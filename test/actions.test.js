import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAction, runAction, ACTIONS } from "../src/actions.js";
import { excerpt } from "../src/log.js";

const state = { repos: [{ owner: "acme", name: "app" }] };

test("actions map to the right GitHub endpoints", () => {
  assert.deepEqual(ACTIONS.sort(), ["cancelRun", "rerunFailed", "rerunJob"]);
  assert.equal(checkAction(state, { action: "rerunJob", repo: "acme/app", id: 7 }), "/repos/acme/app/actions/jobs/7/rerun");
  assert.equal(checkAction(state, { action: "rerunFailed", repo: "acme/app", id: 7 }), "/repos/acme/app/actions/runs/7/rerun-failed-jobs");
  assert.equal(checkAction(state, { action: "cancelRun", repo: "acme/app", id: 7 }), "/repos/acme/app/actions/runs/7/cancel");
});

test("refuses unknown actions, repos no target serves, and odd ids", () => {
  const bad = (req, re) => assert.throws(() => checkAction(state, req), re);
  bad({ action: "deleteRepo", repo: "acme/app", id: 1 }, /Unknown action/);
  bad({ action: "constructor", repo: "acme/app", id: 1 }, /Unknown action/);
  bad({ action: "rerunJob", repo: "someone/else", id: 1 }, /isn't served/);
  bad({ action: "rerunJob", repo: "acme/app/../../x", id: 1 }, /isn't served/);
  for (const id of ["7", 7.5, -1, 0, NaN, null, "1/../../x"]) bad({ action: "rerunJob", repo: "acme/app", id }, /Bad job or run id/);
});

test("runAction posts once and surfaces GitHub's error", async () => {
  const sent = [];
  const poller = { state, request: async (m, p) => sent.push([m, p]), refresh() {} };
  await runAction(poller, { action: "cancelRun", repo: "acme/app", id: 9 });
  assert.deepEqual(sent, [["POST", "/repos/acme/app/actions/runs/9/cancel"]]);
  const failing = { state, request: async () => { throw new Error("Resource not accessible by integration"); }, refresh() {} };
  await assert.rejects(runAction(failing, { action: "rerunJob", repo: "acme/app", id: 9 }), /not accessible/);
});

test("log excerpt starts shortly before the first error and strips timestamps", () => {
  const raw = [
    ...Array.from({ length: 200 }, (_, i) => `2026-01-10T12:00:00.1234567Z line ${i}`),
    "2026-01-10T12:00:01.0000000Z ##[group]Run npm test",
    "2026-01-10T12:00:02.0000000Z [command]/usr/bin/npm test",
    "2026-01-10T12:00:03.0000000Z ##[endgroup]",
    "2026-01-10T12:00:04.0000000Z ##[error]Process completed with exit code 1.",
    "2026-01-10T12:00:05.0000000Z after",
    "",
  ].join("\r\n");
  const ex = excerpt(raw);
  assert.equal(ex.skipped, 123, "203 lines before the error, keep 80");
  assert.equal(ex.lines[0].text, "line 123");
  const err = ex.lines[ex.firstError];
  assert.deepEqual(err, { kind: "error", text: "Process completed with exit code 1." });
  assert.ok(ex.lines.some((l) => l.kind === "group" && l.text === "Run npm test"));
  assert.ok(ex.lines.some((l) => l.kind === "command" && l.text === "$ /usr/bin/npm test"));
  assert.ok(!ex.lines.some((l) => l.text.includes("endgroup")));
  assert.equal(ex.lines.at(-1).text, "after");
});

test("log excerpt with no error shows the end, capped", () => {
  const ex = excerpt(Array.from({ length: 1000 }, (_, i) => `l${i}`).join("\n"));
  assert.equal(ex.lines.length, 600);
  assert.equal(ex.firstError, -1);
  assert.equal(ex.lines.at(-1).text, "l999");
  assert.deepEqual(excerpt("").lines, []);
});

test("log excerpt drops color codes and control characters", () => {
  const ex = excerpt("2026-01-10T12:00:00.0Z \x1b[31;1mFAIL\x1b[0m src/a.test.js\x07\r\n\x1b[2Kdone");
  assert.deepEqual(ex.lines.map((l) => l.text), ["FAIL src/a.test.js", "done"]);
});
