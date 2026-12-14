// Demo smoke check: starts the browser server in demo mode and verifies the page and the
// data the runners and queue screens read, with no GitHub login. The demo is a seeded
// fiction (src/demo.js), so every run checks the same shape. CI runs this as
// `npm run smoke:demo`; it is the standing proof that the demo works from a cold start.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { demoState } from "../src/demo.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// The demo's promise: deterministic for a given time. Same instant in, same state out.
const at = 1_700_000_000_000;
assert.deepEqual(demoState(at), demoState(at), "demo state is deterministic for a given time");
console.log("ok - demo state is deterministic for a given time");

// No GitHub login: the tokens are scrubbed and PATH is an empty folder, so there is no `gh`
// or `ssh` to find either. The data folder is a throwaway one.
const data = await mkdtemp(join(tmpdir(), "pitwall-demo-"));
const emptyBin = join(data, "bin");
await mkdir(emptyBin);
const proc = spawn(process.execPath, ["server.js", "--demo"], {
  cwd: ROOT,
  env: { PATH: emptyBin, PORT: "0", PITWALL_DATA: join(data, "data") },
});

const base = await new Promise((resolve, reject) => {
  proc.stdout.on("data", (d) => {
    const m = String(d).match(/http:\/\/localhost:(\d+)/);
    if (m) resolve(`http://127.0.0.1:${m[1]}`);
  });
  proc.stderr.on("data", (d) => reject(new Error(String(d))));
  proc.on("exit", (code) => reject(new Error(`server exited ${code}`)));
});

try {
  const get = async (path) => {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 200, `GET ${path}`);
    return res;
  };

  // The page the screens live in, built by `npm run build:web`.
  const page = await get("/");
  assert.match(await page.text(), /<html/, "the page is served");
  console.log("ok - the page is served");

  const info = await (await get("/api/info")).json();
  assert.equal(info.demo, true, "the server says it is the demo");

  const state = await (await get("/api/state")).json();
  assert.equal(state.demo, true, "the state is the demo's");
  assert.ok(state.repos.length > 0, "the state has repos");
  // The demo's GitHub status is fiction, not an account: this whole run had no login.
  assert.equal(state.github.ok, true, "the demo's GitHub status is fine without a login");

  // The runners screen: nodes with live usage, and runner pods placed on them.
  const target = state.targets.find((t) => t.ok);
  assert.ok(target, "a target is up");
  assert.ok(target.nodes.length > 0, "the runners screen has nodes");
  for (const node of target.nodes) {
    assert.ok(node.name && node.usage, `node ${node.name} has usage`);
  }
  assert.ok(target.pods.length > 0, "the runners screen has runner pods");
  for (const pod of target.pods) {
    assert.ok(pod.name && pod.usage, `pod ${pod.name} has usage`);
  }
  console.log(`ok - the runners screen gets data (${target.nodes.length} nodes, ${target.pods.length} runner pods)`);

  // The queue screen: waiting jobs, each with what a queue row shows, and running jobs on
  // the pods above.
  const jobs = Object.values(state.jobs).flat();
  const queued = jobs.filter((j) => j.status === "queued");
  assert.ok(queued.length > 0, "the queue has waiting jobs");
  for (const j of queued) {
    assert.ok(j.runId && j.branch && j.title && j.createdAt, `queued job ${j.id} fills a queue row`);
  }
  const running = jobs.filter((j) => j.status === "in_progress");
  assert.ok(running.length > 0, "jobs are running");
  const podNames = new Set(target.pods.map((p) => p.name));
  for (const j of running) {
    assert.ok(podNames.has(j.runner), `running job ${j.id} sits on a runner pod`);
  }
  console.log(`ok - the queue screen gets data (${queued.length} waiting, ${running.length} running)`);

  console.log("Demo smoke check passed.");
} finally {
  proc.kill();
  await rm(data, { recursive: true, force: true });
}
