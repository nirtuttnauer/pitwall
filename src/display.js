// @ts-check
// A compact summary for small desk devices: an e-ink panel, an LED strip, a smart lamp.
// Served at /api/display (JSON, or ?format=text for plain lines). Every number is a whole
// number and every list is short, so an ESP32 or a Pi Zero can parse it with little memory.

import { createHash } from "node:crypto";
import { groupChanges } from "./changes.js";
import { buildModel } from "./model.js";
import { piLimited, ratio } from "./vitals.js";

const DISPLAY_VERSION = 1;

/** What a display can ask for: the fleet summary, a wall for a big screen, or pull requests. */
/** @typedef {"fleet" | "wall" | "prs"} Layout */
/** @type {readonly Layout[]} */
export const LAYOUTS = ["fleet", "wall", "prs"];
/** A wall lists more running and queued jobs by default than a small panel does. */
const WALL_MAX = 12;
/** How many changes the prs layout lists. */
const PRS_CAP = 6;

/** @param {string} layout @returns {layout is Layout} */
const isLayout = (layout) => LAYOUTS.includes(/** @type {Layout} */ (layout));
/** "fleet, wall or prs", for an error a person reads. */
const layoutList = `${LAYOUTS.slice(0, -1).join(", ")} or ${LAYOUTS[LAYOUTS.length - 1]}`;

/**
 * One host line on the display.
 * @typedef {{ name: string, ok: boolean, error?: string, tempC?: number | null, load?: number | null, memPct?: number | null, diskPct?: number | null, throttled?: boolean | null }} HostLine
 */

/**
 * One target on the wall layout: the whole fleet at a glance.
 * @typedef {Object} WallTarget
 * @property {string} name
 * @property {boolean} ok
 * @property {string | null} error
 * @property {number} busy
 * @property {number} total
 * @property {number} queued
 * @property {number} stuck
 * @property {number | null} oldestWaitS
 */

/**
 * One change on the prs layout: a pull request, or a branch pushed to without one, with its
 * latest run.
 * @typedef {Object} PrLine
 * @property {string} key
 * @property {string} repo
 * @property {string} title
 * @property {string} kind
 * @property {number} jobs
 * @property {number} running
 * @property {number} queued
 * @property {number} failed
 * @property {number} at
 */

/**
 * The summary a desk display reads (JSON), and what displayText draws.
 * @typedef {Object} DisplaySummary
 * @property {number} v
 * @property {Layout} layout
 * @property {number} at
 * @property {string} lamp
 * @property {string} why
 * @property {{ busy: number, total: number, stuck: number }} bays
 * @property {{ count: number, oldestS: number | null }} queue
 * @property {{ repo: string, job: string, branch: string | null, elapsedS: number | null, leftS: number | null }[]} running
 * @property {{ repo: string, job: string, branch: string | null, waitS: number | null, startsS: number | null }[]} queued
 * @property {string[]} broken
 * @property {{ repo: string, job: string, result: string, agoS: number | null } | null} last
 * @property {HostLine[]} hosts
 * @property {WallTarget[]} [targets] the wall layout: one line per target
 * @property {PrLine[]} [prs] the prs layout: the active repos' changes, newest first
 * @property {string} [sig]
 */

/** Amber when the oldest queued job has waited this long. */
const LONG_WAIT_MS = 10 * 60e3;
/** Amber when a host is at least this hot (°C), or its disk at least this full. */
export const HOT_C = 75;
const FULL_DISK = 0.9;
/** The branches whose latest run decides if a repo is broken. */
const MAIN = new Set(["main", "master"]);

/** @param {unknown} s @returns {number} */
const t = (s) => (s ? Date.parse(String(s)) : NaN);
/** @param {number} ms @returns {number | null} */
const secs = (ms) => (Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : null);
/** @param {number} x @returns {number | null} */
const pct = (x) => (Number.isFinite(x) ? Math.round(x * 100) : null);

/** Whether a repo's latest finished run on main (or master) has a failed job. metrics.js uses it too. @param {any[]} js @returns {boolean} */
export function mainFailing(js) {
  const onMain = js.filter((j) => MAIN.has(j.branch ?? "") && j.status === "completed");
  if (!onMain.length) return false;
  const latest = onMain.reduce((a, b) => (t(b.createdAt) > t(a.createdAt) ? b : a));
  const run = onMain.filter((j) => j.runId === latest.runId);
  return run.some((j) => j.conclusion === "failure" || j.conclusion === "timed_out");
}

/** Repos whose latest run on main (or master) has a failed job, by short name. @param {Record<string, any[]>} jobs @returns {string[]} */
function brokenRepos(jobs) {
  const broken = [];
  for (const [full, js] of Object.entries(jobs)) if (mainFailing(js)) broken.push(full.split("/").at(-1) ?? full);
  return broken.sort();
}

/** One entry per node that reports vitals, plus one for each target that is down. @param {any} model @returns {HostLine[]} */
function hosts(model) {
  const out = [];
  for (const T of /** @type {any[]} */ (model.targets)) {
    // A target that is down keeps its last snapshot; its old readings would only mislead.
    if (!T.ok && T.checkedAt) {
      out.push({ name: T.name, ok: false, error: T.error ?? "unreachable" });
      continue;
    }
    const nodes = /** @type {any[]} */ (T.nodes).filter((n) => n.vitals);
    for (const n of nodes) {
      const v = n.vitals;
      out.push({
        name: n.name,
        ok: true,
        tempC: Number.isFinite(v.tempMilliC) ? Math.round(Number(v.tempMilliC) / 1000) : null,
        load: Number.isFinite(v.load) && Number(v.cpus) > 0 ? pct(Number(v.load) / Number(v.cpus)) : null, // % of all cores
        memPct: Number(v.memTotal) > 0 ? pct(1 - Number(v.memAvailable) / Number(v.memTotal)) : null,
        diskPct: pct(ratio(v.disk)),
        throttled: piLimited(v.throttled),
      });
    }
  }
  return out;
}

/**
 * The summary. state: the poller's state (or the demo's); history: stored finished jobs,
 * which sharpen the time-left estimates. max: how many running and queued jobs to list.
 * layout: "fleet" (the default summary), "wall" (every target, for a big screen) or "prs"
 * (the active repos' changes). An unknown layout throws, and the server answers 400.
 * @param {any} state
 * @param {number} now
 * @param {any[]} [history]
 * @param {{ max?: number, layout?: string }} [opts]
 * @returns {DisplaySummary}
 */
export function displaySummary(state, now, history = [], { max, layout = "fleet" } = {}) {
  if (!isLayout(layout)) throw new Error(`Unknown layout "${layout}": use ${layoutList}.`);
  const limit = max ?? (layout === "wall" ? WALL_MAX : 4);
  const model = buildModel(state, now, 3600e3, history);
  const bays = model.targets.flatMap((T) => /** @type {any[]} */ (T.nodes).flatMap((n) => n.bays));
  const queue = model.targets.flatMap((T) => T.queue).sort((a, b) => a.since - b.since);
  const stuck = bays.filter((b) => b.stuck).length;

  const running = bays
    .filter((b) => b.job)
    .sort((a, b) => a.since - b.since)
    .slice(0, limit)
    .map((b) => ({
      repo: b.job.repo,
      job: b.job.name,
      branch: b.job.branch ?? null,
      elapsedS: secs(now - b.since),
      leftS: Number.isFinite(b.expected) ? secs(b.since + b.expected - now) : null,
    }));
  const queued = queue.slice(0, limit).map((q) => ({
    repo: q.job.repo,
    job: q.job.name,
    branch: q.job.branch ?? null,
    waitS: secs(now - q.since),
    startsS: q.stalled ? null : secs(q.startsAt - now),
  }));

  const machines = hosts(model);
  const broken = brokenRepos(state.jobs);
  const down = model.targets
    .filter((T) => !T.ok && /** @type {any} */ (T).checkedAt)
    .map((T) => /** @type {any} */ (T).name);
  const githubDown = state.github?.checkedAt && state.github.ok === false;
  const oldestWait = queue.length ? now - queue[0].since : 0;
  const hot = machines.filter(
    (h) => h.ok && ((h.tempC ?? -Infinity) >= HOT_C || h.throttled || (h.diskPct ?? -Infinity) >= FULL_DISK * 100),
  );

  // The lamp: one colour for a device that can show only that. The reason goes with it.
  let lamp = "green";
  let why = queue.length || running.length ? "Running" : "All clear";
  if (model.loading) [lamp, why] = ["off", "Starting up"];
  else if (down.length) [lamp, why] = ["red", `${down[0]} is down`];
  else if (githubDown) [lamp, why] = ["red", "GitHub unreachable"];
  else if (broken.length) [lamp, why] = ["red", `${broken[0]} main failing`];
  else if (stuck) [lamp, why] = ["amber", `${stuck} runner${stuck > 1 ? "s" : ""} stuck`];
  else if (oldestWait >= LONG_WAIT_MS) [lamp, why] = ["amber", `Queue waiting ${Math.round(oldestWait / 60e3)}m`];
  else if (hot.length)
    [lamp, why] = ["amber", `${hot[0].name} ${(hot[0].tempC ?? -Infinity) >= HOT_C ? "hot" : "needs a look"}`];

  const last = model.lastFinished;
  /** @type {DisplaySummary} */
  const summary = {
    v: DISPLAY_VERSION,
    layout,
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
  // The wall layout: every target in one line, so a big screen shows the whole fleet at a glance.
  if (layout === "wall") {
    summary.targets = model.targets.map((T) => {
      const oldest = T.queue.length ? Math.min(...T.queue.map((q) => q.since)) : null;
      const target = /** @type {any} */ (T);
      return {
        name: target.name,
        ok: Boolean(T.ok),
        error: target.error ?? null,
        busy: T.runningCount,
        total: T.slots,
        queued: T.queue.length,
        stuck: T.stuck ? T.stuck.runners : 0,
        oldestWaitS: oldest === null ? null : secs(now - oldest),
      };
    });
  }
  // The prs layout: the active repos' changes (a pull request, or a branch), newest first.
  if (layout === "prs") {
    summary.prs = groupChanges(model.activeRepos.flatMap((r) => r.jobs))
      .slice(0, PRS_CAP)
      .map((c) => {
        const run = c.runs[0];
        return {
          key: c.key,
          repo: c.repo,
          title: run.title,
          kind: run.kind,
          jobs: run.jobs.length,
          running: run.jobs.filter((j) => j.kind === "running").length,
          queued: run.jobs.filter((j) => j.kind === "queued").length,
          failed: run.jobs.filter((j) => j.kind === "failure").length,
          at: run.at,
        };
      });
  }
  // Changes only when something worth redrawing changes, not every second: an e-ink panel
  // can skip a refresh when it matches the last one.
  const stable = /** @type {unknown[]} */ ([
    lamp,
    why,
    summary.bays,
    summary.queue.count,
    running,
    queued,
    broken,
    last?.id,
  ]);
  if (summary.targets) stable.push(summary.targets);
  if (summary.prs) stable.push(summary.prs);
  const sig = stable
    .map((x) =>
      JSON.stringify(x, (k, val) =>
        k === "elapsedS" || k === "leftS" || k === "waitS" || k === "startsS" ? undefined : val,
      ),
    )
    .join("|");
  summary.sig = createHash("sha1").update(sig).digest("hex").slice(0, 8);
  return summary;
}

/** @param {unknown} s @param {number} n @returns {string} */
const short = (s, n) => {
  const a = String(s).replace(/[^\x20-\x7e]/g, ""); // plain ASCII: what a character LCD can draw
  return a.length > n ? `${a.slice(0, n - 1)}~` : a;
};
/** @param {number | null | undefined} s @returns {string} */
const mmss = (s) =>
  s == null
    ? ""
    : s >= 3600
      ? `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`
      : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/**
 * The same summary as plain ASCII lines for a character display, at most `width` wide
 * (20 fits a 20x4 LCD). The first line is always the lamp and the bays.
 * @param {DisplaySummary} s
 * @param {number} [width]
 * @returns {string}
 */
export function displayText(s, width = 20) {
  /** @param {string} line @returns {string} */
  const fit = (line) => short(line, width);
  const lines = [fit(`${s.lamp.toUpperCase()} ${s.bays.busy}/${s.bays.total} Q${s.queue.count}`), fit(s.why)];
  // Running jobs keep their clock on the right, so a long name is what gets cut.
  /** @param {string} left @param {string} time @returns {string} */
  const withTime = (left, time) =>
    time ? `${short(left, width - time.length - 1).padEnd(width - time.length - 1)} ${time}` : fit(left);
  for (const r of s.running) lines.push(withTime(`> ${r.repo} ${r.job}`, mmss(r.elapsedS)));
  for (const q of s.queued) lines.push(fit(`+ ${q.repo} ${q.job}`));
  for (const h of s.hosts) lines.push(fit(h.ok ? `${h.name} ${h.tempC ?? "?"}C ${h.load ?? "?"}%` : `${h.name} DOWN`));
  // The wall's targets and the prs layout's changes go below the fleet lines: a small panel
  // still shows the first lines it always did.
  for (const t of s.targets ?? [])
    lines.push(
      fit(`= ${t.name} ${t.ok ? `${t.busy}/${t.total} Q${t.queued}` : "DOWN"}${t.stuck ? ` S${t.stuck}` : ""}`),
    );
  for (const p of s.prs ?? []) {
    const name = p.key.slice(p.key.indexOf("#") + 1).replace(/^branch:/, "");
    const mark =
      p.kind === "running"
        ? ">"
        : p.kind === "queued"
          ? "+"
          : p.kind === "failure"
            ? "!"
            : p.kind === "success"
              ? "ok"
              : "-";
    lines.push(fit(`# ${p.repo} ${name} ${mark}${p.jobs}`));
  }
  return `${lines.join("\n")}\n`;
}
