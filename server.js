#!/usr/bin/env node
// Pi CI — a local dashboard for the GitHub Actions jobs that run on the Pi's ARC runners.
//
// Two sources, polled in the background:
//   * The Pi (over SSH): which repos are registered and which runner pods are alive.
//   * GitHub (with your `gh` login): recent runs per repo, keeping only jobs labelled `pi-k3s`.
//
// Usage:  node server.js        then open http://localhost:4377
// Env:    PORT, PI_HOSTS (comma list, tried in order), RUNNER_LABEL, PI_SLOTS

import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4377);
const PI_HOSTS = (process.env.PI_HOSTS || "my-pi-local,my-pi").split(",").map((h) => h.trim()).filter(Boolean);
const LABEL = process.env.RUNNER_LABEL || "pi-k3s";
const SLOTS = Number(process.env.PI_SLOTS || 2); // Pi-wide cap set by the runner pod CPU request
const RUNS_PER_REPO = 15;
const PI_EVERY_MS = 5_000;
const GH_EVERY_MS = 15_000;
const REPO_CACHE = join(HERE, ".repos.json");

const state = {
  pi: { host: null, ok: false, error: "Not checked yet", checkedAt: null, pods: [], slots: SLOTS },
  github: { ok: false, error: "Not checked yet", checkedAt: null, rateRemaining: null },
  repos: [], // [{ owner, name, url }]
  jobs: {}, // "owner/name" -> [job]
};

// ---------- The Pi ----------

const sshOpts = [
  "-o", "BatchMode=yes",
  "-o", "ConnectTimeout=4",
  "-o", "ControlMaster=auto",
  "-o", "ControlPath=/tmp/pi-ci-%C", // macOS caps socket paths at ~104 chars, so not $TMPDIR
  "-o", "ControlPersist=120",
];
const remote = `export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
echo '{"ars":'; kubectl get autoscalingrunnersets -A -o json
echo ',"pods":'; kubectl get pods -A -o json
echo '}'`;

async function pollPi() {
  const errs = [];
  for (const host of PI_HOSTS) {
    try {
      const { stdout } = await run("ssh", [...sshOpts, host, remote], { timeout: 15_000, maxBuffer: 32 << 20 });
      const data = JSON.parse(stdout);
      const repos = data.ars.items
        .map((s) => s.spec.githubConfigUrl)
        .map((url) => {
          const [owner, name] = new URL(url).pathname.split("/").filter(Boolean);
          return { owner, name, url };
        })
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
      const nsToRepo = Object.fromEntries(
        data.ars.items.map((s) => [s.metadata.namespace, new URL(s.spec.githubConfigUrl).pathname.split("/").pop()]),
      );
      const pods = data.pods.items
        .filter((p) => nsToRepo[p.metadata.namespace])
        .map((p) => ({
          name: p.metadata.name,
          repo: nsToRepo[p.metadata.namespace],
          phase: p.status.phase,
          startedAt: p.status.startTime || p.metadata.creationTimestamp,
          ready: (p.status.containerStatuses || []).every((c) => c.ready),
        }));
      state.pi = { host, ok: true, error: null, checkedAt: Date.now(), pods, slots: SLOTS };
      if (JSON.stringify(repos) !== JSON.stringify(state.repos)) {
        state.repos = repos;
        writeFile(REPO_CACHE, JSON.stringify(repos)).catch(() => {});
      }
      return;
    } catch (e) {
      errs.push(`${host}: ${(e.stderr || e.message || String(e)).toString().trim().split("\n").pop()}`);
    }
  }
  state.pi = { ...state.pi, ok: false, error: errs.join(" · "), checkedAt: Date.now() };
}

// ---------- GitHub ----------

let token = null;
const etags = new Map(); // url -> { etag, body }
const jobCache = new Map(); // runId -> { done, jobs }

async function gh(path) {
  if (!token) token = (await run("gh", ["auth", "token"])).stdout.trim();
  const url = `https://api.github.com${path}`;
  const cached = etags.get(url);
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "pi-ci-dashboard",
      ...(cached ? { "If-None-Match": cached.etag } : {}),
    },
  });
  const remaining = res.headers.get("x-ratelimit-remaining");
  if (remaining) state.github.rateRemaining = Number(remaining);
  if (res.status === 304 && cached) return cached.body; // conditional hits don't spend rate limit
  if (res.status === 401) token = null;
  if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}`);
  const body = await res.json();
  const etag = res.headers.get("etag");
  if (etag) etags.set(url, { etag, body });
  return body;
}

async function limit(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    }),
  );
  return out;
}

async function repoJobs({ owner, name }) {
  const { workflow_runs: runs } = await gh(`/repos/${owner}/${name}/actions/runs?per_page=${RUNS_PER_REPO}`);
  const perRun = await limit(runs, 4, async (r) => {
    const hit = jobCache.get(r.id);
    if (hit && hit.done) return hit.jobs;
    const { jobs } = await gh(`/repos/${owner}/${name}/actions/runs/${r.id}/jobs?per_page=100`);
    const mine = jobs
      .filter((j) => (j.labels || []).includes(LABEL))
      .map((j) => ({
        id: j.id,
        runId: r.id,
        name: j.name,
        workflow: r.name,
        title: r.display_title,
        branch: r.head_branch,
        event: r.event,
        actor: r.actor?.login,
        status: j.status,
        conclusion: j.conclusion,
        createdAt: j.created_at || r.created_at,
        startedAt: j.status === "queued" || j.status === "waiting" ? null : j.started_at,
        completedAt: j.completed_at,
        runner: j.runner_name || null,
        url: j.html_url,
      }));
    jobCache.set(r.id, { done: r.status === "completed", jobs: mine });
    return mine;
  });
  return perRun.flat().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

async function pollGitHub() {
  if (!state.repos.length) return;
  try {
    const results = await limit(state.repos, 3, async (r) => [`${r.owner}/${r.name}`, await repoJobs(r)]);
    state.jobs = Object.fromEntries(results);
    state.github = { ...state.github, ok: true, error: null, checkedAt: Date.now() };
  } catch (e) {
    state.github = { ...state.github, ok: false, error: e.message, checkedAt: Date.now() };
  }
}

// ---------- Loop + HTTP ----------

function every(ms, fn) {
  const tick = async () => {
    try { await fn(); } finally { setTimeout(tick, ms); }
  };
  tick();
}

try { state.repos = JSON.parse(await readFile(REPO_CACHE, "utf8")); } catch {}
every(PI_EVERY_MS, pollPi);
setTimeout(() => every(GH_EVERY_MS, pollGitHub), 1500);

const page = () => readFile(join(HERE, "index.html"));

createServer(async (req, res) => {
  if (req.url === "/api/state") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ ...state, label: LABEL, now: Date.now() }));
  } else if (req.url === "/" || req.url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(await page());
  } else {
    res.writeHead(404).end();
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Pi CI → http://localhost:${PORT}`));
