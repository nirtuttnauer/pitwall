// OIDC bearer tokens (src/oidc.js) against a fake issuer: real RSA keys, real JWTs, and a
// local HTTP server for discovery and the JWKS.

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { hasWriteRole, rolesFromClaims, verifyOidc } from "../src/oidc.js";
import { fakeIssuer } from "./helpers.js";

const NOW = Date.parse("2026-01-10T12:00:00Z");

/** Run a test against a fresh fake issuer, with the options verifyOidc needs. */
async function withIssuer(fn) {
  const oidc = await fakeIssuer({ now: NOW });
  try {
    return await fn(oidc, { issuer: oidc.issuer, audience: oidc.audience, now: NOW });
  } finally {
    await oidc.close();
  }
}

test("a valid RS256 token gives its claims, and the discovery and JWKS are fetched once", () =>
  withIssuer(async (oidc, opts) => {
    const claims = await verifyOidc(oidc.token({ sub: "team-a" }), opts);
    assert.equal(claims.sub, "team-a");
    assert.equal(oidc.calls.discovery, 1);
    assert.equal(oidc.calls.jwks, 1);

    const again = await verifyOidc(oidc.token(), opts);
    assert.equal(again.aud, oidc.audience);
    assert.equal(oidc.calls.discovery, 1, "the discovery document is cached");
    assert.equal(oidc.calls.jwks, 1, "the keys are cached");
  }));

test("rejects a bad signature, alg none or HS256, and a missing kid", () =>
  withIssuer(async (oidc, opts) => {
    const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    await assert.rejects(verifyOidc(oidc.token({}, { privateKey: stranger }), opts), /signature doesn't verify/);
    await assert.rejects(verifyOidc(oidc.token({}, { alg: "none" }), opts), /RS256/);
    await assert.rejects(verifyOidc(oidc.token({}, { alg: "HS256" }), opts), /RS256/);
    await assert.rejects(verifyOidc(oidc.token({}, { kid: "" }), opts), /key id/);
  }));

test("checks the issuer, audience, expiry, nbf and age after the signature", () =>
  withIssuer(async (oidc, opts) => {
    const at = Math.floor(NOW / 1000);
    await assert.rejects(verifyOidc(oidc.token({ iss: "https://elsewhere.example" }), opts), /issuer doesn't match/);
    await assert.rejects(verifyOidc(oidc.token({ aud: "other" }), opts), /audience doesn't match/);
    assert.equal((await verifyOidc(oidc.token({ aud: ["x", oidc.audience] }), opts)).sub, "team", "a list audience");

    await assert.rejects(verifyOidc(oidc.token({ exp: at - 120 }), opts), /expired/);
    assert.ok(await verifyOidc(oidc.token({ exp: at - 30 }), opts), "60 s of clock skew is allowed");
    await assert.rejects(verifyOidc(oidc.token({ exp: at - 61 }), opts), /expired/);
    await assert.rejects(verifyOidc(oidc.token({ exp: undefined }), opts), /no expiry/);

    await assert.rejects(verifyOidc(oidc.token({ nbf: at + 120 }), opts), /isn't valid yet/);
    assert.ok(await verifyOidc(oidc.token({ nbf: at + 30 }), opts), "the same skew for nbf");

    await assert.rejects(verifyOidc(oidc.token({ iat: at - 25 * 3600 }), opts), /older than 24 hours/);
    assert.ok(await verifyOidc(oidc.token({ iat: at - 23 * 3600 }), opts));
  }));

test("malformed tokens are refused before any network call", async () => {
  let calls = 0;
  const never = async () => {
    calls++;
    throw new Error("the network shouldn't be asked");
  };
  const opts = { issuer: "https://issuer.example", audience: "pitwall", fetch: never, now: NOW };
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "k" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({})).toString("base64url");
  for (const bad of [
    "",
    "one",
    "a.b",
    "a.b.c.d",
    "!!!.e30.c2ln",
    `${header}.!!!.c2ln`,
    `${header}.${payload}`,
    `${header}.${payload}.`,
  ])
    await assert.rejects(verifyOidc(bad, opts), Error, bad || "empty");
  assert.equal(calls, 0);
});

test("an unknown kid refetches the JWKS once, so a rotated key is picked up", () =>
  withIssuer(async (oidc, opts) => {
    await verifyOidc(oidc.token(), opts);
    assert.equal(oidc.calls.jwks, 1);

    oidc.addKey("rotated");
    assert.equal((await verifyOidc(oidc.token({ sub: "rotated" }, { kid: "rotated" }), opts)).sub, "rotated");
    assert.equal(oidc.calls.jwks, 2, "refetched for the new kid");
    await verifyOidc(oidc.token({}, { kid: "rotated" }), opts);
    assert.equal(oidc.calls.jwks, 2, "then cached");

    await assert.rejects(verifyOidc(oidc.token({}, { kid: "never" }), opts), /key id/);
    assert.equal(oidc.calls.jwks, 2, "a forced refetch is rate-limited, so a random kid can't hammer the issuer");
    await assert.rejects(verifyOidc(oidc.token({}, { kid: "never" }), { ...opts, now: opts.now + 31_000 }), /key id/);
    assert.equal(oidc.calls.jwks, 3, "refetched again once the rate limit has passed");
  }));

test("an unreachable issuer is a readable error, remembered so it isn't retried", async () => {
  const oidc = await fakeIssuer({ now: NOW });
  try {
    let calls = 0;
    const down = async () => {
      calls++;
      throw new Error("getaddrinfo ENOTFOUND idp.example");
    };
    const opts = { issuer: oidc.issuer, audience: oidc.audience, fetch: down, now: NOW };
    await assert.rejects(verifyOidc(oidc.token(), opts), /Couldn't read the OIDC discovery document .*ENOTFOUND/);
    await assert.rejects(verifyOidc(oidc.token(), opts), /Couldn't read the OIDC discovery document/);
    assert.equal(calls, 1, "the failure is cached for a short while");
    await assert.rejects(verifyOidc(oidc.token(), { ...opts, now: NOW + 60_000 }), /Couldn't read/);
    assert.equal(calls, 2, "past the TTL it tries again");
  } finally {
    await oidc.close();
  }
});

test("roles are read from an array, a string or a space-separated string, and only allowed ones write", () => {
  assert.deepEqual(rolesFromClaims({ roles: ["a", "b c"] }), ["a", "b", "c"]);
  assert.deepEqual(rolesFromClaims({ roles: "a b" }), ["a", "b"]);
  assert.deepEqual(rolesFromClaims({ roles: " a  b " }), ["a", "b"]);
  assert.deepEqual(rolesFromClaims({ roles: 42 }), []);
  assert.deepEqual(rolesFromClaims({ roles: [1, null, "a"] }), ["a"]);
  assert.deepEqual(rolesFromClaims({}), []);
  assert.deepEqual(rolesFromClaims({ groups: "a" }, "groups"), ["a"]);
  assert.deepEqual(rolesFromClaims({ groups: "a" }), [], "the default claim is roles");

  const policy = { writeRoles: ["writer", "admin"] };
  for (const roles of [["writer"], "writer", "viewer writer", ["viewer", "admin"]])
    assert.equal(hasWriteRole({ roles }, policy), true, JSON.stringify(roles));
  for (const roles of [undefined, "viewer", [], ["writers"], 7]) {
    const claims = roles === undefined ? {} : { roles };
    assert.equal(hasWriteRole(claims, policy), false, JSON.stringify(claims));
  }
  assert.equal(hasWriteRole({ groups: ["writer"] }, { ...policy, roleClaim: "groups" }), true);
  assert.equal(hasWriteRole({ roles: ["writer"] }, { writeRoles: [] }), false, "no write roles means no write");
});

test("an https issuer may not name a plain-http jwks_uri", async () => {
  const issuer = "https://plain-jwks.example";
  /** @type {typeof fetch} */
  const get = async (url) => {
    assert.equal(String(url), `${issuer}/.well-known/openid-configuration`, "the keys are never fetched");
    return new Response(JSON.stringify({ issuer, jwks_uri: "http://plain-jwks.example/jwks" }));
  };
  const withKid = (s) => Buffer.from(JSON.stringify(s)).toString("base64url");
  const token = `${withKid({ alg: "RS256", kid: "k" })}.${withKid({ iss: issuer, aud: "pitwall" })}.c2ln`;
  await assert.rejects(verifyOidc(token, { issuer, audience: "pitwall", fetch: get, now: NOW }), /isn't https/);
});
