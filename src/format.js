// @ts-check
// Formatting helpers. All durations are milliseconds.

/** @type {Record<string, string>} */
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/**
 * @param {unknown} s
 * @returns {string}
 */
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

// 1m 05s, 2h 03m, 42s
/**
 * @param {number} ms
 * @returns {string}
 */
export function dur(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

// Coarse duration for estimates: ~4m, ~1h 10m, under a minute
/**
 * @param {number} ms
 * @returns {string}
 */
export function approx(ms) {
  if (!Number.isFinite(ms)) return "—";
  if (ms < 60e3) return "under a minute";
  const m = Math.round(ms / 60e3);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
}

// Stopwatch: 4:07, 1:02:33
/**
 * @param {number} ms
 * @returns {string}
 */
export function clock(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000),
    h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * @param {number} ms
 * @param {number} now
 * @returns {string}
 */
export function ago(ms, now) {
  const d = now - ms;
  if (!Number.isFinite(d)) return "—";
  if (d < 60e3) return "just now";
  if (d < 3600e3) return `${Math.floor(d / 60e3)}m ago`;
  if (d < 864e5) return `${Math.floor(d / 3600e3)}h ago`;
  return `${Math.floor(d / 864e5)}d ago`;
}

// toLocaleTimeString builds a formatter per call, which costs far more than formatting: a
// screenful of jobs spent more time there than on drawing. So keep each formatter, but only
// for a minute: one made before the machine changed time zone would show the old zone's times.
const FORMATTER_MS = 60_000;
/**
 * @param {string | string[]} locale
 * @param {Intl.DateTimeFormatOptions} options
 * @returns {(ms: number) => string}
 */
function formatter(locale, options) {
  /** @type {Intl.DateTimeFormat | undefined} */
  let format;
  let madeAt = 0;
  return (ms) => {
    if (Number.isNaN(new Date(ms).getTime())) return "Invalid Date"; // as toLocaleTimeString says; format() throws
    const age = Date.now() - madeAt;
    if (!format || age < 0 || age >= FORMATTER_MS) {
      format = new Intl.DateTimeFormat(locale, options);
      madeAt = Date.now();
    }
    return format.format(ms);
  };
}

// Timeline ticks: "3pm" on 12-hour clocks, "15:00" on 24-hour ones.
const hour12 = new Intl.DateTimeFormat([], { hour: "numeric" }).resolvedOptions().hour12;
const hour12Label = formatter("en-US", { hour: "numeric" });
const hour24Label = formatter([], { hour: "2-digit", minute: "2-digit", hour12: false });
/**
 * @param {number} ms
 * @returns {string}
 */
export const hourLabel = (ms) => (hour12 ? hour12Label(ms).replace(/\s/g, "").toLowerCase() : hour24Label(ms));
// A time of day: "3:07 PM" or "15:07".
export const timeLabel = formatter([], { hour: "numeric", minute: "2-digit" });
/**
 * @param {number} x
 * @returns {string}
 */
export const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : "—");
// A short day label: "Dec 7".
export const dayLabel = formatter([], { month: "short", day: "numeric" });
// Millicores as cores: two decimals below one core, one above.
/**
 * @param {number} m
 * @returns {string}
 */
export const cores = (m) => (m / 1000).toFixed(m < 995 ? 2 : 1);
// Bytes as gigabytes.
export const GB = 2 ** 30;
/**
 * @param {number} b
 * @param {number} digits
 * @returns {string}
 */
export const gb = (b, digits = 1) => (b / GB).toFixed(digits);
