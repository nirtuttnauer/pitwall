// The rules that exist twice (src/*.js and crates/core/src/*.rs), checked against one table:
// test/fixtures/parity.json. The Rust twin reads the same file in crates/core/tests/parity.rs.
// Expected values are the page's: regenerate the table only with an explicit, reviewed change.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { authorOf } from "../src/authors.js";
import { validateConfig } from "../src/config.js";
import { ago, clock, dur, pct } from "../src/format.js";
import { kind } from "../src/model.js";
import { bytes, cpuM, stepName } from "../src/poller.js";
import { cpuQuantity, memQuantity } from "../src/rightsize.js";

const cases = JSON.parse(readFileSync(new URL("./fixtures/parity.json", import.meta.url), "utf8"));
const each = (name, fn) =>
  test(`shared rules: ${name}`, () => {
    for (const c of cases[name]) fn(c);
  });

each("dur", ([ms, want]) => assert.equal(dur(ms), want, `dur(${ms})`));
each("pct", ([x, want]) => assert.equal(pct(x), want, `pct(${x})`));
each("clock", ([ms, want]) => assert.equal(clock(ms), want, `clock(${ms})`));
each("ago", ([ms, now, want]) => assert.equal(ago(ms, now), want, `ago(${ms}, ${now})`));
each("bytes", ([q, want]) => assert.equal(bytes(q), want, `bytes(${q})`));
each("cpuM", ([q, want]) => assert.equal(cpuM(q), want, `cpuM(${q})`));
each("stepName", ([s, want]) => assert.equal(stepName(s), want, `stepName(${s})`));
each("time", ([s, want]) => assert.equal(Date.parse(s), want, `Date.parse(${s})`));
each("authors", ({ login, type, branch, message, out }) =>
  assert.equal(authorOf({ login, type, branch, message }).kind, out, `${login} on ${branch}: ${message}`),
);

test("invalid Kubernetes quantities are refused", () => {
  assert.ok(Number.isNaN(bytes("1ki")), "binary suffixes are Ki");
  assert.ok(Number.isNaN(bytes("1.5.5Gi")), "one number, one unit");
});

each("sizingCpu", ([m, want]) => assert.equal(cpuQuantity(m), want, `cpuQuantity(${m})`));
each("sizingMem", ([b, want]) => assert.equal(memQuantity(b), want, `memQuantity(${b})`));

each("kinds", ([status, conclusion, want]) =>
  assert.equal(kind({ status, conclusion }), want, `${status}/${conclusion}`),
);

each("configs", ({ target, ok }) => {
  const { errors } = validateConfig({ targets: [target] });
  assert.equal(Object.keys(errors).length === 0, ok, JSON.stringify(target));
});
