// @ts-check
// Is a newer Pitwall release out? The browser version asks GitHub from the server (the page
// only talks to its own server), at start and every 6 hours, and the page shows the answer.
// It can't install anything itself: the page links the release and says how to update.
// The desktop app has Tauri's updater, and the CLI `pitwall update` (crates/core/src/release.rs).

export const REPO = "nirtuttnauer/pitwall";

/** Node's env, or nothing where there is no process. @type {Record<string, string | undefined>} */
const ENV = /** @type {any} */ (globalThis).process?.env ?? {};

/**
 * [major, minor, patch, isRelease] for "1.2.3" or "v1.2.3-beta.1", or null.
 * @param {unknown} v
 * @returns {[number, number, number, number] | null}
 */
function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/.exec(String(v ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? 0 : 1] : null;
}

/**
 * Whether `latest` is a later version than `current`. Anything unreadable is not.
 * @param {unknown} latest
 * @param {unknown} current
 * @returns {boolean}
 */
export function isNewer(latest, current) {
  const l = parse(latest),
    c = parse(current);
  if (!l || !c) return false;
  for (let i = 0; i < 4; i++) if (l[i] !== c[i]) return l[i] > c[i];
  return false;
}

/**
 * The latest published release, as { version, url }, if it is newer than `current`; null if
 * not. Throws when GitHub can't be asked. Drafts and pre-releases never count.
 * @param {string} current
 * @param {{ fetch?: typeof fetch, api?: string }} [opts]
 * @returns {Promise<{ version: string, url: string } | null>}
 */
export async function newerRelease(current, { fetch: get = fetch, api = ENV.PITWALL_GITHUB_API } = {}) {
  const base = (api || "https://api.github.com").replace(/\/$/, "");
  const res = await get(`${base}/repos/${REPO}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": `pitwall/${current}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 404) return null; // nothing published yet
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const r = await res.json();
  const version = String(r.tag_name ?? "").replace(/^v/, "");
  return isNewer(version, current) ? { version, url: r.html_url ?? `https://github.com/${REPO}/releases` } : null;
}

/**
 * Set PITWALL_NO_UPDATE_CHECK=1 to never ask GitHub about releases.
 * @param {Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export const checksDisabled = (env = ENV) => !!env.PITWALL_NO_UPDATE_CHECK && env.PITWALL_NO_UPDATE_CHECK !== "0";
