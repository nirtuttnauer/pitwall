// The bundle merge (src/bundle.js), on the fixture the Rust CLI test reads too
// (crates/cli/src/ops.rs reads test/fixtures/import-merge.json with include_str!): the
// anti-drift contract between `pitwall import` and the browser server's /api/bundle.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mergeBundle } from "../src/bundle.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/import-merge.json", import.meta.url), "utf8"));

for (const c of fixture.cases) {
  test(`bundle merge: ${c.name}`, () => {
    const local = structuredClone(c.local);
    const merged = mergeBundle(local, c.bundle, c.withConfig, fixture.now);

    assert.deepEqual(
      merged.history.map((r) => r.id),
      c.expected.historyIds,
      "history ids",
    );
    for (const [id, fields] of Object.entries(c.expected.historyFields ?? {})) {
      const rec = merged.history.find((r) => String(r.id) === id);
      assert.ok(rec, `history ${id} is there`);
      for (const [k, v] of Object.entries(fields)) assert.deepEqual(rec[k], v, `history ${id}.${k}`);
    }
    assert.deepEqual(
      merged.health.map((s) => [s.target, s.t]),
      c.expected.healthKeys,
      "health keys (target, t)",
    );
    for (const [i, fields] of (c.expected.healthFields ?? []).entries())
      for (const [k, v] of Object.entries(fields)) assert.deepEqual(merged.health[i][k], v, `health ${i}.${k}`);

    assert.deepEqual(merged.summary, c.expected.summary, "summary");
    assert.equal(merged.config !== null, c.expected.summary.config.written, "the config is returned only when written");
    assert.deepEqual(local, c.local, "the local data is left as it was");
  });
}

test("a damaged bundle is one readable error and changes nothing", () => {
  const local = {
    history: [{ id: 1, repo: "acme/app", completed: 1 }],
    health: [{ t: 1, target: "pi", load: 0.5 }],
    config: null,
  };
  const before = structuredClone(local);
  const cases = [
    ["not an object", /isn't a Pitwall export: it should be one JSON object/],
    [{ history: [], health: [] }, /"v" should be 1/],
    [{ v: 2, history: [], health: [] }, /version 2; this pitwall reads version 1/],
    [{ v: 1, history: {}, health: [] }, /"history" should be a list/],
    [{ v: 1, history: [1], health: [] }, /History record 1 isn't an object/],
    [{ v: 1, history: [{ repo: "acme/app" }], health: [] }, /History record 1 has no id/],
    [{ v: 1, history: [{ id: "1" }], health: [] }, /History record 1 has no id/],
    [{ v: 1, history: [], health: {} }, /"health" should be a list/],
    [{ v: 1, history: [], health: [{ t: 1 }] }, /Health sample 1 needs a target and a time \(t\)/],
    [{ v: 1, history: [], health: [{ target: "pi" }] }, /Health sample 1 needs a target and a time \(t\)/],
    [
      { v: 1, history: [], health: [], config: { targets: [{ name: "", hosts: [], label: "" }] } },
      /The export's config isn't valid/,
    ],
  ];
  for (const [bundle, why] of cases) assert.throws(() => mergeBundle(local, bundle), why);
  assert.throws(() => mergeBundle(local, { v: 1, history: [], health: [] }, true), /no config to import/);
  assert.deepEqual(local, before, "nothing was merged or changed");
});

test("a bundle's config must be a Pitwall config even when it isn't imported", () => {
  const local = { history: [], health: [], config: null };
  const bad = { targets: [{ id: "x", name: "", hosts: ["h"], label: "l", enabled: true }] };
  assert.throws(() => mergeBundle(local, { v: 1, history: [], health: [], config: bad }), /config isn't valid/);
});
