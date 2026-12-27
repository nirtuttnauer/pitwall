// Starts the real server on a free port with an empty data folder (so it never runs ssh or gh).

import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fakeIssuer, httpRequest, ROOT, startServer } from "./helpers.js";

let server, base, data;

before(async () => {
  data = await mkdtemp(join(tmpdir(), "pitwall-test-"));
  server = await startServer({
    env: { PITWALL_DATA: data, PITWALL_RUNNERS: join(data, "runners") },
  });
  base = server.url;
});
after(async () => {
  server.stop();
  await rm(data, { recursive: true, force: true });
});

const put = (body, headers = {}) =>
  fetch(`${base}/api/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const status = async (path, init) => (await fetch(base + path, init)).status;

/** The audit log's entries, oldest first. */
async function auditEntries() {
  try {
    return (await readFile(join(data, "audit.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

/** Every file under dir, as paths relative to it (assets/x.js, index.html…). */
async function filesUnder(dir, prefix = "") {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const e of entries) {
    if (e.isDirectory()) files.push(...(await filesUnder(join(dir, e.name), `${prefix}${e.name}/`)));
    else files.push(`${prefix}${e.name}`);
  }
  return files;
}

test("serves every file the build put in dist/", async () => {
  const files = await filesUnder(join(ROOT, "dist"));
  assert.ok(files.includes("index.html"), "the page itself");
  for (const name of files) assert.equal(await status(`/${name}`), 200, name);
});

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
  // fetch can't set Host, so use httpRequest for that case.
  const port = new URL(base).port;
  const withHost = async (host) => (await httpRequest(port, "/api/state", { headers: { Host: host } })).status;
  assert.equal(await withHost(`localhost:${port}`), 200);
  assert.equal(await withHost(`evil.example:${port}`), 403, "a domain pointed at 127.0.0.1");
  assert.equal(await status("/api/state", { headers: { Origin: "https://evil.example" } }), 403, "a cross-site read");
  assert.equal(await status("/api/history", { headers: { Origin: `http://localhost:${port}` } }), 200);
});

test("a day of Replay exports as one HTML file, and a bad day is refused", async () => {
  const day = Date.now() - 86_400_000;
  const res = await fetch(`${base}/api/replay/export?day=${day}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(
    res.headers.get("content-disposition"),
    /^attachment; filename="pitwall-replay-\d{4}-\d{2}-\d{2}\.html"$/,
  );
  const html = await res.text();
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /id="replay-data"/);
  assert.match(html, /<title>Pitwall replay · /);

  for (const query of ["", "?day=", "?day=abc", "?day=Infinity", "?day=1e20"]) {
    const bad = await fetch(`${base}/api/replay/export${query}`);
    assert.equal(bad.status, 400, query || "no day at all");
    assert.match((await bad.json()).error, /day must be a finite moment/);
  }

  // The same Host rule as the rest of the API.
  const port = new URL(base).port;
  const other = await httpRequest(port, `/api/replay/export?day=${day}`, { headers: { Host: `evil.example:${port}` } });
  assert.equal(other.status, 403);
});

test("/api/display answers this machine, and nobody else without the display token", async () => {
  const res = await fetch(`${base}/api/display`);
  assert.equal(res.status, 200);
  const s = await res.json();
  assert.equal(s.v, 1);
  assert.equal(s.layout, "fleet");
  assert.equal(s.lamp, "off", "no targets yet");
  assert.deepEqual(s.bays, { busy: 0, total: 0, stuck: 0 });
  const wall = await (await fetch(`${base}/api/display?layout=wall`)).json();
  assert.equal(wall.layout, "wall");
  assert.deepEqual(wall.targets, [], "no targets yet");
  const unknown = await fetch(`${base}/api/display?layout=hologram`);
  assert.equal(unknown.status, 400);
  assert.match((await unknown.json()).error, /fleet, wall or prs/);
  const text = await fetch(`${base}/api/display?format=text`);
  assert.match(text.headers.get("content-type"), /^text\/plain/);
  assert.equal((await text.text()).split("\n")[0], "OFF 0/0 Q0");

  const port = new URL(base).port;
  const lan = { Host: `192.168.1.20:${port}` };
  // A desk device reaches the server by its LAN address, so Host isn't localhost. No token set here.
  assert.equal((await httpRequest(port, "/api/display", { headers: lan })).status, 403);
  assert.equal((await httpRequest(port, "/api/display?token=", { headers: lan })).status, 403);
});

test("with PITWALL_DISPLAY_TOKEN, a device on the network reads /api/display and nothing more", async () => {
  const srv = await startServer({ args: ["--demo"], env: { PITWALL_DISPLAY_TOKEN: "s3cret-desk" } });
  try {
    const lan = { Host: `192.168.1.20:${srv.port}` };
    const get = (path, headers = lan, method = "GET") => httpRequest(srv.port, path, { headers, method });
    assert.equal((await get("/api/display")).status, 403, "no token");
    assert.equal((await get("/api/display?token=wrong")).status, 403, "wrong token");
    assert.equal((await get("/api/display", { ...lan, Authorization: "Bearer s3cret-des" })).status, 403);

    const ok = await get("/api/display?token=s3cret-desk");
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).queue.count, 3, "the demo's queue");
    const wall = await get("/api/display?layout=wall&token=s3cret-desk");
    assert.equal(wall.status, 200);
    const wallDoc = JSON.parse(wall.body);
    assert.equal(wallDoc.layout, "wall");
    assert.equal(wallDoc.targets.length, 1);
    assert.equal(wallDoc.targets[0].name, "garage");
    assert.equal(wallDoc.targets[0].queued, 3);
    const bad = await get("/api/display?layout=hologram&token=s3cret-desk");
    assert.equal(bad.status, 400);
    assert.match(JSON.parse(bad.body).error, /fleet, wall or prs/);
    assert.equal((await get("/api/display?layout=hologram")).status, 403, "the token still comes first");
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
    assert.equal((await get("/api/display", { Host: `localhost:${srv.port}` })).status, 200);
  } finally {
    srv.stop();
  }
});

test("/api/audit reads the local audit log newest first, with a limit, and never writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pitwall-audit-api-"));
  const srv = await startServer({ env: { PITWALL_DATA: dir, PITWALL_RUNNERS: join(dir, "runners") } });
  try {
    const get = (path) => fetch(srv.url + path);
    // No log yet: an empty list, not an error.
    assert.deepEqual(await (await get("/api/audit")).json(), { entries: [] });

    const entry = (at) => ({
      at,
      source: "server",
      action: "config",
      target: null,
      detail: {},
      ok: true,
      message: `change ${at}`,
    });
    const lines = Array.from({ length: 250 }, (_, i) => JSON.stringify(entry(i + 1)));
    const file = join(dir, "audit.jsonl");
    // Damaged lines among the entries are skipped, not an error.
    await writeFile(
      file,
      `${[...lines.slice(0, 120), "not json", '{"at":1}', "[1,2]", ...lines.slice(120)].join("\n")}\n`,
    );
    const before = await readFile(file, "utf8");

    // Newest first, 20 by default.
    const def = (await (await get("/api/audit")).json()).entries;
    assert.equal(def.length, 20);
    assert.equal(def[0].at, 250);
    assert.equal(def[19].at, 231);
    assert.deepEqual(Object.keys(def[0]), ["at", "source", "action", "target", "detail", "ok", "message"]);

    assert.deepEqual(
      (await (await get("/api/audit?limit=2")).json()).entries.map((e) => e.at),
      [250, 249],
    );
    // At most 200, however many are asked for; a limit that isn't a number is the default.
    assert.equal((await (await get("/api/audit?limit=999")).json()).entries.length, 200);
    assert.equal((await (await get("/api/audit?limit=abc")).json()).entries.length, 20);
    assert.equal((await (await get("/api/audit?limit=0")).json()).entries.length, 20);

    // Reading never writes: the log is exactly as it was.
    assert.equal(await readFile(file, "utf8"), before);

    // The same Host rule as the rest of the API.
    const port = new URL(srv.url).port;
    assert.equal((await httpRequest(port, "/api/audit", { headers: { Host: `evil.example:${port}` } })).status, 403);
  } finally {
    srv.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("another site's tags can't make the API do work", async () => {
  // <img src=http://localhost:4377/api/…> sends no Origin, but the browser marks it cross-site.
  assert.equal(await status("/api/state", { headers: { "Sec-Fetch-Site": "cross-site" } }), 403);
  assert.equal(await status("/api/repos/addable", { headers: { "Sec-Fetch-Site": "same-site" } }), 403);
  assert.equal(await status("/api/state", { headers: { "Sec-Fetch-Site": "same-origin" } }), 200);
});

test("PITWALL_DISPLAY_PORT serves /api/display on its own port and nothing else", async () => {
  const srv = await startServer({
    args: ["--demo"],
    env: { PITWALL_DISPLAY_TOKEN: "s3cret-desk", PITWALL_DISPLAY_PORT: "0", PITWALL_DISPLAY_HOST: "127.0.0.1" },
    ready: /Desk display → port (\d+)/,
  });
  try {
    const display = srv.url;
    const auth = { headers: { Authorization: "Bearer s3cret-desk" } };
    assert.equal((await fetch(`${display}/api/display`)).status, 403, "no token");
    const ok = await fetch(`${display}/api/display`, auth);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).queue.count, 3, "the demo's queue");
    const wall = await fetch(`${display}/api/display?layout=wall`, auth);
    assert.equal((await wall.json()).layout, "wall");
    assert.equal((await fetch(`${display}/api/display?layout=nope`, auth)).status, 400);
    for (const path of ["/api/state", "/api/config", "/", "/index.html"])
      assert.equal((await fetch(display + path, auth)).status, 404, path);
    assert.equal((await fetch(`${display}/api/display`, { ...auth, method: "POST" })).status, 405);
  } finally {
    srv.stop();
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

  const port = new URL(base).port;
  const get = async (headers) => (await httpRequest(port, "/metrics", { headers })).status;
  // A scraper on another machine sends its own Host. No token is set on this server.
  assert.equal(await get({ Host: `192.168.1.20:${port}` }), 403);
  assert.equal(await get({ Host: `192.168.1.20:${port}`, Authorization: "Bearer " }), 403);
});

test("with PITWALL_METRICS_TOKEN, a scraper elsewhere reads /metrics and nothing more", async () => {
  const srv = await startServer({ args: ["--demo"], env: { PITWALL_METRICS_TOKEN: "s3cret-scrape" } });
  try {
    const lan = { Host: `192.168.1.20:${srv.port}` };
    const get = (path, headers = lan) => httpRequest(srv.port, path, { headers });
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
    srv.stop();
  }
});

test("PITWALL_METRICS_PORT serves /metrics on its own port and nothing else", async () => {
  const srv = await startServer({
    args: ["--demo"],
    env: { PITWALL_METRICS_TOKEN: "s3cret-scrape", PITWALL_METRICS_PORT: "0", PITWALL_METRICS_HOST: "127.0.0.1" },
    ready: /Metrics → port (\d+)/,
  });
  try {
    const scrape = srv.url;
    const auth = { headers: { Authorization: "Bearer s3cret-scrape" } };
    assert.equal((await fetch(`${scrape}/metrics`)).status, 403, "no token");
    const ok = await fetch(`${scrape}/metrics`, auth);
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /^pitwall_bays\{target="garage"\} 9$/m);
    for (const path of ["/api/state", "/api/display", "/", "/index.html"])
      assert.equal((await fetch(scrape + path, auth)).status, 404, path);
    assert.equal((await fetch(`${scrape}/metrics`, { ...auth, method: "POST" })).status, 405);
  } finally {
    srv.stop();
  }
});

test("PITWALL_METRICS_PORT without a token refuses to start", async () => {
  await assert.rejects(
    startServer({ args: ["--demo"], env: { PITWALL_METRICS_PORT: "0", PITWALL_METRICS_TOKEN: "" } }),
    /server exited 1/,
  );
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
  // A page that holds the current job list isn't sent it again; any other tag gets it.
  const held = await (await fetch(`${base}/api/state?jobs=${encodeURIComponent(s.jobsTag)}`)).json();
  assert.equal("jobs" in held, false);
  assert.deepEqual((await (await fetch(`${base}/api/state?jobs=old`)).json()).jobs, {});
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

  // Both saves and refusals land in the local audit log (src/audit.js), one JSON line each.
  const entries = await auditEntries();
  const done = entries.filter((e) => e.action === "config" && e.ok === true).at(-1);
  assert.ok(done, "a saved config");
  assert.deepEqual(Object.keys(done), ["at", "source", "action", "target", "detail", "ok", "message"]);
  assert.equal(done.source, "server");
  assert.equal(done.target, null);
  assert.deepEqual(done.detail.targets, ["off"]);
  assert.ok(
    entries.some((e) => e.action === "config" && e.ok === false),
    "a refused config",
  );

  // Leave the server as the other tests found it, so they don't depend on file order.
  assert.equal((await put({ targets: [] }, { "X-Pitwall": "1" })).status, 200);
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

  const failed = (await auditEntries()).filter((e) => e.action === "action").at(-1);
  assert.equal(failed.ok, false, "the refused action was recorded");
  assert.equal(failed.source, "server");
  assert.deepEqual(failed.detail, { op: "cancelRun", id: 1 });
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

  const failed = (await auditEntries()).filter((e) => e.action === "host-runner").at(-1);
  assert.equal(failed.ok, false, "the refused removal was recorded");
  assert.equal(failed.target, "../x");
  assert.equal(failed.detail.op, "remove");
});

test("a bundle exports the local data and imports it back with the CLI's merge rules", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pitwall-bundle-"));
  const now = Date.now();
  const old = now - 91 * 86_400_000;
  const aTarget = (id, name, host) => ({
    id,
    name,
    source: "ssh",
    hosts: [host],
    repos: [],
    label: "pi-k3s",
    slotsPerNode: null,
    enabled: false,
  });
  const localConfig = { targets: [aTarget("before", "Before", "before-pi")] };
  const teamConfig = { targets: [aTarget("team", "Team Pi", "team-pi")] };
  await writeFile(join(dir, "config.json"), JSON.stringify(localConfig));
  await writeFile(
    join(dir, "history.jsonl"),
    `${[
      { id: 1, repo: "acme/app", completed: now - 1000 },
      { id: 2, repo: "old", completed: old },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n")}\n`,
  );
  await writeFile(
    join(dir, "health.jsonl"),
    `${[
      { t: now - 1000, target: "pi", load: 1 },
      { t: old, target: "pi", load: 9 },
    ]
      .map((s) => JSON.stringify(s))
      .join("\n")}\n`,
  );
  const srv = await startServer({ env: { PITWALL_DATA: dir, PITWALL_RUNNERS: join(dir, "runners") } });
  try {
    // GET is a read of the same three files as one bundle (the old lines were pruned at start).
    assert.equal(
      (await fetch(`${srv.url}/api/bundle`, { headers: { Origin: "https://evil.example" } })).status,
      403,
      "a cross-site read",
    );
    const exported = await (await fetch(`${srv.url}/api/bundle`)).json();
    assert.equal(exported.v, 1);
    assert.ok(exported.at > 0);
    assert.deepEqual(exported.config, localConfig);
    assert.deepEqual(
      exported.history.map((r) => r.id),
      [1],
    );
    assert.deepEqual(
      exported.health.map((s) => [s.target, s.t]),
      [["pi", now - 1000]],
    );

    const send = (body, query = "", headers = { "X-Pitwall": "1" }) =>
      fetch(`${srv.url}/api/bundle${query}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const posted = {
      v: 1,
      at: now,
      config: teamConfig,
      history: [
        { id: 1, repo: "acme/app", name: "from bundle" },
        { id: 3, repo: "acme/app", completed: now - 2000 },
      ],
      health: [
        { t: now - 1000, target: "pi", load: 2 },
        { t: now - 2000, target: "pi", load: 3 },
      ],
    };
    // Only this page may write, like every other write.
    assert.equal((await send(posted, "", {})).status, 403, "missing X-Pitwall");
    assert.equal(
      (await send(posted, "", { "X-Pitwall": "1", Origin: "https://evil.example" })).status,
      403,
      "foreign origin",
    );

    const res = await send(posted, "?config=1");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      history: { added: 1, present: 1 },
      health: { added: 1, present: 1 },
      config: { written: true },
    });

    // The running server shows the merge: a new id, a filled field, the local health sample kept.
    const after = await (await fetch(`${srv.url}/api/bundle`)).json();
    assert.deepEqual(
      after.history.map((r) => r.id),
      [1, 3],
    );
    assert.equal(after.history[0].name, "from bundle");
    assert.deepEqual(
      after.health.map((s) => [s.target, s.t, s.load]),
      [
        ["pi", now - 1000, 1],
        ["pi", now - 2000, 3],
      ],
    );
    assert.deepEqual(after.config, teamConfig);
    // And so do the files on disk.
    const lines = async (name) =>
      (await readFile(join(dir, name), "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    assert.deepEqual(
      (await lines("history.jsonl")).map((r) => r.id),
      [1, 3],
    );
    assert.deepEqual(
      (await lines("health.jsonl")).map((s) => s.load),
      [1, 3],
    );
    assert.deepEqual(JSON.parse(await readFile(join(dir, "config.json"), "utf8")), teamConfig);
    // A relayed config is in "Recent changes", like one saved in Settings.
    const relayed = (await lines("audit.jsonl")).filter((e) => e.action === "config").at(-1);
    assert.equal(relayed.ok, true);
    assert.deepEqual(relayed.detail, { via: "bundle", targets: ["team"] });

    // GITLAB_TOKEN goes to a GitLab target's host, so a bundle can't bring in a new one.
    const gitlabAt = (host) => ({
      targets: [
        {
          id: "gl",
          name: "GitLab",
          source: "gitlab",
          host,
          repos: ["group/app"],
          label: "gitlab-runner",
          enabled: true,
        },
      ],
    });
    const foreign = await send({ ...posted, config: gitlabAt("https://gitlab.evil.example") }, "?config=1");
    assert.equal(foreign.status, 400);
    assert.match((await foreign.json()).error, /gitlab\.evil\.example/);
    assert.deepEqual(JSON.parse(await readFile(join(dir, "config.json"), "utf8")), teamConfig, "config unchanged");
    const refused = (await lines("audit.jsonl")).filter((e) => e.action === "config").at(-1);
    assert.equal(refused.ok, false, "the refused relay was recorded");
    assert.equal((await send({ ...posted, config: gitlabAt("https://gitlab.com") }, "?config=1")).status, 200);
    assert.equal((await send({ ...posted, config: teamConfig }, "?config=1")).status, 200);

    // A bad bundle is a 400 with its reason, and changes nothing.
    const before = {
      history: await readFile(join(dir, "history.jsonl"), "utf8"),
      health: await readFile(join(dir, "health.jsonl"), "utf8"),
      config: await readFile(join(dir, "config.json"), "utf8"),
    };
    const notJson = await fetch(`${srv.url}/api/bundle`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Pitwall": "1" },
      body: "{",
    });
    assert.equal(notJson.status, 400);
    assert.match((await notJson.json()).error, /isn't a Pitwall export/);
    for (const [bad, why] of [
      [{ v: 2, history: [], health: [] }, /version 2/],
      [{ v: 1, history: {}, health: [] }, /"history" should be a list/],
      [{ v: 1, history: [], health: [{ t: 1 }] }, /needs a target and a time/],
      [
        { v: 1, history: [], health: [], config: { targets: [{ name: "", hosts: [], label: "" }] } },
        /config isn't valid/,
      ],
    ]) {
      const r = await send(bad, "?config=1");
      assert.equal(r.status, 400);
      assert.match((await r.json()).error, why);
    }
    const noConfig = await send({ v: 1, history: [], health: [] }, "?config=1");
    assert.equal(noConfig.status, 400);
    assert.match((await noConfig.json()).error, /no config/);
    assert.equal(await readFile(join(dir, "history.jsonl"), "utf8"), before.history);
    assert.equal(await readFile(join(dir, "health.jsonl"), "utf8"), before.health);
    assert.equal(await readFile(join(dir, "config.json"), "utf8"), before.config);
  } finally {
    srv.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the demo answers every list the page reads with a list", async () => {
  const demo = await startServer({ args: ["--demo"] });
  try {
    const url = demo.url;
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
    demo.stop();
  }
});

test("PITWALL_SYNC_TOKEN guards the bundle relay for clients that aren't the page", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pitwall-sync-"));
  const srv = await startServer({ env: { PITWALL_DATA: dir, PITWALL_SYNC_TOKEN: "team-secret" } });
  try {
    const bundle = { v: 1, at: Date.now(), config: null, history: [], health: [] };
    const auth = { Authorization: "Bearer team-secret" };
    assert.equal((await fetch(`${srv.url}/api/bundle`)).status, 401, "no token");
    assert.equal(
      (await fetch(`${srv.url}/api/bundle`, { headers: { Authorization: "Bearer nope" } })).status,
      401,
      "a wrong token",
    );
    const got = await fetch(`${srv.url}/api/bundle`, { headers: auth });
    assert.equal(got.status, 200);
    assert.equal((await got.json()).v, 1);

    const send = (headers) =>
      fetch(`${srv.url}/api/bundle`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(bundle),
      });
    assert.equal((await send({})).status, 403, "neither the page nor the token");
    assert.equal((await send(auth)).status, 200, "the shared token stands in for the page");
  } finally {
    srv.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("PITWALL_OIDC_ISSUER and PITWALL_OIDC_AUDIENCE let a bearer use the bundle relay", async () => {
  // Without them, a bearer changes nothing: the existing rules stay.
  assert.equal((await fetch(`${base}/api/bundle`, { headers: { Authorization: "Bearer not-a-jwt" } })).status, 200);

  const oidc = await fakeIssuer();
  const dir = await mkdtemp(join(tmpdir(), "pitwall-oidc-"));
  const srv = await startServer({
    env: {
      PITWALL_DATA: dir,
      PITWALL_RUNNERS: join(dir, "runners"),
      PITWALL_OIDC_ISSUER: oidc.issuer,
      PITWALL_OIDC_AUDIENCE: oidc.audience,
    },
  });
  try {
    const get = (token) =>
      fetch(`${srv.url}/api/bundle`, { headers: token === null ? {} : { Authorization: `Bearer ${token}` } });
    assert.equal((await get(oidc.token())).status, 200, "a valid bearer reads");
    assert.equal((await get(null)).status, 401, "no bearer, no read");
    const bad = await get(oidc.token({ aud: "another-service" }));
    assert.equal(bad.status, 401, "the wrong audience");
    assert.match((await bad.json()).error, /^OIDC token rejected: /);
    assert.equal((await get("not-a-jwt")).status, 401, "not a token");

    const bundle = { v: 1, at: Date.now(), config: null, history: [], health: [] };
    const post = (token) =>
      fetch(`${srv.url}/api/bundle`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(bundle),
      });
    assert.equal(
      (await post(oidc.token())).status,
      403,
      "without write roles a verified bearer reads but never writes",
    );
    assert.equal((await post(oidc.token({ iss: "https://elsewhere.example" }))).status, 401);
  } finally {
    srv.stop();
    await oidc.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("PITWALL_OIDC_ISSUER without PITWALL_OIDC_AUDIENCE refuses to start", async () => {
  await assert.rejects(
    startServer({ env: { PITWALL_OIDC_ISSUER: "https://idp.example", PITWALL_OIDC_AUDIENCE: "" } }),
    /PITWALL_OIDC_ISSUER and PITWALL_OIDC_AUDIENCE go together/,
  );
});

test("PITWALL_OIDC_WRITE_ROLES decides which verified bearers may write the bundle", async () => {
  const oidc = await fakeIssuer();
  const dir = await mkdtemp(join(tmpdir(), "pitwall-oidc-roles-"));
  const srv = await startServer({
    env: {
      PITWALL_DATA: dir,
      PITWALL_RUNNERS: join(dir, "runners"),
      PITWALL_SYNC_TOKEN: "team-secret",
      PITWALL_OIDC_ISSUER: oidc.issuer,
      PITWALL_OIDC_AUDIENCE: oidc.audience,
      // Empty entries are dropped, and the spaces around a name don't count.
      PITWALL_OIDC_WRITE_ROLES: ", pitwall-writer, , pitwall-admin, ",
    },
  });
  try {
    const bundle = { v: 1, at: Date.now(), config: null, history: [], health: [] };
    const get = (token) => fetch(`${srv.url}/api/bundle`, { headers: { Authorization: `Bearer ${token}` } });
    const post = (token) =>
      fetch(`${srv.url}/api/bundle`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(bundle),
      });
    assert.equal((await fetch(`${srv.url}/api/bundle`)).status, 401, "the sync token still guards reads");

    // The role claim as an array, one string, and a space-separated string.
    for (const roles of [["viewer", "pitwall-writer"], "pitwall-admin", "viewer pitwall-writer"])
      assert.equal((await post(oidc.token({ roles }))).status, 200, JSON.stringify(roles));

    // No role claim, an unknown role, or a claim that isn't roles: no write, but a read is fine.
    for (const claims of [{}, { roles: ["viewer"] }, { roles: 42 }, { roles: [] }]) {
      const token = oidc.token(claims);
      assert.equal((await post(token)).status, 403, JSON.stringify(claims));
      assert.equal((await get(token)).status, 200, `a verified bearer still reads with ${JSON.stringify(claims)}`);
    }
    const refused = await post(oidc.token({ roles: ["viewer"] }));
    assert.deepEqual(await refused.json(), { error: "Forbidden" }, "nothing about the claims");
    assert.equal((await post(oidc.token({ iss: "https://elsewhere.example" }))).status, 401, "a bad token is a 401");
  } finally {
    srv.stop();
    await oidc.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("PITWALL_OIDC_ROLE_CLAIM names the claim a bearer's write roles come from", async () => {
  const oidc = await fakeIssuer();
  const dir = await mkdtemp(join(tmpdir(), "pitwall-oidc-claim-"));
  const srv = await startServer({
    env: {
      PITWALL_DATA: dir,
      PITWALL_RUNNERS: join(dir, "runners"),
      PITWALL_OIDC_ISSUER: oidc.issuer,
      PITWALL_OIDC_AUDIENCE: oidc.audience,
      PITWALL_OIDC_ROLE_CLAIM: "groups",
      PITWALL_OIDC_WRITE_ROLES: "pitwall-writers",
    },
  });
  try {
    const bundle = { v: 1, at: Date.now(), config: null, history: [], health: [] };
    const post = (claims) =>
      fetch(`${srv.url}/api/bundle`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${oidc.token(claims)}` },
        body: JSON.stringify(bundle),
      });
    assert.equal((await post({ groups: ["pitwall-writers"] })).status, 200);
    assert.equal((await post({ groups: "team pitwall-writers" })).status, 200);
    assert.equal((await post({ roles: ["pitwall-writers"] })).status, 403, "the default claim isn't read");
    assert.equal((await post({ groups: ["someone-else"] })).status, 403);
  } finally {
    srv.stop();
    await oidc.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("without PITWALL_OIDC_WRITE_ROLES a bearer reads but never writes, and the sync token and page still do", async () => {
  const oidc = await fakeIssuer();
  const dir = await mkdtemp(join(tmpdir(), "pitwall-oidc-readonly-"));
  const srv = await startServer({
    env: {
      PITWALL_DATA: dir,
      PITWALL_RUNNERS: join(dir, "runners"),
      PITWALL_SYNC_TOKEN: "team-secret",
      PITWALL_OIDC_ISSUER: oidc.issuer,
      PITWALL_OIDC_AUDIENCE: oidc.audience,
    },
  });
  try {
    // Even a role that PITWALL_OIDC_WRITE_ROLES would allow doesn't write while that is unset.
    const token = oidc.token({ roles: ["pitwall-writer"] });
    assert.equal(
      (await fetch(`${srv.url}/api/bundle`, { headers: { Authorization: `Bearer ${token}` } })).status,
      200,
      "a verified bearer reads",
    );
    const bundle = { v: 1, at: Date.now(), config: null, history: [], health: [] };
    const post = (headers) =>
      fetch(`${srv.url}/api/bundle`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(bundle),
      });
    assert.equal((await post({ Authorization: `Bearer ${token}` })).status, 403, "no write roles, no OIDC write");
    assert.equal((await post({ Authorization: "Bearer team-secret" })).status, 200, "the sync token writes");
    assert.equal((await post({ "X-Pitwall": "1" })).status, 200, "the page writes");
  } finally {
    srv.stop();
    await oidc.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("PITWALL_OIDC_WRITE_ROLES without the OIDC issuer and audience refuses to start", async () => {
  await assert.rejects(
    startServer({
      env: { PITWALL_OIDC_ISSUER: "", PITWALL_OIDC_AUDIENCE: "", PITWALL_OIDC_WRITE_ROLES: "admin" },
    }),
    /PITWALL_OIDC_WRITE_ROLES needs PITWALL_OIDC_ISSUER and PITWALL_OIDC_AUDIENCE/,
  );
});
