// @ts-check

// Which addresses the browser version's API answers to. By default only this machine's own
// page (localhost or 127.0.0.1 on the server's port): checking Host stops another site from
// reaching the API through a domain it points at 127.0.0.1, and checking Origin stops
// cross-site calls. PITWALL_HOSTS adds the names Pitwall is reached at from elsewhere, such
// as an Ingress in front of the Helm chart ("pitwall.example.com,pitwall.internal:8080").

/** Node's env, or nothing where there is no process (the page never runs this). @type {Record<string, string | undefined>} */
const ENV = /** @type {any} */ (globalThis).process?.env ?? {};

const NAME = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,252})?(?::\d{1,5})?$/;

/**
 * The extra host[:port] names from PITWALL_HOSTS, lower-cased, invalid ones dropped.
 * @param {string | undefined} [env]
 * @returns {string[]}
 */
export function extraHosts(env = ENV.PITWALL_HOSTS) {
  return String(env ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => NAME.test(h));
}

/**
 * True when a request's Host header names this server.
 * @param {string | undefined} host
 * @param {number} port
 * @param {string[]} [extra]
 * @returns {boolean}
 */
export function isOwnHost(host, port, extra = extraHosts()) {
  const h = String(host ?? "").toLowerCase();
  // A browser leaves the port off for the scheme's default (80 for http), so a portless Host
  // is this server's when it listens on 80.
  /** @param {string} name */
  const mine = (name) => h === `${name}:${port}` || (Number(port) === 80 && h === name);
  return mine("localhost") || mine("127.0.0.1") || mine("[::1]") || extra.includes(h);
}

/**
 * True when a request's Origin header is this server's own page. A missing Origin (same-origin
 * GETs, curl) passes; the callers that change something also require the X-Pitwall header.
 * @param {string | undefined} origin
 * @param {number} port
 * @param {string[]} [extra]
 * @returns {boolean}
 */
export function isOwnOrigin(origin, port, extra = extraHosts()) {
  if (!origin) return true;
  const o = String(origin).toLowerCase();
  /** @param {string} name */
  const mine = (name) => o === `http://${name}:${port}` || (Number(port) === 80 && o === `http://${name}`);
  if (mine("localhost") || mine("127.0.0.1") || mine("[::1]")) return true;
  return extra.some((h) => o === `http://${h}` || o === `https://${h}`);
}
