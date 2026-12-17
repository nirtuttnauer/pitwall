import assert from "node:assert/strict";
import { test } from "node:test";
import { demoHistory, demoState } from "../src/demo.js";
import { DURATION_BUCKETS, prometheusText, WAIT_BUCKETS } from "../src/metrics.js";
import { historyRec } from "./helpers.js";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const page = (state = demoState(NOW), history = demoHistory(NOW)) =>
  prometheusText(state, NOW, history, { version: "1.2.3" });

/** The samples on a page, as name{labels} -> value. */
function samples(text) {
  const out = new Map();
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{.*\})? (\S+)$/.exec(line);
    assert.ok(m, `not a sample line: ${line}`);
    out.set(`${m[1]}${m[2] ?? ""}`, Number(m[3] === "+Inf" ? Infinity : m[3]));
  }
  return out;
}

test("every line is a comment or a well-formed sample, and the page ends with a newline", () => {
  const text = page();
  assert.ok(text.endsWith("\n"));
  samples(text); // asserts on each line
});

test("each family's HELP and TYPE come once, before its samples", () => {
  const text = page();
  const types = text.split("\n").filter((l) => l.startsWith("# TYPE "));
  const names = types.map((l) => l.split(" ")[2]);
  assert.equal(new Set(names).size, names.length, "a family declared twice");
  for (const name of names) {
    const first = text.indexOf(`\n${name}`);
    assert.ok(first === -1 || first > text.indexOf(`# TYPE ${name} `), name);
  }
});

test("targets that share a name get distinct labels, so no series repeats", () => {
  const state = demoState(NOW);
  state.targets = [...state.targets, { ...state.targets[0], id: "second" }];
  const lines = page(state)
    .split("\n")
    .filter((l) => l.startsWith("pitwall_bays{"));
  assert.equal(lines.length, 2);
  assert.equal(new Set(lines).size, lines.length, "the same series twice");
});

test("the demo's numbers match what the dashboard and the desk display show", () => {
  const s = samples(page());
  assert.equal(s.get('pitwall_info{version="1.2.3"}'), 1);
  assert.equal(s.get('pitwall_target_up{target="garage"}'), 1);
  assert.equal(s.get("pitwall_github_up"), 1);
  assert.equal(s.get('pitwall_bays{target="garage"}'), 9);
  assert.equal(s.get('pitwall_bays_busy{target="garage"}'), 3);
  assert.equal(s.get('pitwall_runners_stuck{target="garage"}'), 0);
  assert.equal(s.get('pitwall_queue_jobs{target="garage"}'), 3);
  assert.equal(s.get('pitwall_queue_oldest_wait_seconds{target="garage"}'), 300);
  assert.equal(s.get('pitwall_jobs_running{repo="acme/webshop"}'), 2);
  assert.equal(s.get('pitwall_jobs_queued{repo="acme/docs"}'), 1);
  assert.equal(s.get('pitwall_host_temperature_celsius{target="garage",node="garage-pi"}'), 58);
  assert.equal(s.get('pitwall_host_throttled{target="garage",node="garage-pi"}'), 0);
});

test("finished jobs count by repo and result, from the stored history", () => {
  const at = (min) => NOW - min * 60e3;
  const rec = (id, repo, result, created, started, completed) =>
    historyRec({ id, repo, name: "test", result, created, started, completed });
  const history = [
    rec(1, "acme/app", "success", at(30), at(29), at(25)), // waited 60s, ran 240s
    rec(2, "acme/app", "success", at(20), at(20), at(19)), // waited 0s, ran 60s
    rec(3, "acme/app", "failure", at(10), at(9.5), at(2)), // waited 30s, ran 450s
    rec(4, "acme/lib", "cancelled", at(5), null, at(4)), // never started
  ];
  const s = samples(page(demoState(NOW), history));
  assert.equal(s.get('pitwall_jobs_finished_total{repo="acme/app",result="success"}'), 2);
  assert.equal(s.get('pitwall_jobs_finished_total{repo="acme/app",result="failure"}'), 1);
  assert.equal(s.get('pitwall_jobs_finished_total{repo="acme/lib",result="cancelled"}'), 1);

  assert.equal(s.get('pitwall_job_duration_seconds_count{repo="acme/app"}'), 3);
  assert.equal(s.get('pitwall_job_duration_seconds_sum{repo="acme/app"}'), 750);
  assert.equal(s.get('pitwall_job_duration_seconds_bucket{repo="acme/app",le="60"}'), 1);
  assert.equal(s.get('pitwall_job_duration_seconds_bucket{repo="acme/app",le="300"}'), 2);
  assert.equal(s.get('pitwall_job_duration_seconds_bucket{repo="acme/app",le="+Inf"}'), 3);
  // A cancelled job that never ran has no run time and no wait.
  assert.equal(s.get('pitwall_job_duration_seconds_count{repo="acme/lib"}'), 0);
  assert.equal(s.get('pitwall_job_wait_seconds_count{repo="acme/lib"}'), 0);

  assert.equal(s.get('pitwall_job_wait_seconds_count{repo="acme/app"}'), 3);
  assert.equal(s.get('pitwall_job_wait_seconds_sum{repo="acme/app"}'), 90);
  assert.equal(s.get('pitwall_job_wait_seconds_bucket{repo="acme/app",le="30"}'), 2);
});

test("histogram buckets only grow, and +Inf equals the count", () => {
  const s = samples(page());
  for (const [name, bounds] of [
    ["pitwall_job_duration_seconds", DURATION_BUCKETS],
    ["pitwall_job_wait_seconds", WAIT_BUCKETS],
  ]) {
    const counts = [...bounds.map(String), "+Inf"].map((le) => s.get(`${name}_bucket{repo="acme/api",le="${le}"}`));
    for (let i = 1; i < counts.length; i++) assert.ok(counts[i] >= counts[i - 1], `${name} le=${bounds[i]}`);
    assert.equal(counts.at(-1), s.get(`${name}_count{repo="acme/api"}`));
  }
});

test("a broken main shows as 1; a target that is down shows 0 and no stale vitals", () => {
  const state = demoState(NOW);
  const repo = "acme/webshop";
  const mains = state.jobs[repo].filter((j) => j.branch === "main" && j.status === "completed");
  const latest = mains.reduce((a, b) => (Date.parse(b.createdAt) > Date.parse(a.createdAt) ? b : a));
  latest.conclusion = "failure";
  state.targets[0] = { ...state.targets[0], ok: false, error: "ssh: timed out" };
  const text = page(state);
  const s = samples(text);
  assert.equal(s.get(`pitwall_main_failing{repo="${repo}"}`), 1);
  assert.equal(s.get('pitwall_target_up{target="garage"}'), 0);
  assert.ok(!text.includes("pitwall_host_temperature_celsius{"), "readings from a target that is down");
});

test("missing readings are left out, never written as 0", () => {
  const state = demoState(NOW);
  state.targets[0] = { ...state.targets[0], vitals: { ...state.targets[0].vitals, tempMilliC: null } };
  state.github = { ...state.github, rateRemaining: null };
  const text = page(state);
  assert.ok(!text.includes("pitwall_host_temperature_celsius{"));
  assert.ok(!/^pitwall_github_rate_limit_remaining /m.test(text));
  assert.ok(!/ NaN$/m.test(text));
});

test("label values are escaped", () => {
  const state = demoState(NOW);
  state.targets[0] = { ...state.targets[0], name: 'my "rack"\\\nnew' };
  const text = page(state);
  assert.ok(
    text.includes('pitwall_bays{target="my \\"rack\\"\\\\\\nnew"} 9'),
    text.split("\n").find((l) => l.startsWith("pitwall_bays{")),
  );
});

test("an empty server: no targets, no repos, no history", () => {
  const state = {
    targets: [],
    github: { ok: false, error: "Not checked yet", checkedAt: null, rateRemaining: null },
    repos: [],
    jobs: {},
  };
  const s = samples(prometheusText(state, NOW, []));
  assert.equal(s.get('pitwall_info{version=""}'), 1);
  assert.equal(s.size, 1);
});
