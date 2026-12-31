#!/usr/bin/env node
// @ts-check

// Pitwall — browser version. Polls each configured target and GitHub in the background
// (src/poller.js) and serves the dashboard on localhost. The Tauri app in src-tauri/ runs
// the same page and poller without this server.
//
// Usage:  node server.js        then open http://localhost:4377
// Targets are edited in the page's settings and saved to config.json (git-ignored).

import { execFile, spawn } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { appendFile, copyFile, readFile, rename, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import * as os from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import { runAction } from "./src/actions.js";
import { appendAudit, auditEntry, readAudit } from "./src/audit.js";
import { mergeBundle } from "./src/bundle.js";
import { emptyConfig, GITLAB_HOST, isValidHost, validateConfig } from "./src/config.js";
import { demoConfig, demoHealth, demoHistory, demoLog, demoState } from "./src/demo.js";
import { displaySummary, displayText } from "./src/display.js";
import { healthLines, healthSince, parseHealth, pruneHealth } from "./src/health.js";
import { parseLines, prune, toLines } from "./src/history.js";
import { createHostRunners, STEP_MS } from "./src/hostrunner-local.js";
import { liveLogCommand, runnerPodFor } from "./src/livelog.js";
import { CONTENT_TYPE as METRICS_TYPE, prometheusText } from "./src/metrics.js";
import { nodeSlots } from "./src/model.js";
import { hasWriteRole, verifyOidc } from "./src/oidc.js";
import { extraHosts, isOwnHost, isOwnOrigin } from "./src/origin.js";
import { loadPlugins, pluginSpecs } from "./src/plugins.js";
import { createPoller } from "./src/poller.js";
import { addableRepos, checkRepoChange, lineSplitter, REPO_CHANGE_TIMEOUT_MS, repoCommand } from "./src/registry.js";
import { replayFileName, replayHtml } from "./src/replay-export.js";
import { stateAnswers } from "./src/state-feed.js";
import { checksDisabled, newerRelease } from "./src/updates.js";

/**
 * A request and the response being written, as Node's http server gives them.
 * @typedef {import("node:http").IncomingMessage} Req
 * @typedef {import("node:http").ServerResponse} Res
 */

/**
 * What execFile rejects with: node's error, plus what the command printed.
 * @typedef {Error & { killed?: boolean, signal?: string | null, stderr?: string | Buffer, code?: number | string, cmd?: string }} ExecError
 */

/**
 * A spawned child whose stdout and stderr are piped.
 * @typedef {import("node:child_process").ChildProcessByStdio<null, import("node:stream").Readable, import("node:stream").Readable>} PipedChild
 */

/**
 * What a plugin route gets besides the request and response.
 * @typedef {Object} RouteCtx
 * @property {(status: number, body: unknown) => void} json
 * @property {() => Promise<unknown>} body
 * @property {URLSearchParams} query
 */

const run = promisify(execFile);
const gzipAsync = promisify(gzipCallback);
const EXTRA_HOSTS = extraHosts();
const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = join(HERE, "dist"); // the built page: `npm run build:web`
const PORT = Number(process.env.PORT || 4377);
// Only this machine by default. The Docker image listens on every interface inside the
// container and the `docker run -p 127.0.0.1:…` mapping keeps it on the host alone.
const HOST = process.env.HOST || "127.0.0.1";
const DEMO = process.argv.includes("--demo") || (process.env.PITWALL_DEMO ?? "0") !== "0"; // fictional data, no ssh or gh
const DATA = process.env.PITWALL_DATA || HERE; // where config.json and caches live
const CONFIG = join(DATA, "config.json");
const REPO_CACHE = join(DATA, ".repos.json");
const HISTORY = join(DATA, "history.jsonl"); // finished jobs, one JSON object per line
const HEALTH = join(DATA, "health.jsonl"); // the hosts' vitals, one sample a minute
const AUDIT = join(DATA, "audit.jsonl"); // applied changes, one JSON object per line (src/audit.js)
/**
 * Record an applied change in the audit log. Best effort: a write error is logged, the
 * change itself already happened. Await it before answering, so a client that reads
 * "Recent changes" right after the answer finds the entry.
 * @param {"config" | "action" | "repo" | "host-runner" | "fleet"} action
 * @param {string | null} target
 * @param {Record<string, unknown>} detail
 * @param {boolean} ok
 * @param {string | null} message
 */
function audit(action, target, detail, ok, message) {
  return appendAudit(AUDIT, auditEntry({ source: "server", action, target, detail, ok, message })).catch((e) => {
    console.error(`Couldn't write the audit log ${AUDIT}: ${/** @type {Error} */ (e).message}`);
  });
}
// Lets a desk device on your network read /api/display (and nothing else) from another
// address, with ?token=… or "Authorization: Bearer …". Unset, /api/display is local only.
const DISPLAY_TOKEN = process.env.PITWALL_DISPLAY_TOKEN || "";
// A second listener that serves /api/display and nothing else, so desk devices can read it
// while the dashboard and its API stay on 127.0.0.1. Needs PITWALL_DISPLAY_TOKEN.
const DISPLAY_PORT = process.env.PITWALL_DISPLAY_PORT;
const DISPLAY_HOST = process.env.PITWALL_DISPLAY_HOST || "0.0.0.0";
// /metrics in Prometheus' text format (src/metrics.js). Local only by default, like the API.
// With PITWALL_METRICS_TOKEN a scraper elsewhere may read it ("Authorization: Bearer …");
// PITWALL_METRICS_PORT opens a second listener that serves /metrics and nothing else.
const METRICS_TOKEN = process.env.PITWALL_METRICS_TOKEN || "";
const METRICS_PORT = process.env.PITWALL_METRICS_PORT;
const METRICS_HOST = process.env.PITWALL_METRICS_HOST || "0.0.0.0";
// Optional OIDC bearer tokens for the bundle relay (src/oidc.js), beside PITWALL_SYNC_TOKEN:
// a team's identity provider decides who may relay a bundle. The two go together.
const OIDC_ISSUER = process.env.PITWALL_OIDC_ISSUER || "";
const OIDC_AUDIENCE = process.env.PITWALL_OIDC_AUDIENCE || "";
if (Boolean(OIDC_ISSUER) !== Boolean(OIDC_AUDIENCE)) {
  console.error("PITWALL_OIDC_ISSUER and PITWALL_OIDC_AUDIENCE go together: set both or neither.");
  process.exit(1);
}
// What an OIDC bearer may write: the claim that holds its roles or groups, and the roles
// allowed to write (comma-separated). With no write roles, a bearer may read the bundle
// but never write it.
const OIDC_ROLE_CLAIM = process.env.PITWALL_OIDC_ROLE_CLAIM || "roles";
const OIDC_WRITE_ROLES = (process.env.PITWALL_OIDC_WRITE_ROLES || "")
  .split(",")
  .map((role) => role.trim())
  .filter(Boolean);
if (OIDC_WRITE_ROLES.length && !(OIDC_ISSUER && OIDC_AUDIENCE)) {
  console.error("PITWALL_OIDC_WRITE_ROLES needs PITWALL_OIDC_ISSUER and PITWALL_OIDC_AUDIENCE.");
  process.exit(1);
}
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

const sshOpts = [
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=4",
  "-o",
  "ServerAliveInterval=5", // notice a dead connection within ~10s
  "-o",
  "ServerAliveCountMax=2",
  // Share one connection for two minutes. Windows' OpenSSH can't, so it connects each time.
  ...(process.platform === "win32"
    ? []
    : [
        "-o",
        "ControlMaster=auto",
        "-o",
        "ControlPath=/tmp/pitwall-%C", // macOS caps socket paths at ~104 chars, so not $TMPDIR
        "-o",
        "ControlPersist=120",
      ]),
];
// A target whose host is "in-cluster" is the cluster this server runs in, as a pod (the Helm
// chart in charts/pitwall): its scripts run right here, and kubectl uses the pod's service account.
const IN_CLUSTER = "in-cluster";
const IN_POD = Boolean(process.env.KUBERNETES_SERVICE_HOST);

/**
 * The program and arguments that run a script on a target's host: over ssh, or here in a pod.
 * @param {string} host
 * @param {string} command
 * @returns {[string, string[]]}
 */
function onHost(host, command) {
  if (host !== IN_CLUSTER) return ["ssh", [...sshOpts, host, command]];
  if (!IN_POD) throw new Error("this host only works when Pitwall runs inside Kubernetes (see the Helm chart).");
  return ["bash", ["-c", command]]; // as a login shell over ssh would be: dash's echo would mangle the JSON
}

const remote = await readFile(join(HERE, "pi-snapshot.sh"), "utf8"); // shared with the Tauri app
const liveLogScript = await readFile(join(HERE, "pi-livelog.sh"), "utf8");
const repoScript = await readFile(join(HERE, "pi-repo.sh"), "utf8");

/**
 * Give a repo runners or take them away (pi-repo.sh), on the first of the target's hosts that
 * answers. Each progress line goes to onLine as it comes; resolves with the last one.
 * @param {ReturnType<typeof checkRepoChange>} change
 * @param {(line: string) => void} onLine
 * @returns {Promise<string>}
 */
function changeRepo({ hosts, ...change }, onLine) {
  const command = repoCommand(repoScript, change);
  const host = hosts.find(isValidHost);
  if (!host) return Promise.reject(new Error("No valid SSH host for that target."));
  return new Promise((resolve, reject) => {
    const child = /** @type {PipedChild} */ (spawn(...onHost(host, command), { stdio: ["ignore", "pipe", "pipe"] }));
    const timer = setTimeout(() => child.kill(), REPO_CHANGE_TIMEOUT_MS);
    let last = "";
    let err = "";
    const lines = lineSplitter((l) => {
      last = l;
      onLine(l);
    });
    child.stdout.setEncoding("utf8").on("data", (c) => lines.push(c));
    child.stderr.setEncoding("utf8").on("data", (c) => {
      err += c;
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      lines.end();
      if (code === 0) return resolve(last);
      const why = err.trim().split("\n").pop();
      reject(
        new Error(
          signal
            ? `${host}: no answer within ${REPO_CHANGE_TIMEOUT_MS / 60_000} minutes`
            : `${host}: ${why || `failed (${code})`}`,
        ),
      );
    });
  });
}
/** @type {string | null} */
let changing = null; // the repo change running now: one at a time

/**
 * The line worth showing from a failed ssh call. Never the message node builds on its own,
 * which repeats the whole command: the remote script, whose last line means nothing.
 * @param {unknown} e
 * @returns {string}
 */
function sshError(e) {
  const err = /** @type {ExecError} */ (e);
  if (err.killed || err.signal) return "no answer within 20s";
  const said = String(err.stderr ?? "")
    .trim()
    .split("\n")
    .pop();
  if (said) return said;
  return typeof err.code === "number" ? `exited with code ${err.code}` : String(err.code ?? err.message ?? err);
}

/**
 * @param {string[]} hosts
 * @param {{ full?: boolean }} [opts]
 * @returns {Promise<{ host: string, stdout: string }>}
 */
async function piSnapshot(hosts, { full = true } = {}) {
  /** @type {string[]} */
  const errs = [];
  for (const host of hosts) {
    if (!isValidHost(host)) {
      errs.push(`${host}: not a valid SSH host`);
      continue;
    }
    try {
      const { stdout } = await run(...onHost(host, `FULL=${full ? 1 : 0}\n${remote}`), {
        timeout: 20_000,
        maxBuffer: 64 << 20,
      });
      return { host, stdout };
    } catch (e) {
      errs.push(`${host}: ${sshError(e)}`);
    }
  }
  throw new Error(errs.join(" · "));
}

let config = emptyConfig();
try {
  config = validateConfig(JSON.parse(await readFile(CONFIG, "utf8"))).config;
} catch (e) {
  const err = /** @type {NodeJS.ErrnoException} */ (e);
  // A damaged file is set aside, so the next save can't overwrite the only copy of your targets.
  if (err.code !== "ENOENT") {
    const aside = `${CONFIG}.damaged-${Date.now()}`;
    await copyFile(CONFIG, aside).catch(() => {});
    console.error(`Couldn't read ${CONFIG} (${err.message}). A copy is at ${aside}; starting with no targets.`);
  }
}
/** @type {Record<string, import("./src/poller.js").Repo[]>} */
let repoCache = {};
try {
  repoCache = JSON.parse(await readFile(REPO_CACHE, "utf8"));
} catch {}

/**
 * Read a JSONL file, drop what is too old and write it back when something was dropped.
 * @template T
 * @param {string} file
 * @param {(text: string) => T[]} parse
 * @param {(items: T[], now: number) => T[]} pruneFn
 * @param {(items: T[]) => string[]} serialize
 * @returns {Promise<T[]>}
 */
async function loadPrunedLog(file, parse, pruneFn, serialize) {
  try {
    const loaded = parse(await readFile(file, "utf8"));
    const kept = pruneFn(loaded, Date.now());
    if (kept.length !== loaded.length) await writeFile(file, serialize(kept).join("\n") + (kept.length ? "\n" : ""));
    return kept;
  } catch {
    return [];
  }
}

// History (90 days) and health samples (30 days): load, prune old entries, then append.
let history = await loadPrunedLog(HISTORY, parseLines, prune, toLines);
let health = await loadPrunedLog(HEALTH, parseHealth, pruneHealth, healthLines);

const ghToken = async () => (await run("gh", ["auth", "token"])).stdout;
const gitlabToken = () => process.env.GITLAB_TOKEN ?? "";

// "This machine as a runner" (src/hostrunner-local.js): off until someone registers one in Settings.
const hostRunners = createHostRunners({
  os: {
    platform: process.platform,
    arch: process.arch,
    hostname: os.hostname,
    homedir: os.homedir,
    cpus: os.cpus,
    totalmem: os.totalmem,
    freemem: os.freemem,
    uid: /** @type {number | undefined} */ (typeof process.getuid === "function" ? process.getuid() : null),
  },
  env: process.env,
  demo: DEMO,
  inPod: IN_POD,
  ghToken,
  exec: (file, args, opts) => run(file, args, { ...opts, timeout: STEP_MS, maxBuffer: 16 << 20 }),
  spawnDetached: (file, args, opts) => {
    const child = spawn(file, args, { ...opts, detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
    return /** @type {number} */ (child.pid);
  },
  alive: (pid) => {
    try {
      return Number.isInteger(pid) && process.kill(/** @type {number} */ (pid), 0);
    } catch {
      return false;
    }
  },
  kill: (pid) => {
    if (process.platform === "win32")
      spawn("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" }).on("error", () => {});
    else process.kill(-pid, "SIGTERM"); // its process group: run.sh and the listener it starts
  },
});

const poller = createPoller({
  piSnapshot,
  onHealth: (samples) => {
    health.push(...samples);
    appendFile(HEALTH, `${healthLines(samples).join("\n")}\n`).catch(() => {});
  },
  ghToken,
  gitlabToken,
  hostRunners: () => hostRunners.live(),
  getConfig: () => config,
  getHistory: () => /** @type {import("./src/model.js").HistoryRun[]} */ (history),
  headers: { "User-Agent": "pitwall" },
  repoCache,
  onRepos: (cache) => writeFile(REPO_CACHE, JSON.stringify(cache)).catch(() => {}),
  recorded: history.map((r) => r.id),
  onHistory: (records) => {
    const lines = /** @type {import("./src/history.js").HistoryLine[]} */ (/** @type {unknown} */ (records));
    history.push(...lines);
    appendFile(HISTORY, `${toLines(lines).join("\n")}\n`).catch(() => {});
  },
});
if (!DEMO) {
  hostRunners.resume().catch(() => {});
  poller.start();
  // A jump in the wall clock means the machine slept: ask the targets again instead of
  // waiting on requests that died with the old connection.
  let tickAt = Date.now();
  setInterval(() => {
    if (Date.now() - tickAt > 30_000) poller.nudge();
    tickAt = Date.now();
  }, 10_000).unref();
  // Periodically prune in-memory history and health logs so long-running servers stay bounded.
  setInterval(() => {
    const now = Date.now();
    const nextHistory = prune(history, now);
    if (nextHistory.length !== history.length) {
      history = nextHistory;
      writeFile(HISTORY, toLines(history).join("\n") + (history.length ? "\n" : "")).catch(() => {});
    }
    const nextHealth = pruneHealth(health, now);
    if (nextHealth.length !== health.length) {
      health = nextHealth;
      writeFile(HEALTH, healthLines(health).join("\n") + (health.length ? "\n" : "")).catch(() => {});
    }
  }, 6 * 3600_000).unref();
}

const LOG_TAIL = 400_000; // characters of a job log sent to the page

/**
 * A job log through `gh`. Logs carry color codes, which newer gh versions only print when allowed.
 * @param {string} apiPath
 * @returns {Promise<string>}
 */
async function ghLog(apiPath) {
  const opts = { maxBuffer: 64 << 20, timeout: 30_000 };
  try {
    return (await run("gh", ["api", "--allow-escape-sequences", apiPath], opts)).stdout;
  } catch (e) {
    if (!/unknown flag/.test(String(/** @type {ExecError} */ (e).stderr))) throw e;
    return (await run("gh", ["api", apiPath], opts)).stdout; // older gh: no such flag, no such check
  }
}
/** @param {unknown} text @returns {string | undefined} */
const logError = (text) =>
  /404|Not Found/.test(String(text))
    ? "GitHub has no log for this job yet (logs appear once a job finishes, and expire after a while)."
    : String(text).trim().split("\n").pop();

/** @type {Record<string, string>} */
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};
// Text compresses well; images are compressed already.
const COMPRESS = new Set([".html", ".js", ".css", ".svg", ".webmanifest"]);
/** @type {{ version: string }} */
const { version: VERSION } = JSON.parse(await readFile(join(HERE, "package.json"), "utf8"));

// Plugins named in PITWALL_PLUGINS (src/plugins.js): extra routes and screens, off by default.
const plugins = await loadPlugins(pluginSpecs(), {
  version: VERSION,
  demo: DEMO,
  dataDir: DATA,
  state: () => (DEMO ? demoState(Date.now()) : { ...poller.state, now: Date.now() }),
  config: () => (DEMO ? demoConfig() : config),
  history: () => (DEMO ? demoHistory(Date.now()) : history),
  health: () => (DEMO ? demoHealth(Date.now()) : health),
});

// A newer release, for the page to mention: asked at start and every 6 hours (not in the demo).
// `checked` stays false until GitHub has answered once, so the page can tell "up to date" apart.
/**
 * @typedef {Object} Updates
 * @property {{ version: string, url: string } | null} latest
 * @property {boolean} checked
 */
/** @type {Updates} */
const updates = { latest: null, checked: false };
/** @returns {Promise<Updates>} */
async function checkUpdates() {
  try {
    updates.latest = await newerRelease(VERSION);
    updates.checked = true;
  } catch {
    // Offline or rate-limited: keep what we knew.
  }
  return updates;
}
/**
 * @param {boolean} demo
 * @returns {{ demo: boolean, version: string, update?: { version: string, url: string } | null, updateChecked?: boolean }}
 */
const info = (demo) => ({
  demo,
  version: VERSION,
  ...(demo ? {} : { update: updates.latest, updateChecked: updates.checked }),
});

// Every answer carries these: no sniffing types, no framing by another site (the page has
// buttons that cancel runs), and no Referer leaking local URLs to github.com.
const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};
// The page loads only its own files and talks only to this server (the desktop app's CSP,
// without the Tauri and GitHub entries the browser version never uses).
const PAGE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

// Files from dist/, read and kept with their gzip and an ETag. Files in assets/ have a
// content hash in their name, so they are cached forever; pages are revalidated by mtime
// so `npm run build:web` still takes effect under a running server.
/**
 * @typedef {Object} StaticFile
 * @property {Buffer} body
 * @property {Buffer | null} gzip
 * @property {string} etag
 * @property {string} cache
 * @property {number} mtimeMs
 */
/** @type {Map<string, StaticFile>} */
const files = new Map();
/**
 * @param {string} name
 * @returns {Promise<StaticFile>}
 */
async function staticFile(name) {
  const immutable = name.startsWith("assets/");
  const hit = files.get(name);
  if (hit && immutable) return hit;
  const full = join(DIST, name);
  const mtimeMs = immutable ? 0 : (await stat(full)).mtimeMs;
  if (hit && hit.mtimeMs === mtimeMs) return hit;
  const body = await readFile(full);
  const ext = extname(name);
  const file = {
    body,
    gzip: COMPRESS.has(ext) && body.length > 1024 ? await gzipAsync(body) : null,
    etag: `"${body.length.toString(36)}-${createHash("sha1").update(body).digest("base64url").slice(0, 16)}"`,
    cache: immutable ? "public, max-age=31536000, immutable" : "no-cache",
    mtimeMs,
  };
  files.set(name, file);
  return file;
}

/**
 * @param {Res} res
 * @param {number} status
 * @param {unknown} body
 */
const json = (res, status, body) => {
  res.writeHead(status, { ...SECURITY, "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
};
/**
 * @param {Res} res
 * @param {string} body
 * @param {boolean} [head]
 */
const text = (res, body, head = false) => {
  res.writeHead(200, { ...SECURITY, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  return res.end(head ? undefined : body);
};
/**
 * @param {Res} res
 * @param {(send: (o: unknown) => void) => Promise<unknown>} fn
 */
async function streamNdjson(res, fn) {
  res.writeHead(200, { ...SECURITY, "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
  /** @param {unknown} o */
  const send = (o) => res.write(`${JSON.stringify(o)}\n`);
  try {
    await fn(send);
  } finally {
    res.end();
  }
}

/**
 * @param {Req} req
 * @param {number} [limit]
 * @returns {Promise<string>}
 */
async function readBody(req, limit = 64 * 1024) {
  let size = 0;
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error("too large");
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// /api/state, without the job list when the page already holds it (src/state-feed.js).
const stateAnswer = stateAnswers((text) => createHash("sha1").update(text).digest("base64url"));

/** @param {string} s */
const sha = (s) => createHash("sha256").update(s).digest();
const DISPLAY_TOKEN_SHA = DISPLAY_TOKEN ? sha(DISPLAY_TOKEN) : null;
const METRICS_TOKEN_SHA = METRICS_TOKEN ? sha(METRICS_TOKEN) : null;
/**
 * A request that carries the display token, when one is set.
 * @param {Req} req
 * @param {URL} url
 * @returns {boolean}
 */
function displayTokenOk(req, url) {
  if (!DISPLAY_TOKEN_SHA) return false;
  const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
  const given = auth ?? url.searchParams.get("token") ?? "";
  return timingSafeEqual(sha(given), DISPLAY_TOKEN_SHA);
}

/**
 * A request that carries the metrics token, when one is set. Header only: Prometheus sends it.
 * @param {Req} req
 * @returns {boolean}
 */
function metricsTokenOk(req) {
  if (!METRICS_TOKEN_SHA) return false;
  const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
  return timingSafeEqual(sha(given), METRICS_TOKEN_SHA);
}

/**
 * @param {Req} req
 * @param {number} port
 * @returns {boolean}
 */
function isAllowedClient(req, port) {
  const site = req.headers["sec-fetch-site"];
  return (
    isOwnHost(req.headers.host, port, EXTRA_HOSTS) &&
    isOwnOrigin(req.headers.origin, port, EXTRA_HOSTS) &&
    site !== "cross-site" &&
    site !== "same-site"
  );
}

/**
 * /metrics: what the dashboard shows, for Prometheus, VictoriaMetrics or the OpenTelemetry Collector.
 * @param {Req} req
 * @param {Res} res
 */
function sendMetrics(req, res) {
  const now = Date.now();
  const body = DEMO
    ? prometheusText(demoState(now), now, demoHistory(now), { version: VERSION })
    : prometheusText({ ...poller.state, now }, now, history, { version: VERSION });
  res.writeHead(200, { ...SECURITY, "Content-Type": METRICS_TYPE, "Cache-Control": "no-store" });
  return res.end(req.method === "HEAD" ? undefined : body);
}

/**
 * /api/display: JSON by default, ?format=text for plain lines (?width=, ?max= to fit the
 * panel, ?layout= for the fleet, wall or prs document).
 * @param {Req} req
 * @param {Res} res
 * @param {URL} url
 */
function sendDisplay(req, res, url) {
  const q = url.searchParams;
  /**
   * @param {string | null} v
   * @param {number} lo
   * @param {number} hi
   * @param {number} d
   * @returns {number}
   */
  const clamp = (v, lo, hi, d) =>
    Number.isFinite(Number(v)) && v !== null ? Math.min(hi, Math.max(lo, Math.floor(Number(v)))) : d;
  const now = Date.now();
  const layout = q.get("layout") ?? "fleet";
  const rawMax = q.get("max");
  // A wall holds more than a small panel, so it lists more by default and allows more.
  const wall = layout === "wall";
  const max = rawMax === null ? undefined : clamp(rawMax, 0, wall ? 20 : 10, wall ? 12 : 4);
  const opts = { layout, ...(max === undefined ? {} : { max }) };
  /** @type {import("./src/display.js").DisplaySummary} */
  let summary;
  try {
    summary = DEMO
      ? displaySummary(demoState(now), now, demoHistory(now), opts)
      : displaySummary({ ...poller.state, now }, now, history, opts);
  } catch (e) {
    return json(res, 400, { error: String(/** @type {any} */ (e)?.message ?? e) });
  }
  if (q.get("format") === "text")
    return text(res, displayText(summary, clamp(q.get("width"), 10, 80, 20)), req.method === "HEAD");
  return json(res, 200, summary);
}

/**
 * A day of history as one self-contained HTML file (src/replay-export.js), to keep or share.
 * @param {Res} res
 * @param {URL} url
 */
function replayExport(res, url) {
  const raw = url.searchParams.get("day");
  const day = Number(raw);
  // Date's range is ±8.64e15 ms; past it the file would be named pitwall-replay-NaN-NaN-NaN.
  if (raw === null || raw.trim() === "" || !Number.isFinite(day) || Math.abs(day) > 8.64e15)
    return json(res, 400, { error: "day must be a finite moment in milliseconds, like ?day=1765400000000." });
  const now = Date.now();
  // In the demo, the demo's history and targets; otherwise what this server has seen.
  const state = DEMO ? demoState(now) : poller.state;
  const targets = state.targets.map((t) => ({
    id: t.id,
    name: t.name,
    slots: t.nodes.reduce((n, node) => n + nodeSlots(t, node), 0),
  }));
  const body = replayHtml(DEMO ? demoHistory(now) : history, day, now, targets);
  res.writeHead(200, {
    ...SECURITY,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Disposition": `attachment; filename="${replayFileName(day)}"`,
    "Cache-Control": "no-store",
  });
  return res.end(body);
}

/**
 * Job log: text, last part only. The repo must be one a target serves.
 * @param {Res} res
 * @param {URL} url
 */
async function logTail(res, url) {
  const repo = url.searchParams.get("repo"),
    job = url.searchParams.get("job");
  if (!poller.state.repos.some((r) => `${r.owner}/${r.name}` === repo) || !/^\d{1,20}$/.test(job ?? ""))
    return json(res, 400, { error: "Unknown repo or job." });
  try {
    const stdout = await ghLog(`repos/${repo}/actions/jobs/${job}/logs`);
    return text(res, stdout.slice(-LOG_TAIL));
  } catch (e) {
    const err = /** @type {ExecError} */ (e);
    return json(res, 502, { error: logError(err.stderr || err.message) });
  }
}

/**
 * Live log of a running job: read from its runner pod over SSH.
 * @param {Res} res
 * @param {URL} url
 */
async function liveLog(res, url) {
  try {
    const { hosts, namespace, pod } = runnerPodFor(
      /** @type {import("./src/livelog.js").LiveState} */ (/** @type {unknown} */ (poller.state)),
      Number(url.searchParams.get("job")),
    );
    const host = hosts.find(isValidHost);
    if (!host) throw new Error("No valid SSH host for that target.");
    const { stdout } = await run(...onHost(host, liveLogCommand(liveLogScript, namespace, pod)), {
      timeout: 20_000,
      maxBuffer: 8 << 20,
    });
    return text(res, stdout);
  } catch (e) {
    const err = /** @type {ExecError} */ (e);
    return json(res, 502, { error: err.cmd ? sshError(e) : String(err.message ?? e) });
  }
}

/**
 * The check of a host-runner request: what it would expose.
 * @param {Req} req
 * @param {Res} res
 */
async function hostRunnerCheck(req, res) {
  try {
    return json(res, 200, await hostRunners.check(JSON.parse(await readBody(req))));
  } catch (e) {
    return json(res, 400, { error: String(/** @type {any} */ (e)?.message ?? e) });
  }
}

/**
 * Register or remove this machine's runner, streamed one JSON object per line.
 * @param {Req} req
 * @param {Res} res
 * @param {"add" | "remove"} op
 */
async function hostRunnerChange(req, res, op) {
  /** @type {any} */
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return json(res, 400, { error: "Couldn't read that request." });
  }
  // What the change is about: the runner's name when removing, the org or repos when adding.
  const target =
    op === "remove"
      ? String(body?.name ?? "")
      : String(body?.org || (Array.isArray(body?.repos) ? body.repos.join(", ") : (body?.repos ?? "")));
  return streamNdjson(res, async (send) => {
    try {
      const message =
        op === "add"
          ? await hostRunners.add(body, (line) => send({ line }))
          : await hostRunners.remove(String(body?.name ?? ""), (line) => send({ line }));
      await audit("host-runner", target || null, { op }, true, message);
      send({ done: true, ok: true, message });
      plugins.emit("host-runner", { op, ok: true, message });
    } catch (e) {
      const error = String(/** @type {any} */ (e)?.message ?? e);
      await audit("host-runner", target || null, { op }, false, error);
      send({ done: true, ok: false, error });
      plugins.emit("host-runner", { op, ok: false, error });
    } finally {
      poller.rescan();
    }
  });
}

/**
 * Run an action (cancel, rerun) and tell the plugins.
 * @param {Req} req
 * @param {Res} res
 */
async function actionRoute(req, res) {
  /** @type {any} */
  let body;
  try {
    body = JSON.parse(await readBody(req));
    await runAction(poller, body);
    await audit(
      "action",
      body.repo ?? null,
      { op: body.action, id: body.id ?? null },
      true,
      `${body.action} ${body.id}`,
    );
    plugins.emit("action", { action: body.action, repo: body.repo, id: body.id });
    return json(res, 200, { ok: true });
  } catch (e) {
    const error = String(/** @type {any} */ (e)?.message ?? e);
    if (body) await audit("action", body.repo ?? null, { op: body.action, id: body.id ?? null }, false, error);
    return json(res, 400, { error });
  }
}

/**
 * Give a repo runners or take them away, streamed one JSON object per line.
 * @param {Req} req
 * @param {Res} res
 */
async function repoChangeRoute(req, res) {
  /** @type {ReturnType<typeof checkRepoChange>} */
  let change;
  /** @type {any} */
  let body;
  try {
    body = JSON.parse(await readBody(req));
    change = checkRepoChange(poller.state, config, body);
  } catch (e) {
    return json(res, 400, { error: String(/** @type {any} */ (e)?.message ?? e) });
  }
  if (changing) return json(res, 409, { error: `Still working on ${changing}.` });
  changing = `${change.owner}/${change.repo}`;
  const target = config.targets?.find((t) => t.id === body.targetId)?.name ?? null;
  const detail = { op: change.op, repo: `${change.owner}/${change.repo}` };
  return streamNdjson(res, async (send) => {
    const what = { op: change.op, owner: change.owner, repo: change.repo, label: change.label };
    try {
      const message = await changeRepo(change, (line) => send({ line }));
      await audit("repo", target, detail, true, `${change.op === "add" ? "added" : "removed"} ${detail.repo}`);
      send({ done: true, ok: true, message });
      plugins.emit("repos", { ...what, ok: true, message });
    } catch (e) {
      const error = String(/** @type {any} */ (e)?.message ?? e);
      await audit("repo", target, detail, false, error);
      send({ done: true, ok: false, error });
      plugins.emit("repos", { ...what, ok: false, error });
    } finally {
      changing = null;
      poller.rescan();
    }
  });
}

/**
 * Save the targets the page sends, and start watching them.
 * @param {Req} req
 * @param {Res} res
 */
async function configRoute(req, res) {
  try {
    const { config: next, errors } = validateConfig(JSON.parse(await readBody(req)));
    if (Object.keys(errors).length) {
      await audit("config", null, { errors }, false, "the configuration wasn't valid");
      return json(res, 400, { errors });
    }
    await writeFile(`${CONFIG}.tmp`, JSON.stringify(next, null, 2));
    await rename(`${CONFIG}.tmp`, CONFIG);
    config = next;
    poller.reload();
    await audit(
      "config",
      null,
      { targets: next.targets.map((t) => t.id) },
      true,
      `saved ${next.targets.length} target(s)`,
    );
    plugins.emit("config", { targets: next.targets.map((t) => t.id) });
    return json(res, 200, config);
  } catch (e) {
    await audit("config", null, {}, false, String(/** @type {any} */ (e)?.message ?? e));
    return json(res, 400, { error: "Couldn't read that configuration." });
  }
}

/**
 * One bundle of local data: the shape `pitwall export` writes and `POST /api/bundle` reads
 * (src/bundle.js).
 * @param {number} at
 * @param {unknown} config
 * @param {unknown[]} history
 * @param {unknown[]} health
 * @returns {{ v: number, at: number, config: unknown, history: unknown[], health: unknown[] }}
 */
const bundleDoc = (at, config, history, health) => ({ v: 1, at, config, history, health });

/**
 * Merge a posted bundle into this server's data with the CLI's rules (src/bundle.js), then
 * save it: history and health atomically, and the config too with ?config=1 (the poller
 * reloads for a new config). Answers with the summary the CLI prints.
 * @param {Req} req
 * @param {Res} res
 * @param {URL} url
 */
/** What a client without the page's own headers gets when the sync token is set. */
const SYNC_AUTH = "This server wants its sync token: Authorization: Bearer <PITWALL_SYNC_TOKEN>.";

/**
 * True when the request carries the configured sync token (PITWALL_SYNC_TOKEN), compared in
 * constant time. False when no token is configured.
 * @param {Req} req
 * @returns {boolean}
 */
function syncTokenOk(req) {
  const want = process.env.PITWALL_SYNC_TOKEN;
  if (!want) return false;
  const got = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * True when /api/bundle reads may answer: always without a configured token, else only with it.
 * An OIDC bearer is checked beside this (see oidcError).
 * @param {Req} req
 * @returns {boolean}
 */
const syncAllowed = (req) => !process.env.PITWALL_SYNC_TOKEN || syncTokenOk(req);

/**
 * The bearer token a request carries, if any.
 * @param {Req} req
 * @returns {string}
 */
const bearer = (req) => /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? ""))?.[1]?.trim() ?? "";

/**
 * Check an OIDC bearer. On success, its claims; otherwise one short line: no claims and no
 * key material reach the answer.
 * @param {string} token
 * @returns {Promise<{ claims?: Record<string, unknown>, error?: string }>}
 */
async function oidcCheck(token) {
  try {
    return { claims: await verifyOidc(token, { issuer: OIDC_ISSUER, audience: OIDC_AUDIENCE }) };
  } catch (e) {
    return {
      error: String(/** @type {any} */ (e)?.message ?? e)
        .split("\n")[0]
        .slice(0, 200),
    };
  }
}

/**
 * Merge a posted bundle into this server's data, atomically.
 * @param {Req} req
 * @param {Res} res
 * @param {URL} url
 */
async function bundleRoute(req, res, url) {
  /** @type {unknown} */
  let posted;
  try {
    posted = JSON.parse(await readBody(req, 64 << 20));
  } catch (e) {
    return json(res, 400, { error: `This isn't a Pitwall export: ${String(/** @type {any} */ (e)?.message ?? e)}` });
  }
  /** @type {ReturnType<typeof mergeBundle>} */
  let merged;
  try {
    merged = mergeBundle({ history, health, config }, posted, url.searchParams.get("config") === "1");
  } catch (e) {
    return json(res, 400, { error: String(/** @type {any} */ (e)?.message ?? e) });
  }
  // GITLAB_TOKEN goes to each GitLab target's host, so a bundle may not name a GitLab host
  // this instance doesn't already use: a relay writer could otherwise point a target at a
  // server they run and collect the token.
  if (merged.config) {
    const known = gitlabHosts(config);
    known.add(GITLAB_HOST);
    const foreign = [...gitlabHosts(merged.config)].filter((h) => !known.has(h));
    if (foreign.length) {
      const error = `This bundle names a GitLab host this Pitwall doesn't use (${foreign.join(", ")}). Add it in Settings first.`;
      await audit("config", null, { via: "bundle", hosts: foreign }, false, error);
      return json(res, 400, { error });
    }
  }
  try {
    // Through a temporary file and rename, like the config: a crash can't leave half a file.
    await writeFile(`${HISTORY}.tmp`, toLines(merged.history).join("\n") + (merged.history.length ? "\n" : ""));
    await rename(`${HISTORY}.tmp`, HISTORY);
    await writeFile(`${HEALTH}.tmp`, healthLines(merged.health).join("\n") + (merged.health.length ? "\n" : ""));
    await rename(`${HEALTH}.tmp`, HEALTH);
    history = merged.history;
    health = merged.health;
    if (merged.config) {
      await writeFile(`${CONFIG}.tmp`, JSON.stringify(merged.config, null, 2));
      await rename(`${CONFIG}.tmp`, CONFIG);
      config = merged.config;
      poller.reload();
      const targets = merged.config.targets.map((t) => t.id);
      await audit("config", null, { via: "bundle", targets }, true, `relayed ${targets.length} target(s)`);
      plugins.emit("config", { targets });
    }
    return json(res, 200, merged.summary);
  } catch (e) {
    if (merged.config)
      await audit("config", null, { via: "bundle" }, false, String(/** @type {any} */ (e)?.message ?? e));
    return json(res, 500, {
      error: `Couldn't save the merged bundle: ${String(/** @type {any} */ (e)?.message ?? e)}`,
    });
  }
}

/**
 * The GitLab hosts a configuration's targets read from, without a trailing slash.
 * @param {{ targets?: Array<{ source?: string, host?: string }> } | null | undefined} conf
 * @returns {Set<string>}
 */
function gitlabHosts(conf) {
  return new Set(
    (conf?.targets ?? [])
      .filter((t) => t.source === "gitlab")
      .map((t) => String(t.host || GITLAB_HOST).replace(/\/+$/, "")),
  );
}

/**
 * A plugin's own route under /api/x/: its handler, with the page-only rule for writes.
 * @param {Req} req
 * @param {Res} res
 * @param {string} path
 * @param {URL} url
 * @param {number} port
 */
async function pluginRoute(req, res, path, url, port) {
  const route = plugins.route(/** @type {string} */ (req.method), path);
  if (!route) return json(res, 404, { error: "No such plugin route." });
  // The same rule as Pitwall's own API: only this page may call what changes something.
  if (req.method !== "GET" && (req.headers["x-pitwall"] !== "1" || !isOwnOrigin(req.headers.origin, port, EXTRA_HOSTS)))
    return json(res, 403, { error: "Forbidden" });
  try {
    return await route.handler(
      req,
      res,
      /** @type {RouteCtx} */ ({
        json: (status, body) => json(res, status, body),
        body: async () => JSON.parse((await readBody(req)) || "null"),
        query: url.searchParams,
      }),
    );
  } catch (e) {
    if (!res.headersSent) return json(res, 500, { error: String(/** @type {any} */ (e)?.message ?? e) });
    return res.end();
  }
}

/**
 * A plugin's file under /x/, which the page loads as a module (or a stylesheet).
 * @param {Res} res
 * @param {string} path
 */
async function pluginFile(res, path) {
  const file = await plugins.file(path).catch(() => null);
  if (!file) return res.writeHead(404, SECURITY).end();
  res.writeHead(200, { ...SECURITY, "Content-Type": file.type, "Cache-Control": "no-cache" });
  return res.end(file.body);
}

const server = createServer(async (req, res) => {
  const url = new URL(/** @type {string} */ (req.url), "http://localhost");
  const path = url.pathname;
  // ?since=<ms>: only the health samples after then, so the machine page can top up its graphs.
  const since = Number(url.searchParams.get("since"));

  // The API answers this machine's own page only (and the names in PITWALL_HOSTS). Checking Host
  // stops another site from reaching it through a domain it points at 127.0.0.1; checking
  // Origin stops cross-site reads (src/origin.js). Sec-Fetch-Site stops another site's <img> or
  // <script> tags from making this server call GitHub, gh or ssh for it: those send no Origin,
  // but browsers mark them cross-site.
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  // The desk display summary: read-only, and the one route a device on the network may reach
  // with the display token. Without one it is held to the same rule as the rest of the API.
  if (
    path === "/api/display" &&
    (req.method === "GET" || req.method === "HEAD") &&
    (displayTokenOk(req, url) || isAllowedClient(req, port))
  ) {
    return sendDisplay(req, res, url);
  }
  // /metrics: read-only. A scraper with the token may read it from anywhere this port reaches;
  // without one it is held to the API's rule (this machine, and no other website).
  if (path === "/metrics") {
    if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405, SECURITY).end();
    if (!metricsTokenOk(req) && !isAllowedClient(req, port)) return json(res, 403, { error: "Forbidden" });
    return sendMetrics(req, res);
  }
  if (path.startsWith("/api/") && !isAllowedClient(req, port)) return json(res, 403, { error: "Forbidden" });

  // Plugins answer the same way in the demo and for real; they decide what the demo means to them.
  // [method ("*": any), path, prefix?, handler]
  /** @type {[string, string, boolean, () => unknown][]} */
  const pluginRoutes = [
    ["GET", "/api/plugins", false, () => json(res, 200, plugins.list())],
    ["*", "/api/x/", true, () => pluginRoute(req, res, path, url, port)],
    ["GET", "/x/", true, () => pluginFile(res, path)],
  ];
  for (const [method, p, prefix, handler] of pluginRoutes)
    if ((prefix ? path.startsWith(p) : path === p) && (method === "*" || req.method === method)) return handler();

  // A day of Replay as one HTML file, in the demo too (src/replay-export.js).
  if (path === "/api/replay/export" && req.method === "GET") return replayExport(res, url);

  if (DEMO) {
    // The demo's answers, as rows: [path, method (null: any), status, kind, handler].
    /** @typedef {[string, string | null, number, "json" | "text", () => any]} DemoRow */
    /** @type {DemoRow[]} */
    const demos = [
      ["/api/state", null, 200, "json", () => demoState(Date.now())],
      ["/api/history", null, 200, "json", () => demoHistory(Date.now())],
      ["/api/health", null, 200, "json", () => healthSince(demoHealth(Date.now()), since)],
      [
        "/api/bundle",
        "GET",
        200,
        "json",
        () => bundleDoc(Date.now(), demoConfig(), demoHistory(Date.now()), demoHealth(Date.now())),
      ],
      ["/api/config", "GET", 200, "json", () => demoConfig()],
      ["/api/info", null, 200, "json", () => info(true)],
      ["/api/log", null, 200, "text", () => demoLog()],
      ["/api/live-log", null, 200, "text", () => demoLog()],
      [
        "/api/repos/addable",
        null,
        400,
        "json",
        () => ({ error: "This is the demo: there are no GitHub repos to add." }),
      ],
      ["/api/host-runner", "GET", 200, "json", async () => hostRunners.status()],
      ["/api/audit", "GET", 200, "json", () => ({ entries: [] })],
    ];
    for (const [p, method, status, kind, handler] of demos)
      if (path === p && (method === null || req.method === method)) {
        const body = await handler();
        return kind === "text" ? text(res, body) : json(res, status, body);
      }
    if (path.startsWith("/api/")) return json(res, 400, { error: "This is the demo: nothing is changed." });
  }

  // The bundle relay can be guarded by a shared token (see syncTokenOk) or an OIDC bearer
  // (src/oidc.js). A bearer that is offered must verify: a bad one is a 401, never a fallback.
  if (path === "/api/bundle" && req.method === "GET") {
    const token = bearer(req);
    let oidcOk = false;
    if (OIDC_ISSUER && token && !syncTokenOk(req)) {
      const { error } = await oidcCheck(token);
      if (error) return json(res, 401, { error: `OIDC token rejected: ${error}` });
      oidcOk = true;
    }
    // With OIDC configured, a read needs a credential too ("reads need only a valid token",
    // docs/relay.md): no bearer at all is a 401, not an open read.
    if ((!syncAllowed(req) || (OIDC_ISSUER && !syncTokenOk(req))) && !oidcOk)
      return json(res, 401, { error: SYNC_AUTH });
  }

  // The plain reads: one table, so a new one is a row and its method is decided once.
  /** @typedef {[string, string | null, () => unknown]} ReadRow */
  /** @type {ReadRow[]} */
  const reads = [
    ["/api/state", null, () => stateAnswer(poller.state, Date.now(), url.searchParams.get("jobs"))], // any method, as before
    ["/api/info", null, () => info(false)],
    ["/api/config", "GET", () => config],
    ["/api/history", "GET", () => history],
    ["/api/health", "GET", () => healthSince(health, since)],
    ["/api/bundle", "GET", () => bundleDoc(Date.now(), config, history, health)],
  ];
  for (const [p, method, handler] of reads)
    if (path === p && (method === null || req.method === method)) return json(res, 200, handler());

  // The local audit log (src/audit.js), newest first: Settings' "Recent changes" reads it.
  // Read-only; a missing file is an empty list. At most 200 entries, 20 by default.
  if (path === "/api/audit" && req.method === "GET") {
    const asked = Math.floor(Number(url.searchParams.get("limit")));
    const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 200) : 20;
    return json(res, 200, { entries: await readAudit(AUDIT, limit) });
  }

  // Settings' "Check for updates": ask GitHub now.
  if (path === "/api/check-update" && req.method === "POST") {
    if (checksDisabled()) return json(res, 400, { error: "Update checks are off (PITWALL_NO_UPDATE_CHECK)." });
    await checkUpdates();
    return updates.checked ? json(res, 200, info(false)) : json(res, 502, { error: "Couldn't reach GitHub." });
  }

  // The streaming reads, as rows: [path, handler].
  /** @typedef {[string, (res: Res, url: URL) => unknown]} StreamRow */
  /** @type {StreamRow[]} */
  const streams = [
    ["/api/log", logTail],
    ["/api/live-log", liveLog],
  ];
  for (const [p, handler] of streams) if (path === p && req.method === "GET") return handler(res, url);

  // The GitHub repos that could get runners on a target.
  if (path === "/api/repos/addable" && req.method === "GET") {
    try {
      const target = url.searchParams.get("target");
      return json(res, 200, await addableRepos(poller.get, poller.state, /** @type {string} */ (target)));
    } catch (e) {
      return json(res, 502, { error: String(/** @type {any} */ (e)?.message ?? e) });
    }
  }

  // Everything below changes something, so only this page may call it: a custom header
  // forces a CORS preflight that other sites can't pass, and the Origin, when sent, must
  // be this server.
  const ownPage = () => req.headers["x-pitwall"] === "1" && isOwnOrigin(req.headers.origin, port, EXTRA_HOSTS);

  // This machine as a runner: what's registered here, a check of a request (what it would
  // expose), and registering or removing, streamed like a repo change.
  if (path === "/api/host-runner" && req.method === "GET") return json(res, 200, await hostRunners.status());
  /** @typedef {[string, (req: Req, res: Res) => unknown]} HostRoute */
  /** @type {HostRoute[]} */
  const hostRoutes = [
    ["/api/host-runner/check", hostRunnerCheck],
    ["/api/host-runner/add", (req, res) => hostRunnerChange(req, res, "add")],
    ["/api/host-runner/remove", (req, res) => hostRunnerChange(req, res, "remove")],
  ];
  for (const [p, handler] of hostRoutes)
    if (path === p && req.method === "POST") {
      if (!ownPage()) return json(res, 403, { error: "Forbidden" });
      return handler(req, res);
    }

  /** @typedef {[string, string, (req: Req, res: Res, url: URL) => unknown, boolean?]} WriteRoute */
  /** @type {WriteRoute[]} */
  const writes = [
    ["POST", "/api/action", actionRoute],
    ["POST", "/api/repos/change", repoChangeRoute],
    ["PUT", "/api/config", configRoute],
    ["POST", "/api/bundle", bundleRoute, true],
  ];
  for (const [method, p, handler, viaToken] of writes)
    if (path === p && req.method === method) {
      if (!ownPage()) {
        // The bundle relay may come from another instance with the shared token or an OIDC
        // bearer; a bearer may write only with a role PITWALL_OIDC_WRITE_ROLES names.
        let allowed = Boolean(viaToken) && syncTokenOk(req);
        if (!allowed && viaToken && OIDC_ISSUER) {
          const token = bearer(req);
          if (token) {
            const { claims, error } = await oidcCheck(token);
            if (error) return json(res, 401, { error: `OIDC token rejected: ${error}` });
            allowed = hasWriteRole(claims ?? {}, { roleClaim: OIDC_ROLE_CLAIM, writeRoles: OIDC_WRITE_ROLES });
          }
        }
        if (!allowed) return json(res, 403, { error: "Forbidden" });
      }
      return handler(req, res, url);
    }

  // Static files from dist/ only: a flat name with a known type, at the top or in assets/, never "..".
  if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405, SECURITY).end();
  const name = path === "/" ? "index.html" : path.slice(1);
  const type = TYPES[extname(name)];
  if (!type || !/^(assets\/)?[\w-][\w.-]*$/.test(name) || name.includes(".."))
    return res.writeHead(404, SECURITY).end();
  let file;
  try {
    file = await staticFile(name);
  } catch {
    return res.writeHead(404, SECURITY).end();
  }
  /** @type {Record<string, string | number>} */
  const headers = { ...SECURITY, "Content-Type": type, "Cache-Control": file.cache, ETag: file.etag };
  if (type.startsWith("text/html")) headers["Content-Security-Policy"] = PAGE_CSP;
  if (file.gzip) headers.Vary = "Accept-Encoding";
  if (req.headers["if-none-match"] === file.etag) return res.writeHead(304, headers).end();
  const gzip = file.gzip && /\bgzip\b/.test(req.headers["accept-encoding"] ?? "");
  const body = gzip ? /** @type {Buffer} */ (file.gzip) : file.body;
  if (gzip) headers["Content-Encoding"] = "gzip";
  headers["Content-Length"] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}).listen(PORT, HOST, () => {
  console.log(
    `Pitwall${DEMO ? " (demo data)" : ""} → http://localhost:${/** @type {import("node:net").AddressInfo} */ (server.address()).port}`,
  );
  // Pitwall has no login. The Host and Origin checks above stop other websites, not other
  // machines: anything that can reach this port can set its own Host header.
  if (!LOOPBACK.has(HOST) && process.env.PITWALL_CONTAINER !== "1")
    console.warn(
      `Warning: listening on ${HOST}. Pitwall has no login, so any machine that reaches this port can cancel runs and change targets. For desk devices, keep HOST=127.0.0.1 and set PITWALL_DISPLAY_PORT instead.`,
    );
});

/**
 * A single-route listener: which port and host, the token that gates it, and what it serves.
 * @typedef {Object} Sidecar
 * @property {string | undefined} port
 * @property {string} host
 * @property {{ port: string, token: string }} tokenEnv
 * @property {boolean} tokenPresent
 * @property {string} route
 * @property {string} label
 * @property {(req: Req, url: URL) => boolean} checkToken
 * @property {(req: Req, res: Res, url: URL) => unknown} handle
 */

/**
 * Starts a single-route, token-gated listener on its own port (desk display or Prometheus scraper).
 * @param {Sidecar} options
 */
function startSidecarServer({ port, host, tokenEnv, tokenPresent, route, label, checkToken, handle }) {
  if (!port) return;
  if (!tokenPresent) {
    console.error(`${tokenEnv.port} needs ${tokenEnv.token}.`);
    process.exit(1);
  }
  const s = createServer((req, res) => {
    const url = new URL(/** @type {string} */ (req.url), "http://localhost");
    if (url.pathname !== route) return res.writeHead(404, SECURITY).end();
    if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405, SECURITY).end();
    if (!checkToken(req, url)) return json(res, 403, { error: "Forbidden" });
    return handle(req, res, url);
  }).listen(Number(port), host, () =>
    console.log(`${label} → port ${/** @type {import("node:net").AddressInfo} */ (s.address()).port}, ${route} only`),
  );
}

// Desk devices: /api/display with the token, on its own port, and nothing else.
startSidecarServer({
  port: DISPLAY_PORT,
  host: DISPLAY_HOST,
  tokenEnv: { port: "PITWALL_DISPLAY_PORT", token: "PITWALL_DISPLAY_TOKEN" },
  tokenPresent: Boolean(DISPLAY_TOKEN),
  route: "/api/display",
  label: "Desk display",
  checkToken: displayTokenOk,
  handle: sendDisplay,
});

// Scrapers: /metrics with the token, on its own port, and nothing else.
startSidecarServer({
  port: METRICS_PORT,
  host: METRICS_HOST,
  tokenEnv: { port: "PITWALL_METRICS_PORT", token: "PITWALL_METRICS_TOKEN" },
  tokenPresent: Boolean(METRICS_TOKEN),
  route: "/metrics",
  label: "Metrics",
  checkToken: metricsTokenOk,
  handle: sendMetrics,
});

if (!DEMO && !checksDisabled()) {
  checkUpdates();
  setInterval(checkUpdates, 6 * 3600_000).unref();
}
