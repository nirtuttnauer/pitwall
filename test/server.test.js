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
  proc = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: { ...process.env, PORT: "0", PITWALL_DATA: data, PITWALL_RUNNERS: join(data, "runners") },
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

test("hashed files are kept for good, compressed, and the page is rechecked", async () => {
  const html = await fetch(`${base}/`);
  assert.equal(html.headers.get("cache-control"), "no-cache");
  assert.equal(html.headers.get("x-frame-options"), "DENY");
  assert.equal(html.headers.get("x-content-type-options"), "nosniff");
  assert.match(html.headers.get("content-security-policy"), /script-src 'self'/);
  const etag = html.headers.get("etag");
  assert.ok(etag);
  assert.equal(await status("/", { headers: { "If-None-Match": etag } }), 304);

  const js = `/${(await html.text()).match(/assets\/[\w.-]+\.js/)[0]}`;
  const res = await fetch(base + js, { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control"), /immutable/);
  assert.equal(res.headers.get("content-encoding"), "gzip");
  assert.ok((await res.text()).length > 1000, "fetch undoes the gzip");

  const head = await fetch(base + js, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal((await head.text()).length, 0);
});

test("the page can be installed as an app", async () => {
  const res = await fetch(`${base}/manifest.webmanifest`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /manifest\+json/);
  const manifest = await res.json();
  for (const icon of manifest.icons) assert.equal(await status(`/${icon.src}`), 200, icon.src);
});

test("says whether it is the demo", async () => {
  const info = await (await fetch(`${base}/api/info`)).json();
  assert.equal(info.demo, false);
  assert.match(info.version, /^\d+\.\d+\.\d+/);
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

test("/api/display answers this machine, and nobody else without the display token", async () => {
  const res = await fetch(`${base}/api/display`);
  assert.equal(res.status, 200);
  const s = await res.json();
  assert.equal(s.v, 1);
  assert.equal(s.lamp, "off", "no targets yet");
  assert.deepEqual(s.bays, { busy: 0, total: 0, stuck: 0 });
  const text = await fetch(`${base}/api/display?format=text`);
  assert.match(text.headers.get("content-type"), /^text\/plain/);
  assert.equal((await text.text()).split("\n")[0], "OFF 0/0 Q0");

  const { request } = await import("node:http");
  const port = new URL(base).port;
  const get = (path, headers) =>
    new Promise((resolve, reject) => {
      request({ hostname: "127.0.0.1", port, path, headers }, (r) => {
        r.resume();
        resolve(r.statusCode);
      })
        .on("error", reject)
        .end();
    });
  // A desk device reaches the server by its LAN address, so Host isn't localhost. No token set here.
  assert.equal(await get("/api/display", { Host: `192.168.1.20:${port}` }), 403);
  assert.equal(await get("/api/display?token=", { Host: `192.168.1.20:${port}` }), 403);
});

test("with PITWALL_DISPLAY_TOKEN, a device on the network reads /api/display and nothing more", async () => {
  const { request } = await import("node:http");
  const srv = spawn(process.execPath, ["server.js", "--demo"], {
    cwd: ROOT,
    env: { ...process.env, PORT: "0", PITWALL_DISPLAY_TOKEN: "s3cret-desk" },
  });
  try {
    const port = await new Promise((resolve, reject) => {
      srv.stdout.on("data", (d) => {
        const m = String(d).match(/http:\/\/localhost:(\d+)/);
        if (m) resolve(m[1]);
      });
      srv.on("exit", (code) => reject(new Error(`server exited ${code}`)));
    });
    const lan = { Host: `192.168.1.20:${port}` };
    const get = (path, headers = lan, method = "GET") =>
      new Promise((resolve, reject) => {
        request({ hostname: "127.0.0.1", port, path, headers, method }, (r) => {
          let body = "";
          r.on("data", (c) => {
            body += c;
          });
          r.on("end", () => resolve({ status: r.statusCode, body }));
        })
          .on("error", reject)
          .end();
      });
    assert.equal((await get("/api/display")).status, 403, "no token");
    assert.equal((await get("/api/display?token=wrong")).status, 403, "wrong token");
    assert.equal((await get("/api/display", { ...lan, Authorization: "Bearer s3cret-des" })).status, 403);

    const ok = await get("/api/display?token=s3cret-desk");
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).queue.count, 3, "the demo's queue");
    const bearer = await get("/api/display?format=text&width=16", { ...lan, Authorization: "Bearer s3cret-desk" });
    assert.equal(bearer.status, 200);
    assert.ok(
      bearer.body
        .trimEnd()
        .split("\n")
        .every((l) => l.length <= 16),
    );

    // The token opens this one read-only route, not the rest of the API.
    for (const path of ["/api/state?token=s3cret-desk", "/api/config?token=s3cret-desk"])
      assert.equal((await get(path, { ...lan, Authorization: "Bearer s3cret-desk" })).status, 403, path);
    assert.equal((await get("/api/display?token=s3cret-desk", lan, "POST")).status, 403, "GET only");
    // And this machine's own page needs no token.
    assert.equal((await get("/api/display", { Host: `localhost:${port}` })).status, 200);
  } finally {
    srv.kill();
  }
});

test("another site's tags can't make the API do work", async () => {
  // <img src=http://localhost:4377/api/…> sends no Origin, but the browser marks it cross-site.
  assert.equal(await status("/api/state", { headers: { "Sec-Fetch-Site": "cross-site" } }), 403);
  assert.equal(await status("/api/repos/addable", { headers: { "Sec-Fetch-Site": "same-site" } }), 403);
  assert.equal(await status("/api/state", { headers: { "Sec-Fetch-Site": "same-origin" } }), 200);
});

test("PITWALL_DISPLAY_PORT serves /api/display on its own port and nothing else", async () => {
  const srv = spawn(process.execPath, ["server.js", "--demo"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: "0",
      PITWALL_DISPLAY_TOKEN: "s3cret-desk",
      PITWALL_DISPLAY_PORT: "0",
      PITWALL_DISPLAY_HOST: "127.0.0.1",
    },
  });
  try {
    const port = await new Promise((resolve, reject) => {
      let out = "";
      srv.stdout.on("data", (d) => {
        out += d;
        const m = out.match(/Desk display → port (\d+)/);
        if (m) resolve(m[1]);
      });
      srv.on("exit", (code) => reject(new Error(`server exited ${code}`)));
    });
    const display = `http://127.0.0.1:${port}`;
    const auth = { headers: { Authorization: "Bearer s3cret-desk" } };
    assert.equal((await fetch(`${display}/api/display`)).status, 403, "no token");
    const ok = await fetch(`${display}/api/display`, auth);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).queue.count, 3, "the demo's queue");
    for (const path of ["/api/state", "/api/config", "/", "/index.html"])
      assert.equal((await fetch(display + path, auth)).status, 404, path);
    assert.equal((await fetch(`${display}/api/display`, { ...auth, method: "POST" })).status, 405);
  } finally {
    srv.kill();
  }
});

test("/metrics answers this machine in Prometheus' format, and nobody else without the token", async () => {
  const res = await fetch(`${base}/metrics`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; version=0.0.4; charset=utf-8");
  const text = await res.text();
  assert.match(text, /^# HELP pitwall_info /);
  assert.match(text, /^pitwall_info\{version="\d+\.\d+\.\d+[^"]*"\} 1$/m);
  assert.equal(await status("/metrics", { method: "POST" }), 405);
  assert.equal(await status("/metrics", { headers: { "Sec-Fetch-Site": "cross-site" } }), 403, "another site's tag");
  assert.equal(await status("/metrics", { headers: { Origin: "https://evil.example" } }), 403, "a cross-site read");

  const { request } = await import("node:http");
  const port = new URL(base).port;
  const get = (headers) =>
    new Promise((resolve, reject) => {
      request({ hostname: "127.0.0.1", port, path: "/metrics", headers }, (r) => {
        r.resume();
        resolve(r.statusCode);
      })
        .on("error", reject)
        .end();
    });
  // A scraper on another machine sends its own Host. No token is set on this server.
  assert.equal(await get({ Host: `192.168.1.20:${port}` }), 403);
  assert.equal(await get({ Host: `192.168.1.20:${port}`, Authorization: "Bearer " }), 403);
});

test("with PITWALL_METRICS_TOKEN, a scraper elsewhere reads /metrics and nothing more", async () => {
  const { request } = await import("node:http");
  const srv = spawn(process.execPath, ["server.js", "--demo"], {
    cwd: ROOT,
    env: { ...process.env, PORT: "0", PITWALL_METRICS_TOKEN: "s3cret-scrape" },
  });
  try {
    const port = await new Promise((resolve, reject) => {
      srv.stdout.on("data", (d) => {
        const m = String(d).match(/http:\/\/localhost:(\d+)/);
        if (m) resolve(m[1]);
      });
      srv.on("exit", (code) => reject(new Error(`server exited ${code}`)));
    });
    const lan = { Host: `192.168.1.20:${port}` };
    const get = (path, headers = lan) =>
      new Promise((resolve, reject) => {
        request({ hostname: "127.0.0.1", port, path, headers }, (r) => {
          let body = "";
          r.on("data", (c) => {
            body += c;
          });
          r.on("end", () => resolve({ status: r.statusCode, body }));
        })
          .on("error", reject)
          .end();
      });
    assert.equal((await get("/metrics")).status, 403, "no token");
    assert.equal((await get("/metrics", { ...lan, Authorization: "Bearer s3cret-scrap" })).status, 403);
    // Header only: a token in the query string would end up in proxy logs.
    assert.equal((await get("/metrics?token=s3cret-scrape")).status, 403);

    const ok = await get("/metrics", { ...lan, Authorization: "Bearer s3cret-scrape" });
    assert.equal(ok.status, 200);
    assert.match(ok.body, /^pitwall_queue_jobs\{target="garage"\} 3$/m, "the demo's queue");

    // The token opens /metrics, not the API.
    for (const path of ["/api/state", "/api/config", "/api/display"])
      assert.equal((await get(path, { ...lan, Authorization: "Bearer s3cret-scrape" })).status, 403, path);
  } finally {
    srv.kill();
  }
});

test("PITWALL_METRICS_PORT serves /metrics on its own port and nothing else", async () => {
  const srv = spawn(process.execPath, ["server.js", "--demo"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: "0",
      PITWALL_METRICS_TOKEN: "s3cret-scrape",
      PITWALL_METRICS_PORT: "0",
      PITWALL_METRICS_HOST: "127.0.0.1",
    },
  });
  try {
    const port = await new Promise((resolve, reject) => {
      let out = "";
      srv.stdout.on("data", (d) => {
        out += d;
        const m = out.match(/Metrics → port (\d+)/);
        if (m) resolve(m[1]);
      });
      srv.on("exit", (code) => reject(new Error(`server exited ${code}`)));
    });
    const scrape = `http://127.0.0.1:${port}`;
    const auth = { headers: { Authorization: "Bearer s3cret-scrape" } };
    assert.equal((await fetch(`${scrape}/metrics`)).status, 403, "no token");
    const ok = await fetch(`${scrape}/metrics`, auth);
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /^pitwall_bays\{target="garage"\} 9$/m);
    for (const path of ["/api/state", "/api/display", "/", "/index.html"])
      assert.equal((await fetch(scrape + path, auth)).status, 404, path);
    assert.equal((await fetch(`${scrape}/metrics`, { ...auth, method: "POST" })).status, 405);
  } finally {
    srv.kill();
  }
});

test("PITWALL_METRICS_PORT without a token refuses to start", async () => {
  const srv = spawn(process.execPath, ["server.js", "--demo"], {
    cwd: ROOT,
    env: { ...process.env, PORT: "0", PITWALL_METRICS_PORT: "0", PITWALL_METRICS_TOKEN: "" },
  });
  const code = await new Promise((resolve) => srv.on("exit", resolve));
  assert.equal(code, 1);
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

test("this machine as a runner: only this page may ask, and bad requests are refused before anything runs", async () => {
  const st = await (await fetch(`${base}/api/host-runner`)).json();
  assert.equal(typeof st.available, "boolean");
  assert.deepEqual(st.runners, []);
  const post = (path, body, headers = { "X-Pitwall": "1" }) =>
    fetch(`${base}/api/host-runner/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  for (const path of ["check", "add", "remove"]) {
    assert.equal((await post(path, {}, {})).status, 403, `${path}: missing X-Pitwall`);
    assert.equal(
      (await post(path, {}, { "X-Pitwall": "1", Origin: "https://evil.example" })).status,
      403,
      `${path}: foreign origin`,
    );
  }
  if (!st.available) return;
  const check = await (await post("check", { repos: "acme/app;id" })).json();
  assert.ok(check.errors.repos);
  const lines = (await (await post("remove", { name: "../x" })).text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(lines.at(-1).ok, false);
  assert.match(lines.at(-1).error, /isn't a runner name/);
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
    // A week of health, and ?since= sends only what came after.
    const week = await (await fetch(`${url}/api/health`)).json();
    assert.ok(week.length > 7 * 1440 - 5 && week.every((x) => x.target === "demo"));
    const since = week.at(-10).t;
    const tail = await (await fetch(`${url}/api/health?since=${since}`)).json();
    assert.ok(tail.length >= 9 && tail.length <= 11 && tail.every((x) => x.t > since));
    // The page learns it is the demo from the server, and live logs work there too.
    assert.equal((await (await fetch(`${url}/api/info`)).json()).demo, true);
    const live = await fetch(`${url}/api/live-log?job=1`);
    assert.equal(live.status, 200);
    assert.ok((await live.text()).length > 0);
  } finally {
    demo.kill();
  }
});
