// @ts-check
// Optional OIDC bearer tokens for the browser server's bundle relay: another Pitwall
// instance (or a script) proves who it is with a JWT from a team's identity provider,
// instead of the shared PITWALL_SYNC_TOKEN. Only RS256 with a key from the issuer's
// JWKS is accepted; the signature is checked before any claim is believed.

import { createPublicKey, verify as verifySignature } from "node:crypto";

/**
 * A decoded JWT: the header and the claims, still untrusted.
 * @typedef {Object} ParsedToken
 * @property {Record<string, unknown>} header
 * @property {Record<string, unknown>} claims
 * @property {string} signingInput
 * @property {Buffer} signature
 */

/**
 * @typedef {Object} OidcOptions
 * @property {string} issuer
 * @property {string} audience
 * @property {typeof fetch} [fetch]
 * @property {number} [now] milliseconds, for the tests
 */

/** Clock skew allowed when checking exp and nbf, in seconds. */
const LEEWAY_S = 60;
/** A token is refused once it is this old, however long it says it lives. */
const MAX_AGE_MS = 24 * 3600_000;
/** How long a discovery document and a JWKS are kept, and how long a failure is remembered. */
const DISCOVERY_TTL_MS = 10 * 60_000;
const JWKS_TTL_MS = 5 * 60_000;
const FAILURE_TTL_MS = 30_000;

/** @typedef {{ at: number, jwksUri?: string, error?: Error }} DiscoveryEntry */
/** @typedef {{ at: number, keys?: Map<string, Record<string, unknown>>, error?: Error }} JwksEntry */

/** @type {Map<string, DiscoveryEntry>} */
const discoveryCache = new Map();
/** @type {Map<string, JwksEntry>} */
const jwksCache = new Map();
/** When each JWKS was last refetched for an unknown kid, to rate-limit that. @type {Map<string, number>} */
const lastForced = new Map();

/**
 * An error or anything thrown, as one readable line.
 * @param {unknown} e
 * @returns {string}
 */
const reason = (e) => String((e instanceof Error ? e.message : e) ?? e).split("\n")[0];

/**
 * Base64url JSON, as a JWT carries it. The value is only checked to be an object:
 * nothing in it is trusted yet.
 * @param {string} part
 * @param {string} what
 * @returns {Record<string, unknown>}
 */
function decodeJson(part, what) {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error(`the token's ${what} isn't base64url`);
  let value;
  try {
    value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new Error(`the token's ${what} isn't JSON`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`the token's ${what} isn't a JSON object`);
  return value;
}

/**
 * Split and decode a JWT. Only the shape is checked here, plus the algorithm and key id:
 * RS256 is the one this verifier knows, and a token without a kid can't name its key.
 * @param {string} token
 * @returns {ParsedToken}
 */
function parse(token) {
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3) throw new Error("the token isn't a JWT (three dot-separated parts)");
  const header = decodeJson(parts[0], "header");
  if (header.alg !== "RS256") throw new Error("the token must be signed with RS256");
  if (typeof header.kid !== "string" || !header.kid) throw new Error("the token has no key id (kid)");
  const claims = decodeJson(parts[1], "payload");
  if (!parts[2]) throw new Error("the token has no signature");
  return {
    header,
    claims,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: Buffer.from(parts[2], "base64url"),
  };
}

/**
 * The issuer's jwks_uri, from its discovery document, cached. A failure is cached too,
 * briefly: an unreachable issuer is one readable error, not a network call per request.
 * @param {string} issuer
 * @param {typeof fetch} get
 * @param {number} now
 * @returns {Promise<string>}
 */
async function jwksUriFor(issuer, get, now) {
  const hit = discoveryCache.get(issuer);
  if (hit && now - hit.at < (hit.error ? FAILURE_TTL_MS : DISCOVERY_TTL_MS)) {
    if (hit.jwksUri) return hit.jwksUri;
    throw hit.error;
  }
  const url = `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
  try {
    const res = await get(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`it answered ${res.status}`);
    const doc = await res.json();
    const jwksUri = doc?.jwks_uri;
    if (typeof jwksUri !== "string" || !/^https?:\/\//.test(jwksUri)) throw new Error("it has no jwks_uri");
    // Keys over plain HTTP could be swapped on the way; only an http issuer (a test or a
    // local one) may name an http jwks_uri.
    if (jwksUri.startsWith("http://") && !issuer.startsWith("http://"))
      throw new Error(`its jwks_uri isn't https (${jwksUri})`);
    discoveryCache.set(issuer, { at: now, jwksUri });
    return jwksUri;
  } catch (e) {
    const error = new Error(`Couldn't read the OIDC discovery document at ${url}: ${reason(e)}`);
    discoveryCache.set(issuer, { at: now, error });
    throw error;
  }
}

/**
 * The issuer's keys by kid, cached for a short while. `refresh` ignores the cache, so a key
 * rotated in since the last fetch is found; a failure is remembered briefly like discovery's.
 * @param {string} jwksUri
 * @param {typeof fetch} get
 * @param {number} now
 * @param {boolean} [refresh]
 * @returns {Promise<Map<string, Record<string, unknown>>>}
 */
async function keysFor(jwksUri, get, now, refresh = false) {
  const hit = jwksCache.get(jwksUri);
  // A forced refresh is for a rotated key, but at most once per failure TTL: a token with a
  // random kid must not make us hammer the issuer.
  const forced = refresh && now - (lastForced.get(jwksUri) ?? -Infinity) >= FAILURE_TTL_MS;
  if (forced) lastForced.set(jwksUri, now);
  if (!forced && hit && now - hit.at < (hit.error ? FAILURE_TTL_MS : JWKS_TTL_MS)) {
    if (hit.keys) return hit.keys;
    throw hit.error;
  }
  try {
    const res = await get(jwksUri, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`it answered ${res.status}`);
    const doc = await res.json();
    if (!Array.isArray(doc?.keys)) throw new Error("it has no keys");
    /** @type {Map<string, Record<string, unknown>>} */
    const keys = new Map();
    for (const key of doc.keys)
      if (key && typeof key === "object" && typeof key.kid === "string" && key.kid) keys.set(key.kid, key);
    jwksCache.set(jwksUri, { at: now, keys });
    return keys;
  } catch (e) {
    const error = new Error(`Couldn't read the OIDC keys at ${jwksUri}: ${reason(e)}`);
    jwksCache.set(jwksUri, { at: now, error });
    throw error;
  }
}

/**
 * Check a JWT from an OIDC issuer and return its claims. Only an RS256 signature made by a
 * key the issuer publishes is accepted; the claims are checked after that.
 * @param {string} token
 * @param {OidcOptions} options
 * @returns {Promise<Record<string, unknown>>}
 */
export async function verifyOidc(token, { issuer, audience, fetch: get = fetch, now = Date.now() }) {
  if (!issuer) throw new Error("no OIDC issuer is configured");
  if (!audience) throw new Error("no OIDC audience is configured");
  const parsed = parse(token);
  const kid = /** @type {string} */ (parsed.header.kid);

  const jwksUri = await jwksUriFor(issuer, get, now);
  let keys = await keysFor(jwksUri, get, now);
  if (!keys.has(kid)) keys = await keysFor(jwksUri, get, now, true); // a key rotated in since the last fetch
  const jwk = keys.get(kid);
  if (!jwk) throw new Error("the token's key id isn't among the issuer's keys");
  if (jwk.kty !== "RSA") throw new Error("the token's key isn't an RSA key");

  /** @type {import("node:crypto").KeyObject} */
  let key;
  try {
    key = createPublicKey({
      key: /** @type {import("node:crypto").webcrypto.JsonWebKey} */ (jwk),
      format: "jwk",
    });
  } catch {
    throw new Error("the token's key can't be read");
  }
  if (!verifySignature("sha256", Buffer.from(parsed.signingInput), key, parsed.signature))
    throw new Error("the token's signature doesn't verify");

  const claims = parsed.claims;
  const at = now / 1000;
  if (claims.iss !== issuer) throw new Error("the token's issuer doesn't match");
  const aud = claims.aud;
  if (!(typeof aud === "string" ? aud === audience : Array.isArray(aud) && aud.includes(audience)))
    throw new Error("the token's audience doesn't match");
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) throw new Error("the token has no expiry (exp)");
  if (at > claims.exp + LEEWAY_S) throw new Error("the token has expired");
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf)) throw new Error("the token's nbf isn't a time");
    if (at + LEEWAY_S < claims.nbf) throw new Error("the token isn't valid yet");
  }
  if (claims.iat !== undefined) {
    if (typeof claims.iat !== "number" || !Number.isFinite(claims.iat)) throw new Error("the token's iat isn't a time");
    if (now - claims.iat * 1000 > MAX_AGE_MS) throw new Error("the token is older than 24 hours");
  }
  return claims;
}

/**
 * The roles a verified token carries, from its role claim. IdPs send them as an array of
 * strings, one string, or a space-separated string (sometimes several in one array entry),
 * so every string is split on whitespace.
 * @param {Record<string, unknown>} claims
 * @param {string} [claim]
 * @returns {string[]}
 */
export function rolesFromClaims(claims, claim = "roles") {
  const value = claims[claim];
  const entries = Array.isArray(value) ? value : [value];
  return entries.flatMap((entry) => (typeof entry === "string" ? entry.split(/\s+/) : [])).filter(Boolean);
}

/**
 * True when a verified token's role claim names one of the roles allowed to write. No write
 * roles configured means no OIDC bearer may write, whatever it claims.
 * @param {Record<string, unknown>} claims
 * @param {{ roleClaim?: string, writeRoles?: string[] }} [policy]
 * @returns {boolean}
 */
export function hasWriteRole(claims, { roleClaim = "roles", writeRoles = [] } = {}) {
  if (!writeRoles.length) return false;
  const allowed = new Set(writeRoles);
  return rolesFromClaims(claims, roleClaim).some((role) => allowed.has(role));
}
