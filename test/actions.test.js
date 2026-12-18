import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIONS, checkAction, runAction } from "../src/actions.js";
import { sections } from "../src/log.js";

const state = { repos: [{ owner: "acme", name: "app" }] };

test("actions map to the right GitHub endpoints", () => {
  assert.deepEqual([...ACTIONS].sort(), ["cancelRun", "rerunFailed", "rerunJob"]);
  assert.equal(
    checkAction(state, { action: "rerunJob", repo: "acme/app", id: 7 }),
    "/repos/acme/app/actions/jobs/7/rerun",
  );
  assert.equal(
    checkAction(state, { action: "rerunFailed", repo: "acme/app", id: 7 }),
    "/repos/acme/app/actions/runs/7/rerun-failed-jobs",
  );
  assert.equal(
    checkAction(state, { action: "cancelRun", repo: "acme/app", id: 7 }),
    "/repos/acme/app/actions/runs/7/cancel",
  );
});

test("refuses unknown actions, repos no target serves, and odd ids", () => {
  const bad = (req, re) => assert.throws(() => checkAction(state, req), re);
  bad({ action: "deleteRepo", repo: "acme/app", id: 1 }, /Unknown action/);
  bad({ action: "constructor", repo: "acme/app", id: 1 }, /Unknown action/);
  bad({ action: "rerunJob", repo: "someone/else", id: 1 }, /isn't served/);
  bad({ action: "rerunJob", repo: "acme/app/../../x", id: 1 }, /isn't served/);
  for (const id of ["7", 7.5, -1, 0, NaN, null, "1/../../x"])
    bad({ action: "rerunJob", repo: "acme/app", id }, /Bad job or run id/);
});

test("runAction posts once and surfaces GitHub's error", async () => {
  const sent = [];
  const poller = { state, request: async (m, p) => sent.push([m, p]), refresh() {} };
  await runAction(poller, { action: "cancelRun", repo: "acme/app", id: 9 });
  assert.deepEqual(sent, [["POST", "/repos/acme/app/actions/runs/9/cancel"]]);
  const failing = {
    state,
    request: async () => {
      throw new Error("Resource not accessible by integration");
    },
    refresh() {},
  };
  await assert.rejects(runAction(failing, { action: "rerunJob", repo: "acme/app", id: 9 }), /not accessible/);
});

test("log lines are filed under the step that was running, with timestamps stripped", () => {
  const steps = [
    { name: "Set up job", conclusion: "success", at: "2026-01-10T12:00:00Z", ms: 2000 },
    { name: "Run tests", conclusion: "failure", at: "2026-01-10T12:00:02Z", ms: 3000 },
  ];
  const raw = [
    "2026-01-10T12:00:00.1234567Z Preparing runner",
    "no timestamp: stays with the step before",
    "2026-01-10T12:00:02.5000000Z ##[group]Run npm test",
    "2026-01-10T12:00:02.6000000Z [command]/usr/bin/npm test",
    "2026-01-10T12:00:02.7000000Z ##[endgroup]",
    "2026-01-10T12:00:04.0000000Z ##[error]Process completed with exit code 1.",
    "2026-01-10T12:00:09.0000000Z Cleaning up orphan processes",
    "",
  ].join("\r\n");
  const [setup, tests, cleanup] = sections(raw, steps);
  assert.deepEqual(
    setup.lines.map((l) => l.text),
    ["Preparing runner", "no timestamp: stays with the step before"],
  );
  assert.equal(tests.name, "Run tests");
  assert.equal(tests.conclusion, "failure");
  assert.equal(tests.errors, 1);
  assert.deepEqual(tests.lines, [
    { kind: "group", text: "Run npm test" },
    { kind: "command", text: "$ /usr/bin/npm test" },
    { kind: "error", text: "Process completed with exit code 1." },
  ]);
  assert.equal(cleanup.name, "Clean up");
  assert.deepEqual(
    cleanup.lines.map((l) => l.text),
    ["Cleaning up orphan processes"],
  );
});

test("a log without step times is one section, capped to its last lines", () => {
  const [only, ...rest] = sections(Array.from({ length: 2000 }, (_, i) => `l${i}`).join("\n"));
  assert.equal(rest.length, 0);
  assert.equal(only.name, "Log");
  assert.equal(only.lines.length, 1500);
  assert.equal(only.skipped, 500);
  assert.equal(only.lines.at(-1).text, "l1999");
  assert.deepEqual(sections("")[0].lines, []);
});

test("log lines lose color codes and control characters", () => {
  const [s] = sections("2026-01-10T12:00:00.0Z \x1b[31;1mFAIL\x1b[0m src/a.test.js\x07\r\n\x1b[2Kdone");
  assert.deepEqual(
    s.lines.map((l) => l.text),
    ["FAIL src/a.test.js", "done"],
  );
});

test("live logs find the runner pod of a running job and refuse anything else", async () => {
  const { runnerPodFor, isKubeName, liveLogCommand } = await import("../src/livelog.js");
  const state = {
    jobs: {
      "acme/app": [
        { id: 1, status: "in_progress", runner: "r-abc12" },
        { id: 2, status: "completed", runner: "r-old" },
        { id: 3, status: "in_progress", runner: "r-gone" },
      ],
    },
    targets: [
      {
        host: "my-pi",
        hosts: ["my-pi", "backup"],
        pods: [
          { name: "r-abc12", namespace: "arc-app" },
          { name: "r-bad", namespace: "x; rm -rf ~" },
        ],
      },
    ],
  };
  assert.deepEqual(runnerPodFor(state, 1), { hosts: ["my-pi"], namespace: "arc-app", pod: "r-abc12" });
  assert.throws(() => runnerPodFor(state, 2), /isn't running/);
  assert.throws(() => runnerPodFor(state, 3), /gone/);
  assert.throws(() => runnerPodFor(state, 99), /Unknown job/);
  for (const bad of ["", "-x", "Arc", "a b", "a;id", "$(id)", "a\nb"]) assert.equal(isKubeName(bad), false, bad);
  assert.ok(liveLogCommand("echo hi", "arc-app", "r-abc12").startsWith("NS=arc-app POD=r-abc12\n"));
});
