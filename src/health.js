// The cluster host's health over time: one sample a minute per target, one JSON object per
// line, kept for 30 days. It answers "was the Pi in trouble when this job failed?".

export const KEEP_MS = 30 * 864e5;
export const EVERY_MS = 60_000;

/**
 * A sample from a target's vitals (see pi-snapshot.sh):
 * { t, target, load (per core), mem (fraction in use), temp (°C), under (under-voltage now),
 *   restarts (the service manager's restart count for k3s) }. Missing readings are left out.
 */
export function healthSample(target, at) {
  const v = target.vitals;
  if (!v) return null;
  const num = (x) => (Number.isFinite(x) ? x : undefined);
  const flags = typeof v.throttled === "string" ? parseInt(v.throttled, 16) : NaN;
  return {
    t: at,
    target: target.id,
    load: num(Math.round((v.load / v.cpus) * 100) / 100),
    mem: num(Math.round((1 - v.memAvailable / v.memTotal) * 100) / 100),
    temp: num(Math.round(v.tempMilliC / 100) / 10),
    ...(Number.isFinite(flags) ? { under: (flags & 1) === 1 } : {}),
    restarts: num(v.k3sRestarts),
  };
}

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
