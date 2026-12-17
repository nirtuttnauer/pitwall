// Formatting helpers. All durations are milliseconds.

export const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

/** 1m 05s, 2h 03m, 42s */
export function dur(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** Coarse duration for estimates: ~4m, ~1h 10m, under a minute */
export function approx(ms) {
  if (!Number.isFinite(ms)) return "—";
  if (ms < 60e3) return "under a minute";
  const m = Math.round(ms / 60e3);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
}

/** Stopwatch: 4:07, 1:02:33 */
export function clock(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000),
    h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`}:${String(s % 60).padStart(2, "0")}`;
}

export function ago(ms, now) {
  const d = now - ms;
  if (!Number.isFinite(d)) return "—";
  if (d < 60e3) return "just now";
  if (d < 3600e3) return `${Math.floor(d / 60e3)}m ago`;
  if (d < 864e5) return `${Math.floor(d / 3600e3)}h ago`;
  return `${Math.floor(d / 864e5)}d ago`;
}

// Timeline ticks: "3pm" on 12-hour clocks, "15:00" on 24-hour ones.
const hour12 = new Intl.DateTimeFormat([], { hour: "numeric" }).resolvedOptions().hour12;
export const hourLabel = (ms) =>
  hour12
    ? new Date(ms).toLocaleTimeString("en-US", { hour: "numeric" }).replace(/\s/g, "").toLowerCase()
    : new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
export const timeLabel = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : "—");
/** A short day label: "Dec 7". */
export const dayLabel = (ms) => new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });
/** Millicores as cores: two decimals below one core, one above. */
export const cores = (m) => (m / 1000).toFixed(m < 995 ? 2 : 1);
/** Bytes as gigabytes. */
export const GB = 2 ** 30;
export const gb = (b, digits = 1) => (b / GB).toFixed(digits);
