// Fixtures shared by the tests: a fake cluster snapshot, a fake GitHub, and the real server.

import { spawn } from "node:child_process";
import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// The GitHub API objects shared with the CLI's Rust tests (crates/cli/tests/fake_cluster.rs).
const GITHUB = JSON.parse(readFileSync(join(ROOT, "test/fixtures/github.json"), "utf8"));

export const T0 = Date.parse("2026-01-10T12:00:00Z");
export const iso = (msFromT0) => new Date(T0 + msFromT0).toISOString();
export const MIN = 60_000;

/** A finished-job history record: the fields every record has, overridable per test. */
export const historyRec = (over = {}) => ({
  id: 1,
  repo: "acme/app",
  name: "test",
  branch: "main",
  sha: "a",
  target: "t1",
  result: "success",
  failed: null,
  created: T0 - 10 * MIN,
  started: T0 - 8 * MIN,
  completed: T0 - 2 * MIN,
  steps: [],
  ...over,
});

/**
 * Starts server.js on a free port and waits until its output matches `ready` (whose first
 * group is the port to use). Resolves { port, url, proc, stop }. `stop` kills it; a server
 * that never prints its line is killed and rejected after `timeoutMs`, so a test can't hang.
 */
export function startServer({ args = [], env = {}, ready = /http:\/\/localhost:(\d+)/, timeoutMs = 15_000 } = {}) {
  const proc = spawn(process.execPath, ["server.js", ...args], {
    cwd: ROOT,
    // The demo and the tests shouldn't reach github.com: updates.test.js opts back in.
    env: { ...process.env, PORT: "0", PITWALL_NO_UPDATE_CHECK: "1", ...env },
  });
  return new Promise((resolve, reject) => {
    let out = "";
    let err = "";
    let timer;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    timer = setTimeout(() => {
      proc.kill();
      finish(reject, new Error(`server didn't start within ${timeoutMs} ms\nstdout: ${out}\nstderr: ${err}`));
    }, timeoutMs);
    proc.stdout.setEncoding("utf8").on("data", (d) => {
      out += d;
      const m = out.match(ready);
      if (m) finish(resolve, { port: Number(m[1]), url: `http://127.0.0.1:${m[1]}`, proc, stop: () => proc.kill() });
    });
    proc.stderr.setEncoding("utf8").on("data", (d) => {
      err += d;
    });
    proc.on("error", (e) => finish(reject, e));
    proc.on("exit", (code) => finish(reject, new Error(`server exited ${code}${err ? `: ${err.trim()}` : ""}`)));
  });
}

/** One HTTP request through node:http, for headers fetch won't let a test set (Host, for one). */
export function httpRequest(port, path, { headers = {}, method = "GET" } = {}) {
  return new Promise((resolve, reject) => {
    request({ hostname: "127.0.0.1", port, path, headers, method }, (r) => {
      let body = "";
      r.setEncoding("utf8");
      r.on("data", (c) => {
        body += c;
      });
      r.on("end", () => resolve({ status: r.statusCode, headers: r.headers, body }));
    })
      .on("error", reject)
      .end();
  });
}

/** What pi-snapshot.sh prints, for a one-node cluster serving the given repos. */
export function snapshot({
  repos = ["acme/app"],
  pods = [],
  runnerCpu = "1200m",
  nodes = [{ name: "n1", cpu: "4" }],
  podMetrics = null,
} = {}) {
  const ns = (full) => `arc-${full.split("/")[1].toLowerCase()}`;
  return JSON.stringify({
    ars: {
      items: repos.map((full) => ({
        metadata: { namespace: ns(full) },
        spec: {
          githubConfigUrl: `https://github.com/${full}`,
          template: { spec: { resources: { requests: { cpu: runnerCpu } } } },
        },
      })),
    },
    pods: {
      items: pods.map((p) => ({
        metadata: { name: p.name, namespace: ns(p.repo), creationTimestamp: iso(0) },
        spec: { nodeName: p.node ?? undefined },
        status: { phase: p.phase ?? "Running", startTime: iso(0) },
      })),
    },
    nodes: {
      items: nodes.map((n, i) => ({
        metadata: {
          name: n.name,
          labels: {
            "kubernetes.io/arch": "arm64",
            ...(i === 0 ? { "node-role.kubernetes.io/control-plane": "true" } : {}),
          },
        },
        spec: { unschedulable: n.cordoned || undefined },
        status: {
          allocatable: { cpu: n.cpu, memory: "8007276Ki" },
          conditions: [{ type: "Ready", status: n.ready === false ? "False" : "True" }],
        },
      })),
    },
    nodeMetrics: {
      items: nodes.map((n) => ({ metadata: { name: n.name }, usage: { cpu: "2000000000n", memory: "4003638Ki" } })),
    },
    podMetrics: podMetrics && {
      items: podMetrics.map((m) => ({
        metadata: { name: m.name },
        containers: [
          { name: "dind", usage: { cpu: "10m", memory: "16Mi" } },
          { name: "runner", usage: { cpu: m.cpu, memory: m.memory } },
        ],
      })),
    },
    vitals: {
      hostname: nodes[0].name,
      load: 1.5,
      cpus: 4,
      tempMilliC: 40000,
      memTotal: 8e9,
      memAvailable: 4e9,
      uptime: 100,
    },
  });
}

/** A GitHub API job as the REST API returns it: the shared fixture, overridable per test. */
export function apiJob(
  id,
  { status = GITHUB.job.status, conclusion = GITHUB.job.conclusion, runner = GITHUB.job.runner_name, ...over } = {},
) {
  return {
    ...GITHUB.job,
    id,
    status,
    conclusion: status === "completed" ? conclusion : null,
    created_at: iso(0),
    started_at: iso(MIN),
    completed_at: status === "completed" ? iso(5 * MIN) : null,
    runner_name: runner,
    html_url: `https://github.com/x/y/actions/runs/1/job/${id}`,
    ...over,
  };
}

/**
 * Fake fetch over { "/repos/acme/app/actions/runs?per_page=30": body | (req) => response }.
 * Bodies get an ETag; a matching If-None-Match gets a 304. Records every call.
 */
export function fakeGitHub(routes) {
  const calls = [];
  const res = (status, body, headers = {}) => ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    json: async () => body,
  });
  const fetch = async (url, init = {}) => {
    const path = url.replace("https://api.github.com", "");
    calls.push({ path, headers: init.headers ?? {} });
    const route = routes[path];
    if (route === undefined) return res(404, { message: "Not Found" }, { "x-ratelimit-remaining": "4000" });
    if (typeof route === "function") return route(res, init);
    const text = JSON.stringify(route);
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    const etag = `"${hash}"`;
    const base = { etag, "x-ratelimit-remaining": "4000", "x-ratelimit-reset": String((T0 + 3600_000) / 1000) };
    if (init.headers?.["If-None-Match"] === etag) return res(304, null, base);
    return res(200, route, base);
  };
  return { fetch, calls, res };
}

export const runsPath = (full, n = 30) => `/repos/${full}/actions/runs?per_page=${n}`;
export const pullsPath = (full) => `/repos/${full}/pulls?state=all&sort=updated&direction=desc&per_page=50`;
export const jobsPath = (full, runId) => `/repos/${full}/actions/runs/${runId}/jobs?per_page=100`;
/** A GitHub API workflow run: the shared fixture, overridable per test. */
export const apiRun = (id, status = GITHUB.run.status) => ({
  ...GITHUB.run,
  id,
  display_title: `Run ${id}`,
  status,
  created_at: iso(0),
});

/**
 * A fake OIDC issuer on a local HTTP server: the discovery document and JWKS, plus RS256
 * tokens signed with keys made here. `calls` counts what it was asked for, so a test can
 * check the caches in src/oidc.js. `addKey(kid)` publishes another key (a rotation).
 */
export async function fakeIssuer({ audience = "pitwall", now = Date.now() } = {}) {
  const at = Math.floor(now / 1000);
  /** @type {Map<string, { privateKey: import("node:crypto").KeyObject, jwk: Record<string, unknown> }>} */
  const keys = new Map();
  const calls = { discovery: 0, jwks: 0 };
  let issuer = "";
  const addKey = (kid) => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    keys.set(kid, { privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" } });
    return kid;
  };
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/.well-known/openid-configuration") {
      calls.discovery++;
      return res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/jwks` }));
    }
    if (req.url === "/jwks") {
      calls.jwks++;
      return res.end(JSON.stringify({ keys: [...keys.values()].map((k) => k.jwk) }));
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (server.address()).port}`;
  const first = addKey("test-key");
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  /**
   * A signed JWT: the claims over the defaults (iss, aud, iat, exp), the header over
   * RS256 + kid. `privateKey` signs with another key while keeping the kid (a bad signature).
   */
  const token = (claims = {}, { kid = first, alg = "RS256", header = {}, privateKey } = {}) => {
    const input = `${b64({ alg, typ: "JWT", kid, ...header })}.${b64({
      iss: issuer,
      aud: audience,
      sub: "team",
      iat: at,
      exp: at + 3600,
      ...claims,
    })}`;
    if (alg === "none") return `${input}.`;
    if (alg === "HS256") return `${input}.${createHmac("sha256", "secret").update(input).digest("base64url")}`;
    const key = privateKey ?? keys.get(kid)?.privateKey ?? [...keys.values()][0].privateKey;
    return `${input}.${sign("sha256", Buffer.from(input), key).toString("base64url")}`;
  };
  return {
    issuer,
    audience,
    calls,
    keys,
    addKey,
    token,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
