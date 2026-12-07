// The cluster host's health over time: one sample a minute per target, one JSON object per
// line, kept for 30 days. It answers "was the Pi in trouble when this job failed?".

export const KEEP_MS = 30 * 864e5;
export const EVERY_MS = 60_000;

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
 */
export function healthSample(target, at, prev = null) {
  const v = target.vitals;
  if (!v) return null;
  const num = (x) => (Number.isFinite(x) ? x : undefined);
  // Missing readings arrive as null, which arithmetic would quietly turn into 0.
  const has = (x) => typeof x === "number" && Number.isFinite(x);
  const r2 = (x) => Math.round(x * 100) / 100;
  const flags = typeof v.throttled === "string" ? parseInt(v.throttled, 16) : NaN;
  const pair = (x) => (Array.isArray(x) && x.length === 2 && x.every(Number.isFinite) ? x : null);
  const frac = (x) => (pair(x) && x[0] > 0 ? r2(x[1] / x[0]) : undefined);
  // A counter's rate since the last sample; nothing when it went backwards (the host rebooted).
  const secs = prev ? (at - prev.t) / 1000 : 0;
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
  const sample = {
    t: at,
    target: target.id,
    load: num(r2(v.load / v.cpus)),
    mem: num(r2(1 - v.memAvailable / v.memTotal)),
    temp: has(v.tempMilliC) ? Math.round(v.tempMilliC / 100) / 10 : undefined,
    ...(Number.isFinite(flags)
      ? { under: (flags & 1) === 1, capped: (flags & 2) === 2, throttled: (flags & 4) === 4, soft: (flags & 8) === 8 }
      : {}),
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
          runnerCpu: Math.round(used.reduce((s, p) => s + (p.usage.cpuM || 0), 0)),
          runnerMem: Math.round(used.reduce((s, p) => s + (p.usage.mem || 0), 0)),
        }
      : {}),
  };
  return Object.fromEntries(Object.entries(sample).filter(([, x]) => x !== undefined));
}

/** Samples from `since` on: what the machine page asks for, so it never fetches all 30 days twice. */
export const healthSince = (samples, since) =>
  Number.isFinite(since) && since > 0 ? samples.filter((s) => s.t > since) : samples;

export function parseHealth(text) {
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

export const healthLines = (samples) => samples.map((s) => JSON.stringify(s));
export const pruneHealth = (samples, now) => samples.filter((s) => s.t >= now - KEEP_MS);

/**
 * What the host went through between two times on one target:
 * { samples, maxLoad (per core), restarted (k3s restarted in the span), under (any under-voltage) }.
 * The restart counter resets when the host reboots, so any change counts.
 */
export function during(samples, target, from, to) {
  const inside = samples.filter((s) => s.target === target && s.t >= from - EVERY_MS && s.t <= to + EVERY_MS);
  const counts = inside.map((s) => s.restarts).filter(Number.isFinite);
  return {
    samples: inside.length,
    maxLoad: Math.max(0, ...inside.map((s) => s.load ?? 0)),
    restarted: counts.some((c) => c !== counts[0]),
    under: inside.some((s) => s.under),
  };
}
