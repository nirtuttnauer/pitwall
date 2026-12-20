// @ts-check
// What Pitwall knows, in Prometheus' text format, for the monitoring a team already runs:
// Prometheus or VictoriaMetrics scrape it, Grafana graphs it, Alertmanager alerts on it, and
// the OpenTelemetry Collector's prometheus receiver turns it into OTLP. Served at /metrics.
//
// Gauges come from the poller's state right now. Counters and histograms come from the stored
// history of finished jobs: the server only appends to it while it runs (it drops jobs older
// than 90 days at startup), so they only grow, and a restart reads as a counter reset.

import { mainFailing } from "./display.js";
import { buildModel } from "./model.js";
import { piLimited, ratio } from "./vitals.js";

export const CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";

/** Bucket bounds in seconds: a 10-second lint up to a two-hour build. */
export const DURATION_BUCKETS = [10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
/** Waits for a runner: seconds when runners are free, an hour when nothing drains the queue. */
export const WAIT_BUCKETS = [5, 15, 30, 60, 120, 300, 600, 1800, 3600];

/**
 * A label set and its value.
 * @typedef {Record<string, string | number>} Labels
 * One sample: its labels, value, and the suffix of the metric name ("_bucket", ...).
 * @typedef {[Labels, number] | [Labels, number, string]} Sample
 */

/** A label value, escaped as the text format wants: backslash, double quote and newline. @param {unknown} v @returns {string} */
const esc = (v) => String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
/** @param {Labels} l @returns {string} */
const labels = (l) => {
  const parts = Object.entries(l).map(([k, v]) => `${k}="${esc(v)}"`);
  return parts.length ? `{${parts.join(",")}}` : "";
};
/** @param {number} x @returns {string} */
const num = (x) => (x === Infinity ? "+Inf" : String(x));

/**
 * A collector for metric families, in order.
 * @typedef {Object} Family
 * @property {(name: string, type: string, help: string, samples: Sample[]) => void} add
 * @property {() => string} text
 */

/**
 * Collects metric families in order; each family's HELP and TYPE come once, before its samples.
 * @returns {Family}
 */
function family() {
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  return {
    add(name, type, help, samples) {
      if (!seen.has(name)) {
        seen.add(name);
        out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
      }
      for (const [l, v, suffix = ""] of samples) {
        if (!Number.isFinite(v)) continue; // a missing reading is left out, never written as 0
        out.push(`${name}${suffix}${labels(l)} ${num(v)}`);
      }
    },
    text: () => `${out.join("\n")}\n`,
  };
}

/**
 * One histogram's samples from a list of values in seconds, with the bucket bounds given.
 * @param {number[]} values
 * @param {number[]} bounds
 * @param {Labels} l
 * @returns {Sample[]}
 */
function histogram(values, bounds, l) {
  const counts = new Array(bounds.length).fill(0);
  let sum = 0;
  for (const v of values) {
    sum += v;
    for (let i = 0; i < bounds.length; i++) {
      if (v <= bounds[i]) counts[i]++;
    }
  }
  /** @type {Sample[]} */
  const samples = [];
  for (let i = 0; i < bounds.length; i++) samples.push([{ ...l, le: num(bounds[i]) }, counts[i], "_bucket"]);
  samples.push([{ ...l, le: "+Inf" }, values.length, "_bucket"]);
  samples.push([l, sum, "_sum"]);
  samples.push([l, values.length, "_count"]);
  return samples;
}

/**
 * The whole page. state: the poller's state (or the demo's); history: stored finished jobs
 * (see historyRecord in poller.js); version: Pitwall's version, for pitwall_info.
 * @param {any} state
 * @param {number} now
 * @param {any[]} [history]
 * @param {{ version?: string }} [opts]
 * @returns {string}
 */
export function prometheusText(state, now, history = [], { version = "" } = {}) {
  const f = family();
  const model = buildModel(state, now, 3600e3, history);
  // Two targets can share a display name. The label must still be unique, or Prometheus
  // rejects the whole scrape as duplicate samples.
  const names = new Map();
  for (const T of /** @type {any[]} */ (model.targets)) {
    const n = T.name || T.id;
    names.set(n, (names.get(n) ?? 0) + 1);
  }
  /** @param {any} T @returns {string} */
  const targetName = (T) => {
    const n = T.name || T.id;
    return names.get(n) > 1 ? `${n} (${T.id})` : n;
  };

  f.add("pitwall_info", "gauge", "Pitwall itself. Always 1; the version is a label.", [[{ version }, 1]]);

  // ---- Is everything answering
  const checked = /** @type {any[]} */ (model.targets).filter((T) => T.checkedAt);
  f.add(
    "pitwall_target_up",
    "gauge",
    "1 when the target's cluster answered its last snapshot, 0 when it didn't.",
    checked.map((T) => [{ target: targetName(T) }, T.ok ? 1 : 0]),
  );
  f.add(
    "pitwall_github_up",
    "gauge",
    "1 when GitHub answered the last poll, 0 when it didn't.",
    state.github?.checkedAt ? [[{}, state.github.ok ? 1 : 0]] : [],
  );
  f.add(
    "pitwall_github_rate_limit_remaining",
    "gauge",
    "GitHub API requests left in this hour, as GitHub last reported.",
    [[{}, state.github?.rateRemaining ?? NaN]],
  );

  // ---- Bays and the queue, per target
  f.add(
    "pitwall_bays",
    "gauge",
    "Runner bays the target's nodes offer.",
    model.targets.map((T) => [
      { target: targetName(T) },
      /** @type {any[]} */ (T.nodes).reduce((n, x) => n + x.bays.length, 0),
    ]),
  );
  f.add(
    "pitwall_bays_busy",
    "gauge",
    "Bays taken by a job, or by a runner pod that hasn't picked one up yet.",
    model.targets.map((T) => [
      { target: targetName(T) },
      /** @type {any[]} */ (T.nodes).reduce(
        (n, x) => n + /** @type {any[]} */ (x.bays).filter((b) => !b.idle).length,
        0,
      ),
    ]),
  );
  f.add(
    "pitwall_runners_stuck",
    "gauge",
    "Runners up for a while with no job while jobs wait: GitHub isn't handing them work.",
    model.targets.map((T) => [{ target: targetName(T) }, T.stuck?.runners ?? 0]),
  );
  f.add(
    "pitwall_queue_jobs",
    "gauge",
    "Jobs waiting for a runner on the target.",
    model.targets.map((T) => [{ target: targetName(T) }, T.queue.length]),
  );
  f.add(
    "pitwall_queue_oldest_wait_seconds",
    "gauge",
    "How long the oldest waiting job has waited; 0 when nothing waits.",
    model.targets.map((T) => [
      { target: targetName(T) },
      T.queue.length ? Math.max(0, Math.round((now - Math.min(...T.queue.map((q) => q.since))) / 1000)) : 0,
    ]),
  );

  // ---- Per repo, right now
  const repos = [
    ...new Set([
      .../** @type {any[]} */ (state.repos ?? []).map((r) => `${r.owner}/${r.name}`),
      ...Object.keys(state.jobs ?? {}),
    ]),
  ].sort();
  /** @param {string} full @returns {any[]} */
  const jobsOf = (full) => state.jobs?.[full] ?? [];
  /** @param {any} j */
  const isQueued = (j) => ["queued", "waiting", "pending", "requested"].includes(j.status);
  f.add(
    "pitwall_jobs_running",
    "gauge",
    "The repo's jobs running now.",
    repos.map((r) => [{ repo: r }, jobsOf(r).filter((j) => j.status === "in_progress").length]),
  );
  f.add(
    "pitwall_jobs_queued",
    "gauge",
    "The repo's jobs waiting for a runner now.",
    repos.map((r) => [{ repo: r }, jobsOf(r).filter(isQueued).length]),
  );
  f.add(
    "pitwall_main_failing",
    "gauge",
    "1 when the latest finished run on main (or master) has a failed job.",
    repos.map((r) => [{ repo: r }, mainFailing(jobsOf(r)) ? 1 : 0]),
  );

  // ---- The hosts' vitals, per node that reports them
  const hosts = /** @type {any[]} */ (model.targets)
    .filter((T) => T.ok || !T.checkedAt) // a target that is down keeps stale readings: leave them out
    .flatMap((T) =>
      /** @type {any[]} */ (T.nodes)
        .filter((n) => n.vitals)
        .map((n) => ({ l: { target: targetName(T), node: n.name }, v: n.vitals })),
    );
  f.add(
    "pitwall_host_temperature_celsius",
    "gauge",
    "The host's CPU temperature.",
    hosts.map(({ l, v }) => [l, Number.isFinite(v.tempMilliC) ? v.tempMilliC / 1000 : NaN]),
  );
  f.add(
    "pitwall_host_load_per_core",
    "gauge",
    "The host's 1-minute load average divided by its cores.",
    hosts.map(({ l, v }) => [l, Number.isFinite(v.load) && v.cpus > 0 ? v.load / v.cpus : NaN]),
  );
  f.add(
    "pitwall_host_memory_used_ratio",
    "gauge",
    "The share of the host's memory in use, 0 to 1.",
    hosts.map(({ l, v }) => [l, v.memTotal > 0 ? 1 - v.memAvailable / v.memTotal : NaN]),
  );
  f.add(
    "pitwall_host_disk_used_ratio",
    "gauge",
    "The share of the host's root disk in use, 0 to 1.",
    hosts.map(({ l, v }) => [l, ratio(v.disk)]),
  );
  f.add(
    "pitwall_host_throttled",
    "gauge",
    "1 when a Raspberry Pi is under-voltage, capped, throttled or at its soft temperature limit now.",
    hosts.map(({ l, v }) => {
      const limited = piLimited(v.throttled);
      return [l, limited === null ? NaN : limited ? 1 : 0];
    }),
  );

  // ---- Finished jobs, from the stored history
  const byRepo = new Map();
  for (const r of history) (byRepo.get(r.repo) ?? byRepo.set(r.repo, []).get(r.repo)).push(r);
  const sortedByRepo = [...byRepo].sort(([a], [b]) => a.localeCompare(b));
  /** @type {Sample[]} */
  const finished = [];
  for (const [repo, rs] of sortedByRepo) {
    const counts = new Map();
    for (const r of rs) counts.set(r.result ?? "unknown", (counts.get(r.result ?? "unknown") ?? 0) + 1);
    for (const [result, n] of [...counts].sort(([a], [b]) => a.localeCompare(b))) finished.push([{ repo, result }, n]);
  }
  f.add(
    "pitwall_jobs_finished_total",
    "counter",
    "Finished jobs, by repo and result (success, failure, cancelled, timed_out, skipped).",
    finished,
  );
  /** @param {any} r */
  const ran = (r) =>
    r.started && r.completed > r.started && (r.result === "success" || r.result === "failure")
      ? (r.completed - r.started) / 1000
      : NaN;
  /** @param {any} r */
  const waited = (r) => (r.started && r.created && r.started >= r.created ? (r.started - r.created) / 1000 : NaN);
  const durations = [];
  const waits = [];
  for (const [repo, rs] of sortedByRepo) {
    durations.push(...histogram(rs.map(ran).filter(Number.isFinite), DURATION_BUCKETS, { repo }));
    waits.push(...histogram(rs.map(waited).filter(Number.isFinite), WAIT_BUCKETS, { repo }));
  }
  f.add("pitwall_job_duration_seconds", "histogram", "How long passed and failed jobs ran, by repo.", durations);
  f.add("pitwall_job_wait_seconds", "histogram", "How long finished jobs waited for a runner, by repo.", waits);

  return f.text();
}
