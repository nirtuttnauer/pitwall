// @ts-check
// Host vitals as pi-snapshot.sh reports them: the [used, total] readings, their ratios,
// and the Raspberry Pi power bits. display.js, health.js and metrics.js show the same
// numbers at different precisions; this is the one place that decodes them.

/**
 * [used, total] as given, or null when it isn't two finite numbers.
 * @param {unknown} x
 * @returns {[number, number] | null}
 */
export const pair = (x) => {
  if (!Array.isArray(x) || x.length !== 2) return null;
  const [a, b] = x;
  if (typeof a !== "number" || typeof b !== "number" || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  return [a, b];
};

/**
 * used/total of a pair, or NaN when there is nothing to divide.
 * @param {unknown} x
 * @returns {number}
 */
export const ratio = (x) => {
  const p = pair(x);
  return p && p[0] > 0 ? p[1] / p[0] : NaN;
};

/**
 * @typedef {Object} PiPower
 * @property {boolean} under
 * @property {boolean} capped
 * @property {boolean} throttled
 * @property {boolean} soft
 * @property {boolean} everUnder
 * @property {boolean} everCapped
 * @property {boolean} everThrottled
 * @property {boolean} everSoft
 */

/**
 * Throttle bits from `vcgencmd get_throttled`: 0-3 are "now", 16-19 "since boot".
 * @param {string | null | undefined} hex
 * @returns {PiPower | null}
 */
export function piPower(hex) {
  const f = typeof hex === "string" ? parseInt(hex, 16) : NaN;
  if (!Number.isFinite(f)) return null;
  /** @param {number} b */
  const bit = (b) => (f & (1 << b)) !== 0;
  return {
    under: bit(0),
    capped: bit(1),
    throttled: bit(2),
    soft: bit(3),
    everUnder: bit(16),
    everCapped: bit(17),
    everThrottled: bit(18),
    everSoft: bit(19),
  };
}

/**
 * Whether the Pi is limited right now (any "now" bit), or null when unreadable.
 * @param {string | null | undefined} hex
 * @returns {boolean | null}
 */
export function piLimited(hex) {
  const p = piPower(hex);
  return p ? p.under || p.capped || p.throttled || p.soft : null;
}
