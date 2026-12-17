// Which addresses the browser version's API answers to. By default only this machine's own
// page (localhost or 127.0.0.1 on the server's port): checking Host stops another site from
// reaching the API through a domain it points at 127.0.0.1, and checking Origin stops
// cross-site calls. PITWALL_HOSTS adds the names Pitwall is reached at from elsewhere, such
// as an Ingress in front of the Helm chart ("pitwall.example.com,pitwall.internal:8080").

const NAME = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,252})?(?::\d{1,5})?$/;

/** The extra host[:port] names from PITWALL_HOSTS, lower-cased, invalid ones dropped. */
export function extraHosts(env = process.env.PITWALL_HOSTS) {
  return String(env ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => NAME.test(h));
}

/** True when a request's Host header names this server. */
export function isOwnHost(host, port, extra = extraHosts()) {
  const h = String(host ?? "").toLowerCase();
  // A browser leaves the port off for the scheme's default (80 for http), so a portless Host
  // is this server's when it listens on 80.
  const mine = (name) => h === `${name}:${port}` || (Number(port) === 80 && h === name);
  return mine("localhost") || mine("127.0.0.1") || mine("[::1]") || extra.includes(h);
}

/**
 * True when a request's Origin header is this server's own page. A missing Origin (same-origin
 * GETs, curl) passes; the callers that change something also require the X-Pitwall header.
 */
export function isOwnOrigin(origin, port, extra = extraHosts()) {
  if (!origin) return true;
  const o = String(origin).toLowerCase();
  const mine = (name) => o === `http://${name}:${port}` || (Number(port) === 80 && o === `http://${name}`);
  if (mine("localhost") || mine("127.0.0.1") || mine("[::1]")) return true;
  return extra.some((h) => o === `http://${h}` || o === `https://${h}`);
}
