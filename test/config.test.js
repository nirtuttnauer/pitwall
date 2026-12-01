import { test } from "node:test";
import assert from "node:assert/strict";
import { validateConfig, isValidHost, newTarget } from "../src/config.js";

test("accepts a normal target and tidies it", () => {
  const { config, errors } = validateConfig({
    targets: [{ id: "pi", name: "  Pi  ", hosts: "my-pi.local, my-pi", label: "pi-k3s", slotsPerNode: "" }],
  });
  assert.deepEqual(errors, {});
  assert.deepEqual(config.targets[0], {
    id: "pi",
    name: "Pi",
    hosts: ["my-pi.local", "my-pi"],
    label: "pi-k3s",
    slotsPerNode: null,
    enabled: true,
  });
});

test("hosts can never be read as ssh options or shell", () => {
  for (const ok of ["my-pi", "pi.local", "me@pi.local", "build_bot@192.0.2.10"]) assert.ok(isValidHost(ok), ok);
  for (const bad of [
    "",
    "-oProxyCommand=sh",
    "a b",
    "pi;rm -rf",
    "@pi",
    "me@-x",
    "pi\nhost",
    "me@@pi",
    "$(id)",
    "pi/../x",
  ])
    assert.ok(!isValidHost(bad), JSON.stringify(bad));
});

test("reports each problem by field", () => {
  const { errors } = validateConfig({
    targets: [{ name: "", hosts: ["-oProxyCommand=x"], label: "a b", slotsPerNode: 0 }],
  });
  assert.deepEqual(Object.keys(errors).sort(), ["0.hosts", "0.label", "0.name", "0.slotsPerNode"]);
});

test("limits: no hosts, too many hosts, bays out of range", () => {
  const errs = (t) => validateConfig({ targets: [{ name: "x", label: "l", hosts: ["h"], ...t }] }).errors;
  assert.ok(errs({ hosts: [] })["0.hosts"]);
  assert.ok(errs({ hosts: ["a", "b", "c", "d", "e"] })["0.hosts"]);
  assert.ok(errs({ slotsPerNode: 33 })["0.slotsPerNode"]);
  assert.ok(errs({ slotsPerNode: 1.5 })["0.slotsPerNode"]);
  assert.deepEqual(errs({ slotsPerNode: 4 }), {});
});

test("duplicate or missing ids are replaced with fresh ones", () => {
  const { config } = validateConfig({
    targets: [
      { id: "a", name: "1", hosts: ["h"], label: "l" },
      { id: "a", name: "2", hosts: ["h"], label: "l" },
      { name: "3", hosts: ["h"], label: "l" },
    ],
  });
  const ids = config.targets.map((t) => t.id);
  assert.equal(new Set(ids).size, 3);
  assert.equal(ids[0], "a");
});

test("garbage input becomes an empty config", () => {
  assert.deepEqual(validateConfig(null).config, { targets: [] });
  assert.deepEqual(validateConfig({ targets: "nope" }).config, { targets: [] });
  assert.match(newTarget().id, /^[A-Za-z0-9_-]{1,40}$/);
});
