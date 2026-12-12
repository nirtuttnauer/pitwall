// Plugins: loading, their routes behind the API's checks, and their scripts for the page.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadPlugins, pluginSpecs } from "../src/plugins.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELLO = join(ROOT, "examples/plugins/hello/index.js");
const host = {
  version: "0.0.0",
  demo: true,
  dataDir: "/tmp",
  state: () => ({ jobs: {} }),
  config: () => ({}),
  history: () => [],
  health: () => [],
};

test("PITWALL_PLUGINS is a comma-separated list, resolved against the start folder", () => {
  assert.deepEqual(pluginSpecs("", "/a"), []);
  assert.deepEqual(pluginSpecs(undefined, "/a"), []);
  assert.deepEqual(pluginSpecs(" x.js , /abs/y.js,,", "/a"), ["/a/x.js", "/abs/y.js"]);
});

test("a broken plugin is reported and skipped; the good ones still load", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pitwall-plugins-"));
  try {
    await writeFile(join(dir, "nosetup.js"), "export default { id: 'nosetup' };");
    await writeFile(join(dir, "badid.js"), "export default { id: 'Bad Id', setup() {} };");
    await writeFile(join(dir, "throws.js"), "export default { id: 'throws', setup() { throw new Error('boom'); } };");
    const errors = [];
    const reg = await loadPlugins(
      [join(dir, "nosetup.js"), join(dir, "badid.js"), join(dir, "throws.js"), join(dir, "missing.js"), HELLO, HELLO],
      host,
      { log: (m) => errors.push(m) },
    );
    assert.equal(reg.size, 1);
    const { plugins, errors: listed } = reg.list();
    assert.deepEqual(
      plugins.map((p) => [p.id, p.scripts]),
      [["hello", ["/x/hello/ui.js"]]],
    );
    assert.equal(listed.length, 5);
    assert.match(listed[0], /no setup/);
    assert.match(listed[1], /not a valid id/);
    assert.match(listed[2], /boom/);
    assert.match(listed[4], /already loaded/);
    assert.deepEqual(errors, listed);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("routes and files are found only by their exact id, method and path", async () => {
  const reg = await loadPlugins([HELLO], host);
  assert.ok(reg.route("GET", "/api/x/hello/summary"));
  assert.equal(reg.route("POST", "/api/x/hello/summary"), null);
  assert.equal(reg.route("GET", "/api/x/other/summary"), null);
  assert.equal(reg.route("GET", "/api/x/hello/../summary"), null);
  assert.ok(await reg.file("/x/hello/ui.js"));
  assert.equal(await reg.file("/x/hello/index.js"), null); // only what the plugin offered
  assert.equal(await reg.file("/x/hello/../index.js"), null);
});

// The real server, in the demo, with the example plugin.
let proc, base, data;
before(async () => {
  data = await mkdtemp(join(tmpdir(), "pitwall-test-"));
  proc = spawn(process.execPath, ["server.js", "--demo"], {
    cwd: ROOT,
    env: { ...process.env, PORT: "0", PITWALL_DATA: data, PITWALL_PLUGINS: HELLO, PITWALL_NO_UPDATE_CHECK: "1" },
  });
  base = await new Promise((resolve, reject) => {
    proc.stdout.on("data", (d) => {
      const m = String(d).match(/http:\/\/localhost:(\d+)/);
      if (m) resolve(`http://127.0.0.1:${m[1]}`);
    });
    proc.stderr.on("data", (d) => reject(new Error(String(d))));
    proc.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
});
after(async () => {
  proc.kill();
  await rm(data, { recursive: true, force: true });
});

test("the server lists its plugins and answers their routes", async () => {
  const list = await (await fetch(`${base}/api/plugins`)).json();
  assert.deepEqual(
    list.plugins.map((p) => p.id),
    ["hello"],
  );
  const summary = await (await fetch(`${base}/api/x/hello/summary`)).json();
  assert.equal(summary.demo, true);
  assert.equal(typeof summary.running, "number");
  assert.equal((await fetch(`${base}/api/x/hello/nope`)).status, 404);
});

test("a plugin route that changes something needs the page's header, like Pitwall's own", async () => {
  assert.equal((await fetch(`${base}/api/x/hello/ping`, { method: "POST" })).status, 403);
  const cross = await fetch(`${base}/api/x/hello/ping`, {
    method: "POST",
    headers: { "X-Pitwall": "1", Origin: "https://evil.example" },
  });
  assert.equal(cross.status, 403);
  const ok = await fetch(`${base}/api/x/hello/ping`, { method: "POST", headers: { "X-Pitwall": "1" } });
  assert.deepEqual(await ok.json(), { pings: 1 });
});

test("plugin routes refuse other hosts, and plugin scripts are served as JavaScript", async () => {
  // fetch can't set Host, so use http.request for that case.
  const u = new URL(base);
  const status = await new Promise((resolve, reject) =>
    request(
      { hostname: u.hostname, port: u.port, path: "/api/x/hello/summary", headers: { Host: `evil.example:${u.port}` } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    )
      .on("error", reject)
      .end(),
  );
  assert.equal(status, 403);
  const cross = await fetch(`${base}/api/x/hello/summary`, { headers: { Origin: "https://evil.example" } });
  assert.equal(cross.status, 403);
  const js = await fetch(`${base}/x/hello/ui.js`);
  assert.equal(js.status, 200);
  assert.ok(js.headers.get("content-type").startsWith("text/javascript"));
  assert.equal(js.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await fetch(`${base}/x/hello/index.js`)).status, 404);
});

test("listeners hear events after they happen; a broken one is logged, never thrown", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pitwall-plugins-"));
  try {
    await writeFile(
      join(dir, "ear.js"),
      `export const heard = [];
       export default { id: "ear", setup(api) {
         api.on("config", (e) => heard.push(e));
         api.on("action", () => { throw new Error("deaf"); });
         api.on("repos", async () => { throw new Error("late"); });
       } };`,
    );
    await writeFile(
      join(dir, "bad.js"),
      `export default { id: "bad", setup(api) { api.on("everything", () => {}); } };`,
    );
    const errors = [];
    const reg = await loadPlugins([join(dir, "ear.js"), join(dir, "bad.js")], host, { log: (m) => errors.push(m) });
    assert.equal(reg.size, 1);
    assert.match(errors[0], /unknown event "everything"/);
    const { heard } = await import(join(dir, "ear.js"));
    const logged = [];
    reg.emit("config", { targets: ["pi"] }, { log: (m) => logged.push(m) });
    reg.emit("action", { action: "cancelRun" }, { log: (m) => logged.push(m) });
    reg.emit("repos", {}, { log: (m) => logged.push(m) });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(heard, [{ targets: ["pi"] }]);
    assert.deepEqual(logged, ["Plugin ear: action listener: deaf", "Plugin ear: repos listener: late"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the real server tells listeners when the targets are saved", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pitwall-plugins-"));
  await writeFile(
    join(dir, "ear.js"),
    `const heard = [];
     export default { id: "ear", setup(api) {
       api.on("config", (e) => heard.push(e));
       api.route("GET", "heard", (req, res, { json }) => json(200, heard));
     } };`,
  );
  const p = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: "0",
      PITWALL_DATA: dir,
      PITWALL_PLUGINS: join(dir, "ear.js"),
      PITWALL_NO_UPDATE_CHECK: "1",
    },
  });
  try {
    const url = await new Promise((resolve, reject) => {
      p.stdout.on("data", (d) => {
        const m = String(d).match(/http:\/\/localhost:(\d+)/);
        if (m) resolve(`http://127.0.0.1:${m[1]}`);
      });
      p.on("exit", (code) => reject(new Error(`server exited ${code}`)));
    });
    const put = await fetch(`${url}/api/config`, {
      method: "PUT",
      headers: { "X-Pitwall": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ targets: [] }),
    });
    assert.equal(put.status, 200);
    assert.deepEqual(await (await fetch(`${url}/api/x/ear/heard`)).json(), [{ targets: [] }]);
  } finally {
    p.kill();
    await rm(dir, { recursive: true, force: true });
  }
});
