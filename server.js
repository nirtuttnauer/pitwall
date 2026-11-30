#!/usr/bin/env node
// Pi CI — browser version. Polls the Pi and GitHub in the background (src/poller.js)
// and serves the dashboard on localhost. The Tauri app in src-tauri/ runs the same page
// and poller without this server.
//
// Usage:  node server.js        then open http://localhost:4377
// Env:    PORT, PI_HOSTS (comma list, tried in order), RUNNER_LABEL, PI_SLOTS

import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createPoller } from "./src/poller.js";

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "src");
const PORT = Number(process.env.PORT || 4377);
const PI_HOSTS = (process.env.PI_HOSTS || "my-pi-local,my-pi").split(",").map((h) => h.trim()).filter(Boolean);
const REPO_CACHE = join(HERE, ".repos.json");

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

async function piSnapshot() {
  const errs = [];
  for (const host of PI_HOSTS) {
    try {
      const { stdout } = await run("ssh", [...sshOpts, host, remote], { timeout: 15_000, maxBuffer: 32 << 20 });
      return { host, stdout };
    } catch (e) {
      errs.push(`${host}: ${(e.stderr || e.message || String(e)).toString().trim().split("\n").pop()}`);
    }
  }
  throw new Error(errs.join(" · "));
}

let repos = [];
try { repos = JSON.parse(await readFile(REPO_CACHE, "utf8")); } catch {}

const poller = createPoller({
  piSnapshot,
  ghToken: async () => (await run("gh", ["auth", "token"])).stdout,
  headers: { "User-Agent": "pi-ci-dashboard" },
  repos,
  onRepos: (r) => writeFile(REPO_CACHE, JSON.stringify(r)).catch(() => {}),
  ...(process.env.RUNNER_LABEL && { label: process.env.RUNNER_LABEL }),
  ...(process.env.PI_SLOTS && { slots: Number(process.env.PI_SLOTS) }),
});
poller.start();

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path === "/api/state") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ ...poller.state, now: Date.now() }));
    return;
  }
  // Static files from src/ only: a flat name with a known type, no subfolders or "..".
  const name = path === "/" ? "index.html" : path.slice(1);
  const type = TYPES[extname(name)];
  if (!type || !/^[\w.-]+$/.test(name) || name.startsWith(".")) return res.writeHead(404).end();
  try {
    const body = await readFile(join(SRC, name));
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Pi CI → http://localhost:${PORT}`));
