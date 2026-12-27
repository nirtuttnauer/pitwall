// @ts-check
// The cluster host's health over time: one sample a minute per target, one JSON object per
// line, kept for 30 days. It answers "was the Pi in trouble when this job failed?".

import { pair, piPower, ratio } from "./vitals.js";

export const KEEP_MS = 30 * 864e5;
export const EVERY_MS = 60_000;

/**
 * A target's vitals, as pi-snapshot.sh reports them (the fields health reads).
 * @typedef {Object} Vitals
 * @property {number} [load]
 * @property {number} [cpus]
 * @property {number} [memTotal]
 * @property {number} [memAvailable]
 * @property {number} [tempMilliC]
 * @property {string} [throttled]
 * @property {number} [k3sRestarts]
 * @property {number} [freqKHz]
 * @property {number[]} [disk]
 * @property {number[]} [swap]
 * @property {number[]} [net]
 * @property {number[]} [diskIo]
 * @property {number[]} [cpuStat]
 */

/**
 * The target health reads: its id, its last vitals, and its runner pods.
 * @typedef {Object} Target
 * @property {string} id
 * @property {Vitals | null} [vitals]
 * @property {{ phase: string, usage?: { cpuM?: number, mem?: number } | null }[]} [pods]
 */

/**
 * One stored health sample: a time, the target, and whatever readings were known.
 * @typedef {Object} HealthEntry
 * @property {number} t
 * @property {string} target
 * @property {number} [load]
 * @property {number} [mem]
 * @property {number} [temp]
 * @property {boolean} [under]
 * @property {boolean} [capped]
 * @property {boolean} [throttled]
 * @property {boolean} [soft]
 * @property {number} [restarts]
 * @property {number} [cpu]
 * @property {number} [freq]
 * @property {number} [disk]
 * @property {number} [swap]
 * @property {number} [rx]
 * @property {number} [tx]
 * @property {number} [rd]
 * @property {number} [wr]
 * @property {number} [runners]
 * @property {number} [runnerCpu]
 * @property {number} [runnerMem]
 */

/**
 * A sample from a target's vitals (see pi-snapshot.sh):
 * { t, target, load (per core), mem (fraction in use), temp (°C), under (under-voltage now),
 *   restarts (the service manager's restart count for k3s),
 *   cpu (fraction busy since the last sample), freq (MHz), disk (fraction of / used),
 *   swap (fraction used), rx/tx (network bytes a second), rd/wr (disk bytes a second),
 *   capped/throttled/soft (the Pi's frequency capped, throttled, or at its soft temperature
 *   limit now), runners (runner pods running), runnerCpu (their millicores), runnerMem (bytes) }.
 * Rates need the previous sample's counters: prev is { t, vitals } from then, or null.
 * Missing readings are left out.
 * @param {Target} target
 * @param {number} at
 * @param {{ t: number, vitals?: Vitals } | null} [prev]
 * @returns {HealthEntry | null}
 */
export function healthSample(target, at, prev = null) {
  const v = target.vitals;
  if (!v) return null;
  /** @param {unknown} x @returns {number | undefined} */
  const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
  // Missing readings arrive as null, which arithmetic would quietly turn into 0.
  /** @param {unknown} x @returns {x is number} */
  const has = (x) => typeof x === "number" && Number.isFinite(x);
  /** @param {number} x */
  const r2 = (x) => Math.round(x * 100) / 100;
  /** @param {unknown} x */
  const frac = (x) => {
    const r = ratio(x);
    return Number.isFinite(r) ? r2(r) : undefined;
  };
  // A counter's rate since the last sample; nothing when it went backwards (the host rebooted).
  const secs = prev ? (at - prev.t) / 1000 : 0;
  /**
   * @param {"net" | "diskIo"} key
   * @param {number} i
   * @returns {number | undefined}
   */
  const rate = (key, i) => {
    const a = pair(prev?.vitals?.[key]),
      b = pair(v[key]);
    if (!a || !b || secs <= 0 || b[i] < a[i]) return undefined;
    return Math.round((b[i] - a[i]) / secs);
  };
  const a = pair(prev?.vitals?.cpuStat),
    b = pair(v.cpuStat);
  const cpu = a && b && b[1] > a[1] && b[0] >= a[0] ? r2(Math.min(1, (b[0] - a[0]) / (b[1] - a[1]))) : undefined;
  const running = (target.pods ?? []).filter((p) => p.phase === "Running");
  const used = running.filter((p) => p.usage);
  /** @type {HealthEntry} */
  const sample = {
    t: at,
    target: target.id,
    load: num(r2(Number(v.load) / Number(v.cpus))),
    mem: num(r2(1 - Number(v.memAvailable) / Number(v.memTotal))),
    temp: has(v.tempMilliC) ? Math.round(v.tempMilliC / 100) / 10 : undefined,
    ...(() => {
      const p = piPower(v.throttled);
      return p ? { under: p.under, capped: p.capped, throttled: p.throttled, soft: p.soft } : {};
    })(),
    restarts: num(v.k3sRestarts),
    cpu,
    freq: has(v.freqKHz) ? Math.round(v.freqKHz / 1000) : undefined,
    disk: frac(v.disk),
    swap: frac(v.swap),
    rx: rate("net", 0),
    tx: rate("net", 1),
    rd: rate("diskIo", 0),
    wr: rate("diskIo", 1),
    ...(target.pods
      ? {
          runners: running.length,
          runnerCpu: Math.round(used.reduce((s, p) => s + (p.usage?.cpuM || 0), 0)),
          runnerMem: Math.round(used.reduce((s, p) => s + (p.usage?.mem || 0), 0)),
        }
      : {}),
  };
  return /** @type {HealthEntry} */ (Object.fromEntries(Object.entries(sample).filter(([, x]) => x !== undefined)));
}

/**
 * Samples from `since` on: what the machine page asks for, so it never fetches all 30 days twice.
 * @param {HealthEntry[]} samples
 * @param {number} [since]
 * @returns {HealthEntry[]}
 */
export const healthSince = (samples, since) => {
  if (typeof since !== "number" || !Number.isFinite(since) || since <= 0) return samples;
  return samples.filter((s) => s.t > since);
};

/**
 * @param {unknown} text
 * @returns {HealthEntry[]}
 */
export function parseHealth(text) {
  /** @type {HealthEntry[]} */
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      const s = JSON.parse(line);
      if (s && Number.isFinite(s.t) && typeof s.target === "string") out.push(s);
    } catch {}
  }
  return out;
}

/**
 * @param {HealthEntry[]} samples
 * @returns {string[]}
 */
export const healthLines = (samples) => samples.map((s) => JSON.stringify(s));
/**
 * @param {HealthEntry[]} samples
 * @param {number} now
 * @returns {HealthEntry[]}
 */
export const pruneHealth = (samples, now) => samples.filter((s) => s.t >= now - KEEP_MS);

/**
 * What a target's host went through in a span (see during).
 * @typedef {{ samples: number, maxLoad: number, restarted: boolean, under: boolean }} Span
 */

/**
 * during() for many spans over the same samples: each target's samples are sorted once, so a
 * span costs a search instead of a pass over the whole month. Explaining every failed job
 * otherwise rereads all 43,000 of a target's samples per failure.
 * @param {HealthEntry[]} samples
 * @returns {(target: string, from: number, to: number) => Span}
 */
export function healthSpans(samples) {
  /** @type {Map<string, HealthEntry[]>} */
  const byTarget = new Map();
  for (const s of samples) {
    const own = byTarget.get(s.target);
    if (own) own.push(s);
    else byTarget.set(s.target, [s]);
  }
  // Stored in time order already, except after a bundle was merged in.
  for (const own of byTarget.values()) own.sort((a, b) => a.t - b.t);
  return (target, from, to) => {
    const own = byTarget.get(target) ?? [];
    // The first sample at or after `from`, less the minute a sample stands for.
    let lo = 0;
    let hi = own.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (own[mid].t < from - EVERY_MS) lo = mid + 1;
      else hi = mid;
    }
    /** @type {Span} */
    const span = { samples: 0, maxLoad: 0, restarted: false, under: false };
    /** @type {number | undefined} */
    let count;
    for (let i = lo; i < own.length && own[i].t <= to + EVERY_MS; i++) {
      const s = own[i];
      span.samples++;
      if (typeof s.load === "number") span.maxLoad = Math.max(span.maxLoad, s.load);
      if (typeof s.restarts === "number" && Number.isFinite(s.restarts)) {
        count ??= s.restarts;
        if (s.restarts !== count) span.restarted = true;
      }
      if (s.under) span.under = true;
    }
    return span;
  };
}

/**
 * What the host went through between two times on one target:
 * { samples, maxLoad (per core), restarted (k3s restarted in the span), under (any under-voltage) }.
 * The restart counter resets when the host reboots, so any change counts.
 * For more than one span over the same samples, use healthSpans.
 * @param {HealthEntry[]} samples
 * @param {string} target
 * @param {number} from
 * @param {number} to
 * @returns {Span}
 */
export const during = (samples, target, from, to) => healthSpans(samples)(target, from, to);
