// Starts the real server on a free port with an empty data folder (so it never runs ssh or gh).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let proc, base, data;

before(async () => {
  data = await mkdtemp(join(tmpdir(), "pitwall-test-"));
  proc = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT: "0", PITWALL_DATA: data } });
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

const put = (body, headers = {}) =>
  fetch(`${base}/api/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const status = async (path, init) => (await fetch(base + path, init)).status;

test("serves the page and its files with the right types", async () => {
  // The built page names its files with a content hash, so read them from the page itself.
  const html = await (await fetch(`${base}/`)).text();
  const asset = (ext) => `/${html.match(new RegExp(`assets/[\\w.-]+\\.${ext}`))[0]}`;
  for (const [path, type] of [
    ["/", "text/html"],
    [asset("js"), "text/javascript"],
    [asset("css"), "text/css"],
    [asset("png"), "image/png"],
  ]) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.ok(res.headers.get("content-type").startsWith(type), path);
  }
});

test("the API answers only this machine's own page", async () => {
  const { request } = await import("node:http");
  // fetch can't set Host, so use http.request for that case.
  const withHost = (host) =>
    new Promise((resolve, reject) => {
      const u = new URL(base);
      request({ hostname: u.hostname, port: u.port, path: "/api/state", headers: { Host: host } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      })
        .on("error", reject)
        .end();
    });
  const port = new URL(base).port;
  assert.equal(await withHost(`localhost:${port}`), 200);
  assert.equal(await withHost(`evil.example:${port}`), 403, "a domain pointed at 127.0.0.1");
  assert.equal(await status("/api/state", { headers: { Origin: "https://evil.example" } }), 403, "a cross-site read");
  assert.equal(await status("/api/history", { headers: { Origin: `http://localhost:${port}` } }), 200);
});

test("serves nothing outside dist/", async () => {
  for (const path of [
    "/../server.js",
    "/%2e%2e/server.js",
    "/..%2fserver.js",
    "/.repos.json",
    "/config.json",
    "/nope.js",
    "/sub/app.js",
    "/app.js.map",
    "/assets/%2e%2e/server.js",
    "/assets/sub/a.js",
    "/assets/.hidden.js",
  ]) {
    assert.equal(await status(path), 404, path);
  }
  assert.equal(await status("/app.js", { method: "POST" }), 405);
});

test("state starts empty with no targets", async () => {
  const s = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(s.targets, []);
  assert.deepEqual(s.jobs, {});
  assert.ok(s.now > 0);
});

test("only this page may save targets", async () => {
  assert.equal((await put({ targets: [] })).status, 403, "missing X-Pitwall");
  assert.equal(
    (await put({ targets: [] }, { "X-Pitwall": "1", Origin: "https://evil.example" })).status,
    403,
    "foreign origin",
  );
  assert.equal((await put({ targets: [] }, { "X-Pitwall": "1", Origin: base })).status, 200, "own origin");
});

test("rejects bad targets with field errors and saves good config", async () => {
  const bad = await put(
    { targets: [{ name: "x", hosts: ["-oProxyCommand=touch /tmp/pwned"], label: "pi-k3s" }] },
    { "X-Pitwall": "1" },
  );
  assert.equal(bad.status, 400);
  assert.ok((await bad.json()).errors["0.hosts"]);

  const notJson = await fetch(`${base}/api/config`, { method: "PUT", headers: { "X-Pitwall": "1" }, body: "{" });
  assert.equal(notJson.status, 400);

  const ok = await put(
    { targets: [{ id: "off", name: "Off", hosts: ["my-pi"], label: "pi-k3s", enabled: false }] },
    { "X-Pitwall": "1" },
  );
  assert.equal(ok.status, 200);
  const saved = JSON.parse(await readFile(join(data, "config.json"), "utf8"));
  assert.equal(saved.targets[0].name, "Off");
  assert.deepEqual(await (await fetch(`${base}/api/config`)).json(), saved);
});

test("actions and logs are refused for other sites and unknown repos", async () => {
  const post = (headers) =>
    fetch(`${base}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ action: "cancelRun", repo: "acme/app", id: 1 }),
    });
  assert.equal((await post({})).status, 403, "missing X-Pitwall");
  assert.equal((await post({ "X-Pitwall": "1", Origin: "https://evil.example" })).status, 403, "foreign origin");
  const own = await post({ "X-Pitwall": "1" });
  assert.equal(own.status, 400, "repo not served by any target");
  assert.match((await own.json()).error, /isn't served/);
  assert.equal(await status("/api/log?repo=acme/app&job=1"), 400);
  assert.equal(await status("/api/log?repo=acme/app&job=1;id"), 400);
});

test("the demo answers every list the page reads with a list", async () => {
  const { spawn } = await import("node:child_process");
  const demo = spawn(process.execPath, ["server.js", "--demo"], {
    env: { ...process.env, PORT: "0" },
    cwd: new URL("..", import.meta.url),
  });
  try {
    const url = await new Promise((resolve, reject) => {
      demo.stdout.on("data", (d) => {
        const m = String(d).match(/http:\/\/localhost:\d+/);
        if (m) resolve(m[0]);
      });
      demo.on("exit", (code) => reject(new Error(`demo server exited ${code}`)));
    });
    for (const path of ["/api/history", "/api/health"]) {
      const res = await fetch(url + path);
      assert.equal(res.status, 200, path);
      assert.ok(Array.isArray(await res.json()), path);
    }
  } finally {
    demo.kill();
  }
});
