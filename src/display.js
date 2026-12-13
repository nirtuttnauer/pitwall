// A compact summary for small desk devices: an e-ink panel, an LED strip, a smart lamp.
// Served at /api/display (JSON, or ?format=text for plain lines). Every number is a whole
// number and every list is short, so an ESP32 or a Pi Zero can parse it with little memory.

import { createHash } from "node:crypto";
import { buildModel } from "./model.js";

export const DISPLAY_VERSION = 1;

/** Amber when the oldest queued job has waited this long. */
export const LONG_WAIT_MS = 10 * 60e3;
/** Amber when a host is at least this hot (°C), or its disk at least this full. */
export const HOT_C = 75;
export const FULL_DISK = 0.9;
/** The branches whose latest run decides if a repo is broken. */
const MAIN = new Set(["main", "master"]);

const t = (s) => (s ? Date.parse(s) : NaN);
const secs = (ms) => (Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : null);
const pct = (x) => (Number.isFinite(x) ? Math.round(x * 100) : null);
const pair = (x) => Array.isArray(x) && x.length === 2 && x.every(Number.isFinite) && x[0] > 0;

/** Whether a repo's latest finished run on main (or master) has a failed job. metrics.js uses it too. */
export function mainFailing(js) {
  const onMain = js.filter((j) => MAIN.has(j.branch) && j.status === "completed");
  if (!onMain.length) return false;
  const latest = onMain.reduce((a, b) => (t(b.createdAt) > t(a.createdAt) ? b : a));
  const run = onMain.filter((j) => j.runId === latest.runId);
  return run.some((j) => j.conclusion === "failure" || j.conclusion === "timed_out");
}

/** Repos whose latest run on main (or master) has a failed job, by short name. */
function brokenRepos(jobs) {
  const broken = [];
  for (const [full, js] of Object.entries(jobs)) if (mainFailing(js)) broken.push(full.split("/")[1]);
  return broken.sort();
}

/** One entry per node that reports vitals, plus one for each target that is down. */
function hosts(model) {
  const out = [];
  for (const T of model.targets) {
    // A target that is down keeps its last snapshot; its old readings would only mislead.
    if (!T.ok && T.checkedAt) {
      out.push({ name: T.name, ok: false, error: T.error ?? "unreachable" });
      continue;
    }
    const nodes = T.nodes.filter((n) => n.vitals);
    for (const n of nodes) {
      const v = n.vitals;
      const flags = typeof v.throttled === "string" ? parseInt(v.throttled, 16) : NaN;
      out.push({
        name: n.name,
        ok: true,
        tempC: Number.isFinite(v.tempMilliC) ? Math.round(v.tempMilliC / 1000) : null,
        load: Number.isFinite(v.load) && v.cpus > 0 ? pct(v.load / v.cpus) : null, // % of all cores
        memPct: v.memTotal > 0 ? pct(1 - v.memAvailable / v.memTotal) : null,
        diskPct: pair(v.disk) ? pct(v.disk[1] / v.disk[0]) : null,
        throttled: Number.isFinite(flags) ? (flags & 0xf) !== 0 : null,
      });
    }
  }
  return out;
}

/**
 * The summary. state: the poller's state (or the demo's); history: stored finished jobs,
 * which sharpen the time-left estimates. max: how many running and queued jobs to list.
 */
export function displaySummary(state, now, history = [], { max = 4 } = {}) {
  const model = buildModel(state, now, 3600e3, history);
  const bays = model.targets.flatMap((T) => T.nodes.flatMap((n) => n.bays));
  const queue = model.targets.flatMap((T) => T.queue).sort((a, b) => a.since - b.since);
  const stuck = bays.filter((b) => b.stuck).length;

  const running = bays
    .filter((b) => b.job)
    .sort((a, b) => a.since - b.since)
    .slice(0, max)
    .map((b) => ({
      repo: b.job.repo,
      job: b.job.name,
      branch: b.job.branch ?? null,
      elapsedS: secs(now - b.since),
      leftS: Number.isFinite(b.expected) ? secs(b.since + b.expected - now) : null,
    }));
  const queued = queue.slice(0, max).map((q) => ({
    repo: q.job.repo,
    job: q.job.name,
    branch: q.job.branch ?? null,
    waitS: secs(now - q.since),
    startsS: q.stalled ? null : secs(q.startsAt - now),
  }));

  const machines = hosts(model);
  const broken = brokenRepos(state.jobs);
  const down = model.targets.filter((T) => !T.ok && T.checkedAt).map((T) => T.name);
  const githubDown = state.github?.checkedAt && state.github.ok === false;
  const oldestWait = queue.length ? now - queue[0].since : 0;
  const hot = machines.filter((h) => h.ok && (h.tempC >= HOT_C || h.throttled || h.diskPct >= FULL_DISK * 100));

  // The lamp: one colour for a device that can show only that. The reason goes with it.
  let lamp = "green";
  let why = queue.length || running.length ? "Running" : "All clear";
  if (model.loading) [lamp, why] = ["off", "Starting up"];
  else if (down.length) [lamp, why] = ["red", `${down[0]} is down`];
  else if (githubDown) [lamp, why] = ["red", "GitHub unreachable"];
  else if (broken.length) [lamp, why] = ["red", `${broken[0]} main failing`];
  else if (stuck) [lamp, why] = ["amber", `${stuck} runner${stuck > 1 ? "s" : ""} stuck`];
  else if (oldestWait >= LONG_WAIT_MS) [lamp, why] = ["amber", `Queue waiting ${Math.round(oldestWait / 60e3)}m`];
  else if (hot.length) [lamp, why] = ["amber", `${hot[0].name} ${hot[0].tempC >= HOT_C ? "hot" : "needs a look"}`];

  const last = model.lastFinished;
  const summary = {
    v: DISPLAY_VERSION,
    at: now,
    lamp,
    why,
    bays: { busy: bays.filter((b) => !b.idle).length, total: bays.length, stuck },
    queue: { count: queue.length, oldestS: queue.length ? secs(oldestWait) : null },
    running,
    queued,
    broken,
    last: last
      ? {
          repo: last.repo,
          job: last.name,
          result: last.kind === "success" ? "pass" : "fail",
          agoS: secs(now - t(last.completedAt)),
        }
      : null,
    hosts: machines,
  };
  // Changes only when something worth redrawing changes, not every second: an e-ink panel
  // can skip a refresh when it matches the last one.
  const stable = [lamp, why, summary.bays, summary.queue.count, running, queued, broken, last?.id]
    .map((x) =>
      JSON.stringify(x, (k, val) =>
        k === "elapsedS" || k === "leftS" || k === "waitS" || k === "startsS" ? undefined : val,
      ),
    )
    .join("|");
  summary.sig = createHash("sha1").update(stable).digest("hex").slice(0, 8);
  return summary;
}

const short = (s, n) => {
  const a = String(s).replace(/[^\x20-\x7e]/g, ""); // plain ASCII: what a character LCD can draw
  return a.length > n ? `${a.slice(0, n - 1)}~` : a;
};
const mmss = (s) =>
  s == null
    ? ""
    : s >= 3600
      ? `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`
      : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/**
 * The same summary as plain ASCII lines for a character display, at most `width` wide
 * (20 fits a 20x4 LCD). The first line is always the lamp and the bays.
 */
export function displayText(s, width = 20) {
  const fit = (line) => short(line, width);
  const lines = [fit(`${s.lamp.toUpperCase()} ${s.bays.busy}/${s.bays.total} Q${s.queue.count}`), fit(s.why)];
  // Running jobs keep their clock on the right, so a long name is what gets cut.
  const withTime = (left, time) =>
    time ? `${short(left, width - time.length - 1).padEnd(width - time.length - 1)} ${time}` : fit(left);
  for (const r of s.running) lines.push(withTime(`> ${r.repo} ${r.job}`, mmss(r.elapsedS)));
  for (const q of s.queued) lines.push(fit(`+ ${q.repo} ${q.job}`));
  for (const h of s.hosts) lines.push(fit(h.ok ? `${h.name} ${h.tempC ?? "?"}C ${h.load ?? "?"}%` : `${h.name} DOWN`));
  return `${lines.join("\n")}\n`;
}
