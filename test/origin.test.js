import assert from "node:assert/strict";
import { test } from "node:test";
import { extraHosts, isOwnHost, isOwnOrigin } from "../src/origin.js";

test("only this machine's own address by default", () => {
  assert.ok(isOwnHost("localhost:4377", 4377, []));
  assert.ok(isOwnHost("127.0.0.1:4377", 4377, []));
  assert.ok(isOwnHost("[::1]:4377", 4377, []));
  assert.ok(!isOwnHost("localhost:8080", 4377, []));
  assert.ok(!isOwnHost("evil.example:4377", 4377, []));
  assert.ok(!isOwnHost(undefined, 4377, []));
  // On the default http port a browser sends no port at all.
  assert.ok(isOwnHost("localhost", 80, []));
  assert.ok(isOwnHost("127.0.0.1", 80, []));
  assert.ok(isOwnHost("[::1]", 80, []));
  assert.ok(!isOwnHost("localhost", 4377, []), "a portless Host means port 80, not ours");
  assert.ok(isOwnOrigin(undefined, 4377, []));
  assert.ok(isOwnOrigin("http://localhost:4377", 4377, []));
  assert.ok(isOwnOrigin("http://[::1]:4377", 4377, []));
  assert.ok(isOwnOrigin("http://localhost", 80, []));
  assert.ok(!isOwnOrigin("https://localhost:4377", 4377, []));
  assert.ok(!isOwnOrigin("http://evil.example", 4377, []));
});

test("PITWALL_HOSTS adds names, over http or https", () => {
  const extra = extraHosts(" Pitwall.example.com, ci.internal:8080 ,,-bad, a b ");
  assert.deepEqual(extra, ["pitwall.example.com", "ci.internal:8080"]);
  assert.ok(isOwnHost("pitwall.example.com", 4377, extra));
  assert.ok(isOwnHost("PITWALL.example.com", 4377, extra));
  assert.ok(!isOwnHost("pitwall.example.com:4377", 4377, extra));
  assert.ok(isOwnOrigin("https://pitwall.example.com", 4377, extra));
  assert.ok(isOwnOrigin("http://ci.internal:8080", 4377, extra));
  assert.ok(!isOwnOrigin("https://pitwall.example.com.evil", 4377, extra));
  assert.deepEqual(extraHosts(undefined), []);
});
